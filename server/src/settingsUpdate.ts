/**
 * Takes the settings a client keeps itself: asked for with
 * `workspace/configuration` where it answers that, else read from what it
 * pushes with `workspace/didChangeConfiguration` (ADR 0058).
 */

import { DidChangeConfigurationNotification } from "vscode-languageserver/node";
import type { ServerContext } from "./serverContext";
import { startBackgroundIndexing, type InitializedContext } from "./serverLifecycle";
import { createWorkspaceIndex } from "./serverInitHandler";
import { reopenDocument } from "./serverDocumentHandler";
import { applySettings, effectiveSettings, INDEX_SETTINGS, reportSettingProblems } from "./applySettings";
import { ownSettings, readSettings, type Settings } from "./settings";
import { ErrorCategory, logError, logInfo } from "./util/errorLog";
import type { WorkspaceRoot } from "./util/workspaceFolders";

/** A client that says it answers and does not must not hold up the start. A later answer still counts. */
const FIRST_ANSWER_MS_MAX = 2_000;

const WORKER_SETTINGS: readonly (keyof Settings)[] = ["workerLdLibraryPath", "workerNiceValue"];
const SHOWN_AGAIN: readonly (keyof Settings)[] = ["diagnosticMode", "maxNumberOfProblems"];

/**
 * Take the client's settings, then run the start-up steps that build on them.
 * Every later change waits for both.
 */
export function startWithSettings(ctx: ServerContext, started: InitializedContext, startUp: () => Promise<void>): Promise<void> {
  reportSettingProblems(ctx, ctx.settings.waiting.splice(0));
  if (ctx.clientFeatures.configurationRegistration) {
    ctx.connection.client.register(DidChangeConfigurationNotification.type, { section: "pike" }).catch((error: unknown) => {
      logInfo(ctx.connection, `[settings] the client does not announce changes: ${String(error)}`);
    });
  }
  return enqueue(ctx, async () => {
    await takeFirstSettings(ctx, started);
    await startUp();
  });
}

/** After `workspace/didChangeConfiguration`, with what the client pushed. */
export function updateSettings(ctx: ServerContext, started: InitializedContext, pushed: unknown): Promise<void> {
  return enqueue(ctx, async () => {
    const asked = await askClient(ctx);
    // A client that answers "none" has none, also when it had some before. One
    // that cannot be asked and pushes nothing for this server has said nothing.
    const said = asked ?? ownSettings(pushed) ?? (asked === null ? {} : null);
    if (said !== null && await useSettings(ctx, said)) startBackgroundIndexing(started);
  });
}

/** One after the other: each change starts from what the one before it left. */
export function enqueue(ctx: ServerContext, work: () => Promise<void>): Promise<void> {
  ctx.settings.update = ctx.settings.update.then(work).catch((error: unknown) => {
    logError(ctx.connection, ErrorCategory.System, "settings", error);
  });
  return ctx.settings.update;
}

async function takeFirstSettings(ctx: ServerContext, started: InitializedContext): Promise<void> {
  const answer = askClient(ctx);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<"late">((done) => { timer = setTimeout(done, FIRST_ANSWER_MS_MAX, "late"); });
  const said = await Promise.race([answer, limit]);
  clearTimeout(timer);
  if (said === "late") {
    logInfo(ctx.connection, `[settings] no answer to workspace/configuration in ${FIRST_ANSWER_MS_MAX} ms, starting without`);
    void answer.then((late) => late && updateSettings(ctx, started, late));
  } else if (said) {
    await useSettings(ctx, said);
  }
}

/** Returns true when the files have to be scanned again, because the index is new. */
async function useSettings(ctx: ServerContext, said: Record<string, unknown>): Promise<boolean> {
  const read = readSettings(said, "settings");
  reportSettingProblems(ctx, read.problems);
  const before = ctx.settings.current;
  const after = effectiveSettings(ctx.settings.atStart, read.values);
  const changed = (Object.keys(after) as (keyof Settings)[])
    .filter((name) => JSON.stringify(after[name]) !== JSON.stringify(before[name]));
  if (changed.length === 0 || ctx.lifecycleState !== "running") return false;
  logInfo(ctx.connection, `[settings] changed: ${changed.join(", ")}`);
  const changes = (names: readonly (keyof Settings)[]): boolean => names.some((name) => changed.includes(name));

  await applySettings(ctx, ctx.index.workspaceRoot, after);
  ctx.workspaceCheck.everythingChanged();
  // The process keeps the module paths it was told. The next request starts another.
  if (changes(WORKER_SETTINGS) || changes(INDEX_SETTINGS)) ctx.worker.stop();
  if (changes(INDEX_SETTINGS)) {
    await replaceIndex(ctx, ctx.index.workspaceRoot);
    return ctx.lifecycleState === "running";
  }
  if (changes(SHOWN_AGAIN)) showDiagnosticsAgain(ctx);
  return false;
}

/** The client's `pike` section, null when it has none, undefined when it cannot be asked. */
async function askClient(ctx: ServerContext): Promise<Record<string, unknown> | null | undefined> {
  if (!ctx.clientFeatures.configuration) return undefined;
  try {
    const section: unknown = await ctx.connection.workspace.getConfiguration("pike");
    return typeof section === "object" && section !== null ? { pike: section } : null;
  } catch (error) {
    logInfo(ctx.connection, `[settings] the client did not answer workspace/configuration: ${String(error)}`);
    return undefined;
  }
}

/** A new index over these folders, with the open documents in it. */
export async function replaceIndex(ctx: ServerContext, workspaceRoot: WorkspaceRoot): Promise<void> {
  ctx.backgroundIndexCts?.cancel();
  await createWorkspaceIndex(ctx, workspaceRoot);
  // The documentation stays: it comes from each document's own text.
  ctx.pikeCache.clear();
  ctx.outlines.forget();
  ctx.indexedOnDemand.clear();
  for (const doc of ctx.documents.all()) await reopenDocument(ctx, doc);
}

function showDiagnosticsAgain(ctx: ServerContext): void {
  for (const { uri } of ctx.documents.all()) {
    ctx.diagnosticManager.onDidChange(uri);
    // That mode compiles at a save; the problems it found last are still true.
    if (ctx.settings.current.diagnosticMode === "saveOnly") void ctx.diagnosticManager.onDidSave(uri);
  }
}

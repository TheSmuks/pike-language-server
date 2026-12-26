/**
 * onInitialize handler — wires initialization options to server state.
 *
 * Extracted from server.ts to keep createPikeServer under the 50-line
 * TigerStyle function limit.
 */

import type { Connection } from "vscode-languageserver/node";
import type { InitializeParams } from "vscode-languageserver/node";
import { ResponseError, ErrorCodes, PositionEncodingKind } from "vscode-languageserver/node";
import { buildServerCapabilities } from "./serverCapabilities";
import { readClientFeatures } from "./clientFeatures";
import { DEFAULT_START_OPTIONS, readSettings } from "./settings";
import { applySettings, effectiveSettings, pikePathOverrides } from "./applySettings";
import { uriToPath } from "./util/uri";
import { cachedFolders, foldersNowhere, initialFolders, searchedFolders, type WorkspaceRoot } from "./util/workspaceFolders";
import type { Tree } from "web-tree-sitter";
import { parse, withBorrowedTree } from "./parser";
import { WorkspaceIndex, ModificationSource } from "./features/workspaceIndex";
import type { FileEntry } from "./features/workspaceTypes";
import { findWalkedFile, indexIncludedFiles } from "./features/dependencyClosure";
import { hydrateFromCache } from "./features/cacheHydrate";
import { logInfo, logWarn, logError, ErrorCategory, logUnsupportedCharset } from "./util/errorLog.js";
import { readSource } from "./util/sourceDecoder.js";
import { setPikeTrust } from "./features/pikeTrust";
import { getSymbolTable, type ServerContext } from "./serverContext";
import { getRoxenPaths } from "./features/roxenDetection.js";
import type { RoxenMode } from "./features/roxenActivation.js";
import type { ResourceConfiguration } from "./features/resourceTypes";
import { SERVER_VERSION } from "./version.js";

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

/** Register the onInitialize handler on the connection. */
export function registerInitHandler(
  connection: Connection,
  ctx: ServerContext,
): void {
  // onInitialize expects a sync return or Promise — wrap the async work.
  connection.onInitialize(async (params: InitializeParams) => {
    return handleInitialize(ctx, params);
  });
}

// ---------------------------------------------------------------------------
// Implementation
// ---------------------------------------------------------------------------

async function handleInitialize(
  ctx: ServerContext,
  params: InitializeParams,
) {
  // LSP: the client sends `initialize` exactly once. A second one used to
  // re-run the whole sequence — rebuilding the index, respawning the worker —
  // against a server already serving requests.
  if (ctx.lifecycleState !== "uninitialized") {
    throw new ResponseError(
      ErrorCodes.InvalidRequest,
      "Server is already initialized",
    );
  }
  logInfo(ctx.connection, "[init] step 6: onInitialize — client connected");

  ctx.clientFolders = initialFolders(params);
  const folders = searchedFolders(ctx.clientFolders);
  for (const uri of foldersNowhere(params.workspaceFolders ?? [])) logWarn(ctx.connection, `[folders] left out, as it is no folder on disk: ${uri}`);
  ctx.clientFeatures = readClientFeatures(params.capabilities);
  ctx.diagnosticManager.setPublishing({ client: ctx.clientFeatures });

  const read = readSettings(params.initializationOptions, "initializationOptions");
  const start = { ...DEFAULT_START_OPTIONS, ...read.startOptions };
  ctx.settings.atStart = read.values;
  ctx.settings.startOptions = start;
  ctx.settings.waiting = read.problems;
  ctx.clientOpensReferences = start.showReferencesCommand;
  ctx.clientShowsCompilerChecks = start.compilerChecksNotification;
  // Before the workspace index, which runs `pike --show-paths`.
  setPikeTrust(start.trust);

  await applySettings(ctx, folders, effectiveSettings(read.values, {}));
  // After the log settings: they say whether a path may be written.
  logInfo(ctx.connection, `[init] step 6a: workspace root = ${folders.join(", ") || "(none)"}`);
  await createWorkspaceIndex(ctx, folders);

  // Only now: a failure above must not leave the server claiming to be running.
  ctx.lifecycleState = "running";

  const { capabilities } = buildServerCapabilities(ctx.clientFeatures);
  return {
    // Said to every client. It is the default, and the only encoding all of them have (ADR 0057).
    capabilities: { ...capabilities, positionEncoding: PositionEncodingKind.UTF16 },
    serverInfo: { name: "pike-language-server", version: SERVER_VERSION },
  };
}

// ---------------------------------------------------------------------------
// Sub-steps
// ---------------------------------------------------------------------------

/** Replaces the index with an empty one made for the current settings. */
export async function createWorkspaceIndex(ctx: ServerContext, workspaceRoot: WorkspaceRoot): Promise<void> {
  const { pikeBinaryPath, roxenMode, roxenPath, indexIgnoreGlobs } = ctx.settings.current;
  const overrides = pikePathOverrides(ctx.settings.current);
  logInfo(ctx.connection, `[init] step 6b: creating workspace index (pikeBinaryPath=${pikeBinaryPath}, path overrides ${JSON.stringify(overrides)})`);

  const newIndex = await WorkspaceIndex.create(
    workspaceRoot, pikeBinaryPath, overrides, { mode: roxenMode, ...(roxenPath ? { explicitPath: roxenPath } : {}) },
  );
  newIndex.ignoreGlobs = [...indexIgnoreGlobs];
  newIndex.cacheRoot = cachedFolders(ctx.clientFolders);
  ctx.index = newIndex;
  ctx.diagnosticManager.setIndex(newIndex);
  await logRoxenDetection(ctx, workspaceRoot, roxenMode, roxenPath);

  newIndex.documents = ctx.documents;
  newIndex.setOnDemandIndexFn(
    (targetUri) => onDemandIndex(ctx, targetUri),
    // Of an open document the buffer counts, not the file.
    (targetUri, name) => ctx.documents.get(targetUri)
      ? getSymbolTable(ctx, targetUri) : ctx.outlines.table(targetUri, name),
  );

  logInfo(ctx.connection, "[init] step 6b: workspace index created");
}

/**
 * Report what Roxen detection found.
 *
 * A misconfigured path is reported at warning level rather than swallowed:
 * detection deliberately falls through to the next source so a stale setting
 * degrades instead of disabling the feature, which means the user would
 * otherwise get working-but-not-what-they-asked-for with no explanation.
 * Absence is ordinary and logged at info level.
 */
async function logRoxenDetection(
  ctx: ServerContext,
  workspaceRoot: WorkspaceRoot,
  mode: RoxenMode,
  explicitPath?: string,
): Promise<void> {
  if (mode === "off") {
    logInfo(ctx.connection, "[init] roxen: disabled by pike.roxen.mode=off");
    return;
  }

  const detection = await getRoxenPaths(workspaceRoot, explicitPath ? { explicitPath } : undefined);
  if (detection.misconfiguredPath) {
    logWarn(
      ctx.connection,
      `[init] roxen: configured path holds no Roxen installation: ${detection.misconfiguredPath}`,
    );
  }
  if (detection.paths) {
    logInfo(
      ctx.connection,
      `[init] roxen: ${detection.paths.roxenHome} (version ${detection.paths.version}, found via ${detection.source})`,
    );
  } else {
    logInfo(ctx.connection, "[init] roxen: no installation detected — using the bundled index");
  }
}

async function onDemandIndex(
  ctx: ServerContext,
  targetUri: string,
): Promise<FileEntry | null> {
  // An open document is authoritative: its buffer may differ from the disk
  // copy, and its didOpen/didChange upsert may still be in flight. Indexing it
  // from disk here would answer from stale text and could overwrite the
  // buffer's entry when it lands (#196).
  if (ctx.documents.get(targetUri)) {
    await getSymbolTable(ctx, targetUri);
    return ctx.index.getFile(targetUri) ?? null;
  }
  // Registered, so that concurrent requests share the work and a dependency
  // walk in the background waits for it.
  const inFlight = ctx.upsertInFlight.get(targetUri);
  if (inFlight) {
    // Whoever started it reports its failure; here it means "no entry".
    await Promise.allSettled([inFlight]);
    return ctx.index.getFile(targetUri) ?? null;
  }
  const promise = indexFromDisk(ctx, targetUri);
  ctx.upsertInFlight.set(targetUri, promise);
  try {
    return await promise;
  } finally {
    if (ctx.upsertInFlight.get(targetUri) === promise) ctx.upsertInFlight.delete(targetUri);
  }
}

async function indexFromDisk(ctx: ServerContext, targetUri: string): Promise<FileEntry | null> {
  // Includes first, as when a document is opened: the request waiting for this
  // file may be after a macro that one of them defines.
  const index = async (tree: Tree, content: string): Promise<FileEntry> => {
    await indexIncludedFiles(ctx, targetUri, tree, content);
    ctx.indexedOnDemand.add(targetUri);
    return ctx.index.upsertFile(targetUri, 0, tree, content, ModificationSource.BackgroundIndex);
  };

  try {
    const walked = findWalkedFile(ctx, targetUri);
    if (walked) return await withBorrowedTree(walked.tree, (tree) => index(tree, walked.content));

    const filePath = uriToPath(targetUri);
    const content = await readSource(filePath, (declared) =>
      logUnsupportedCharset(ctx.connection, `onDemandIndex(${filePath})`, declared),
    );
    // Fast path: hydrate a stub from cache when the source is unchanged.
    if (await hydrateFromCache(ctx.index, ctx.index.cacheRoot, targetUri, content)) {
      return ctx.index.getFile(targetUri) ?? null;
    }
    // Parsed without a URI: the tree cache is for documents being edited, and
    // indexing other files must not push them out of it.
    const tree = parse(content);
    try {
      return await index(tree, content);
    } finally {
      tree.delete();
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EACCES" || code === "EPERM" || code === "ENOENT") {
      logWarn(ctx.connection, `on-demand index: skipping ${targetUri}: ${code}`);
    } else {
      logError(ctx.connection, ErrorCategory.Index, `on-demand index: ${targetUri}`, err);
    }
    return null;
  }
}

/**
 * T036: Check if current heap usage exceeds the memory budget.
 *
 * Returns true if the server should enter degraded mode to avoid OOM.
 * Compares process.memoryUsage().heapUsed against the configured budget.
 */
export function isOverMemoryBudget(
  resourceConfig: ResourceConfiguration,
  connection: Connection,
): boolean {
  const budgetBytes = resourceConfig.memory.budgetMb * 1024 * 1024;
  const heapUsed = process.memoryUsage().heapUsed;

  if (heapUsed > budgetBytes) {
    logWarn(
      connection,
      `[init] memory budget exceeded: heapUsed=${Math.round(heapUsed / 1024 / 1024)}MB > budget=${resourceConfig.memory.budgetMb}MB — entering degraded mode`,
    );
    return true;
  }

  return false;
}

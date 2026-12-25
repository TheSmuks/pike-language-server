/**
 * Takes folders that the client adds or removes while the server runs.
 *
 * A change makes a new index over the new list, as a change of the module paths
 * does: what a name means depends on every folder (ADR 0062).
 */

import type { WorkspaceFoldersChangeEvent } from "vscode-languageserver-protocol";
import type { ServerContext } from "./serverContext";
import { applyWorkerSettings } from "./applySettings";
import { registerFileWatchers, startBackgroundIndexing, type InitializedContext } from "./serverLifecycle";
import { clearRoxenActivationCache } from "./features/roxenActivation";
import { enqueue, replaceIndex } from "./settingsUpdate";
import { logInfo, logWarn } from "./util/errorLog";
import { uriToPath } from "./util/uri";
import { changedFolders, foldersNowhere, foldersOf, folderOf, searchedFolders, WORKSPACE_FOLDERS_MAX } from "./util/workspaceFolders";

/** After `initialized`: listen for changes, and say so when the client has too many folders open already. */
export function listenForFolderChanges(ctx: ServerContext, started: InitializedContext): void {
  reportTooManyFolders(ctx);
  // Without the capability the library has no such event, and throws.
  if (!ctx.clientFeatures.workspaceFolders) return;
  ctx.connection.workspace.onDidChangeWorkspaceFolders((event) => {
    // Now, not when its turn comes: the next event starts from this list.
    ctx.clientFolders = changedFolders(ctx.clientFolders, event);
    const change = enqueue(ctx, () => useFolders(ctx, started, event));
    ctx.foldersChanging = change;
    void change.then(() => { if (ctx.foldersChanging === change) ctx.foldersChanging = undefined; });
  });
}

async function useFolders(ctx: ServerContext, started: InitializedContext, event: WorkspaceFoldersChangeEvent): Promise<void> {
  const before = foldersOf(ctx.index.workspaceRoot);
  const after = searchedFolders(ctx.clientFolders);
  if (event.added.length > 0) reportTooManyFolders(ctx);
  for (const uri of foldersNowhere(event.added)) logWarn(ctx.connection, `[folders] left out, as it is no folder on disk: ${uri}`);
  if (JSON.stringify(before) === JSON.stringify(after) || ctx.lifecycleState !== "running") return;
  logInfo(ctx.connection, `[folders] now ${after.join(", ") || "(none)"}`);

  clearDiagnosticsOutside(ctx, before, after);
  await applyWorkerSettings(ctx, after, ctx.settings.current);
  // The process keeps the module paths it was told. The next request starts another.
  ctx.worker.stop();
  // Whether `inherit "module"` is Roxen's depends on what the folders hold.
  clearRoxenActivationCache();
  await replaceIndex(ctx, after);
  ctx.workspaceCheck.foldersChanged();
  // Some clients watch the folders they had when they were asked to.
  registerFileWatchers(started);
  if (ctx.lifecycleState === "running") startBackgroundIndexing(started);
}

/** An open file of a folder that is gone is checked again after this, as any file outside the workspace is. */
function clearDiagnosticsOutside(ctx: ServerContext, before: readonly string[], after: readonly string[]): void {
  for (const { uri } of ctx.documents.all()) {
    const path = uriToPath(uri);
    if (folderOf(before, path) !== undefined && folderOf(after, path) === undefined) ctx.diagnosticManager.onDidClose(uri);
  }
}

function reportTooManyFolders({ connection, clientFolders }: ServerContext): void {
  if (new Set(clientFolders).size <= WORKSPACE_FOLDERS_MAX) return;
  connection.window.showWarningMessage(
    `The workspace has ${clientFolders.length} folders. The Pike language server searches the first ${WORKSPACE_FOLDERS_MAX}. ` +
    "Close folders you do not need, or open the folder that holds them.");
}

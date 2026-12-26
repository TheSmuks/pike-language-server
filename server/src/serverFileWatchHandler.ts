/**
 * File watcher and rename handlers — registered on the LSP connection.
 *
 * Extracted from server.ts to keep createPikeServer under the 50-line
 * TigerStyle function limit.
 */

import type { Connection } from "vscode-languageserver/node";
import { FileChangeType } from "vscode-languageserver/node";
import type { ServerContext } from "./serverContext";
import { applyDiskChanges } from "./features/diskChanges";
import { waitForEdits } from "./features/requestPriority";
import { ErrorCategory, logError } from "./util/errorLog";
import { forgetRealUris } from "./util/uri";

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

/** Register file watcher and rename handlers on the connection. */
export function registerFileWatchHandlers(
  connection: Connection,
  ctx: ServerContext,
): void {
  connection.onDidChangeWatchedFiles((params) => {
    forgetRealUris();
    if (params.changes.some(({ type }) => type !== FileChangeType.Changed)) ctx.worker.forgetFolders();
    else ctx.worker.forgetAnswers();
    ctx.outlines.forget();
    handleWatchedFilesChange(ctx, params.changes).catch((err: unknown) => {
      logError(ctx.connection, ErrorCategory.Index, "workspace/didChangeWatchedFiles", err);
    });
  });

  // Handle file renames — the file watcher sends Created/Deleted but
  // that loses the old→new mapping needed for dependency propagation.
  // vscode-languageserver mixes file-operation handlers into
  // connection.workspace, not onto connection itself.
  connection.workspace.onDidRenameFiles(async (params) => {
    forgetRealUris();
    ctx.worker.forgetFolders();
    ctx.outlines.forget();
    await waitForEdits(ctx);
    const newUris = params.files.map(({ newUri }) => newUri);
    await applyDiskChanges(ctx, { written: newUris, created: newUris, deleted: params.files.map(({ oldUri }) => oldUri) });
  });
}

// ---------------------------------------------------------------------------
// Implementation
// ---------------------------------------------------------------------------

interface FileEvent {
  uri: string;
  type: FileChangeType;
}

async function handleWatchedFilesChange(
  ctx: ServerContext,
  changes: readonly FileEvent[],
): Promise<void> {
  // Watched-file events do NOT reset the idle timer when no documents are open.
  // They only count as activity if documents ARE open (the editor is in use).
  ctx.hibernationManager.onWatchedFileEvent();
  // What depends on these files is read from the index, so it has to hold the
  // edits sent before the event.
  await waitForEdits(ctx);

  const ofType = (...types: FileChangeType[]): string[] =>
    changes.filter(({ type }) => types.includes(type)).map(({ uri }) => uri);
  await applyDiskChanges(ctx, {
    written: ofType(FileChangeType.Created, FileChangeType.Changed),
    created: ofType(FileChangeType.Created),
    deleted: ofType(FileChangeType.Deleted),
  });
}

/**
 * Text document handlers — didChangeContent and didClose.
 *
 * Extracted from server.ts to keep createPikeServer under the 50-line
 * TigerStyle function limit.
 */

import type { TextDocuments } from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import type { Connection } from "vscode-languageserver/node";
import type { Tree } from "web-tree-sitter";
import { initParser, isParserReady, parse, deleteTree, UnreadableText, withBorrowedTree } from "./parser";
import { ModificationSource } from "./features/workspaceIndex";
import { keepIdentityIfEquivalent } from "./features/buildInputs";
import { hashContent } from "./features/cacheHash";
import { possibleUses } from "./features/deprecatedElsewhere";
import { indexDependencyClosure, indexIncludedFiles } from "./features/dependencyClosure";
import { logError, logInfo, ErrorCategory } from "./util/errorLog.js";
import { documentRoxenOrigin, type ServerContext } from "./serverContext";
import { isRoxenOrigin } from "./features/roxenActivation";
import { letRequestsGoFirst, yieldToRequests } from "./features/requestPriority";
import { scheduleIndexRepair } from "./features/openDocumentRepair";

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

/** Register text document event handlers. */
export function registerDocumentHandlers(
  documents: TextDocuments<TextDocument>,
  ctx: ServerContext,
): void {
  documents.onDidOpen((event) => {
    ctx.hibernationManager.onDocumentOpen();
    // TextDocuments emits didChangeContent for this same open right after this
    // listener, and that handler does the indexing. It needs to know the event
    // is the open, not an edit.
    ctx.justOpenedDocuments.add(event.document.uri);
    ctx.workspaceCheck.opened(event.document.uri);
  });
  documents.onDidSave(() => { ctx.workspaceCheck.changed(); });

  documents.onDidChangeContent((event) => {
    ctx.hibernationManager.recordActivity();
    void trackEdit(ctx, event.document);
  });

  documents.onDidClose((event) => {
    ctx.hibernationManager.onDocumentClose();
    handleDidClose(ctx, event.document.uri);
  });

  initParser().then(() => {
    void flushPendingParserDocuments(ctx);
  }).catch((err) => {
    logError(ctx.connection, ErrorCategory.Parse, "initParser.flushPending", err);
  });
}

/**
 * Index an edit, recorded in `editsInFlight` from the moment it arrives: a
 * request or file event right behind it must find the record, so nothing may
 * be awaited before it is made.
 */
async function trackEdit(ctx: ServerContext, doc: TextDocument): Promise<void> {
  const edit = indexEdit(ctx, doc);
  ctx.editsInFlight.set(doc.uri, edit);
  try {
    await edit;
  } finally {
    if (ctx.editsInFlight.get(doc.uri) === edit) ctx.editsInFlight.delete(doc.uri);
  }
}

/** Index and check an open document as if it were opened now. */
export async function reopenDocument(ctx: ServerContext, doc: TextDocument): Promise<void> {
  ctx.justOpenedDocuments.add(doc.uri);
  await trackEdit(ctx, doc);
}

async function indexEdit(ctx: ServerContext, doc: TextDocument): Promise<void> {
  const { version } = doc;
  await refreshRoxenActivation(ctx, doc);
  await handleDidChangeContent(ctx, doc);
  if (doc.version === version) return;
  if ((ctx.index.getFile(doc.uri)?.version ?? -1) >= version) return;
  // Left to the newer edit that replaced this one, which has its own record by
  // now: this edit is in the index when that one is.
  await ctx.editsInFlight.get(doc.uri);
}

// ---------------------------------------------------------------------------
// Queue management
// ---------------------------------------------------------------------------

/** Queue a document for processing once the parser is ready. */
function queuePendingDocument(ctx: ServerContext, doc: TextDocument): void {
  ctx.pendingParserDocuments.set(doc.uri, doc);
}

// ---------------------------------------------------------------------------
// Content validation
// ---------------------------------------------------------------------------

/**
 * Validate that document content is non-null.
 * Returns the content string or null if invalid.
 */
function validateDocumentContent(
  connection: Connection,
  doc: TextDocument,
): string | null {
  const content = doc.getText();
  if (content === undefined || content === null) {
    logError(
      connection, ErrorCategory.System,
      `onDidChangeContent(${doc.uri})`,
      new Error("unexpected null content"),
    );
    return null;
  }
  return content;
}

// ---------------------------------------------------------------------------
// Index upsert helper
// ---------------------------------------------------------------------------

/**
 * Parse a document and upsert it into the workspace index.
 * Returns how many files it invalidated, itself included: 0 when the index
 * already held the table this text produces.
 *
 * `prepare` runs before the table is built, for what the build has to find in
 * the index. It is part of the update: whoever needs the table waits for it.
 */
async function parseAndIndexDocument(
  ctx: ServerContext,
  doc: TextDocument,
  content: string,
  source: ModificationSource,
  prepare?: (tree: Tree) => Promise<void>,
): Promise<number> {
  const isReplaced = (): boolean => doc.getText() !== content;
  const promise = (async () => {
    // Edits can arrive faster than they parse. The messages already in the pipe
    // are read first, and only the last text of a burst is parsed.
    await yieldToRequests();
    if (isReplaced()) return 0;
    // Stored in the tree cache. Requests that need only the syntax (outline,
    // folding) get their turn here instead of waiting for the table, which
    // takes ten times as long. Requests that need the table wait for this
    // promise: `getSymbolTable` never serves one of another version.
    parse(content, doc.uri);
    await yieldToRequests();
    // Typing faster than the index builds: the edit that replaced this text has
    // its own event and indexes the newer one.
    if (isReplaced()) return 0;
    // Closed meanwhile: the index is back to the file on disk.
    if (ctx.documents.get(doc.uri) !== doc) return 0;
    if (prepare) await withBorrowedTree(parse(content, doc.uri), prepare);
    const tree = parse(content, doc.uri);
    const before = ctx.index.getFile(doc.uri);
    const previousTable = before?.symbolTable ?? null;
    // A table built from other text must not be served while the new one is on
    // its way. Dependents are judged afterwards, against the new table.
    if (before && before.contentHash !== hashContent(content)) ctx.index.invalidate(doc.uri);
    const entry = await ctx.index.upsertFile(doc.uri, doc.version, tree, content, source);
    if (entry.symbolTable === previousTable) return 0;
    if (entry.symbolTable) keepIdentityIfEquivalent(previousTable, entry.symbolTable);
    return 1 + ctx.index.invalidateChangedDependents(doc.uri).length;
  })();

  ctx.upsertInFlight.set(doc.uri, promise);
  try {
    return await promise;
  } finally {
    if (ctx.upsertInFlight.get(doc.uri) === promise) {
      ctx.upsertInFlight.delete(doc.uri);
    }
  }
}

// ---------------------------------------------------------------------------
// Diagnostics trigger
// ---------------------------------------------------------------------------

/**
 * Trigger real-time diagnostics for a document.
 * Errors are swallowed since sendDiagnostics crosses the LSP boundary
 * and the client may have disconnected.
 */
function triggerDiagnostics(ctx: ServerContext, uri: string): void {
  try {
    ctx.diagnosticManager.onDidChange(uri);
  } catch (err) {
    logError(ctx.connection, ErrorCategory.System, `post-didChange(${uri})`, err);
  }
}

// ---------------------------------------------------------------------------
// Implementation
// ---------------------------------------------------------------------------

async function handleOpenedOrChangedContent(
  ctx: ServerContext,
  doc: TextDocument,
  source: ModificationSource,
): Promise<void> {
  if (!isParserReady()) {
    queuePendingDocument(ctx, doc);
    return;
  }

  const isOpenEvent = ctx.justOpenedDocuments.has(doc.uri);
  const content = validateDocumentContent(ctx.connection, doc);
  if (content === null) {
    // Left recorded, some much later keystroke would look like the open event.
    ctx.justOpenedDocuments.delete(doc.uri);
    return;
  }

  const followed = ctx.index.getFile(doc.uri)?.dependencies;
  let included: ReadonlySet<string> = new Set();
  const prepareOpened = async (tree: Tree): Promise<void> => {
    included = await indexIncludedFiles(ctx, doc.uri, tree, content);
  };

  let invalidatedCount: number;
  try {
    invalidatedCount = await parseAndIndexDocument(
      ctx, doc, content, source, isOpenEvent ? prepareOpened : undefined,
    );
  } catch (err) {
    // The diagnostics say so in the file.
    if (err instanceof UnreadableText) triggerDiagnostics(ctx, doc.uri);
    else logError(ctx.connection, ErrorCategory.Parse, `onDidChangeContent(${doc.uri})`, err);
    return;
  }

  if (isOpenEvent) {
    // An edit overtook the open event before it was indexed. The document stays
    // recorded, so that the edit indexes what it includes and inherits.
    if (doc.getText() !== content) return;
    ctx.justOpenedDocuments.delete(doc.uri);
  }

  if (invalidatedCount > 1) {
    logInfo(ctx.connection, `Invalidated ${invalidatedCount} files (change in ${doc.uri})`);
  }

  if (isOpenEvent || hasNewDependency(ctx, doc.uri, followed)) indexDependencies(ctx, doc.uri, included);

  // The edit that replaced this text brings its own diagnostics.
  if (doc.getText() !== content) return;
  triggerDiagnostics(ctx, doc.uri);
}

/**
 * Whether the text now in the index depends on a file that nobody has followed:
 * one without a table, or with a table that a request built on its own.
 *
 * Only what the text before it did not depend on counts. Some dependencies never
 * get a table, and those would start a walk on every keystroke.
 */
function hasNewDependency(ctx: ServerContext, uri: string, followed: ReadonlySet<string> = new Set()): boolean {
  for (const dependency of ctx.index.getFile(uri)?.dependencies ?? []) {
    if (followed.has(dependency)) continue;
    if (ctx.indexedOnDemand.has(dependency)) return true;
    if (!ctx.index.getFile(dependency)?.symbolTable) return true;
  }
  return false;
}

/**
 * Index in the background what a document depends on.
 *
 * Both its own upsert and this walk can drop the symbol table of an open
 * document that depends on what they indexed, so one repair follows the two.
 * On open and for a new dependency only: on a keystroke it would rebuild every
 * open dependent per edit, which the stale-mark plus lazy-rebuild design exists
 * to avoid. Not awaited: diagnostics for the document must not queue behind its
 * dependencies.
 */
function indexDependencies(ctx: ServerContext, uri: string, included: ReadonlySet<string>): void {
  const walk = indexDependencyClosure(ctx, uri, included);
  // Its failure is logged below; whoever waits here wants to know only that it is over.
  const over = walk.then(() => {}, () => {}).then(() => {
    if (ctx.dependenciesInFlight.get(uri) === over) ctx.dependenciesInFlight.delete(uri);
  });
  ctx.dependenciesInFlight.set(uri, over);
  void walk
    .then(() => requestIndexRepair(ctx))
    .then(() => markInheritedDeprecations(ctx, uri))
    .catch((err) => {
      logError(ctx.connection, ErrorCategory.Index, `indexDependencyClosure(${uri})`, err);
    });
}

/**
 * Of the diagnostics, only the uses of deprecated names depend on other files.
 * If the first ones were published before those files were read, do it again:
 * the compiler's answer is cached by then.
 */
async function markInheritedDeprecations(ctx: ServerContext, uri: string): Promise<void> {
  const table = ctx.index.getFile(uri)?.symbolTable;
  if (table && possibleUses(ctx.index, table).length > 0) await ctx.diagnosticManager.republish(uri);
}

/**
 * Ask for the open documents left without a symbol table to be repaired.
 *
 * The work, and why it is needed at all, lives in `openDocumentRepair.ts`.
 * This wires it to the two ways a document is written here: a full re-index
 * (which rewires dependents, and so can invalidate another open document), and
 * a plain re-install used to settle a dependency cycle without invalidating
 * anything. Both read the live buffer, which keeps unsaved edits authoritative
 * — the lazy on-demand path reads from disk.
 */
function requestIndexRepair(ctx: ServerContext): Promise<void> {
  return scheduleIndexRepair(
    ctx,
    (doc) => repairDocument(ctx, doc, true),
    (doc) => repairDocument(ctx, doc, false),
  );
}

async function repairDocument(
  ctx: ServerContext,
  doc: TextDocument,
  rewireDependents: boolean,
): Promise<void> {
  await letRequestsGoFirst(ctx);
  // One of them may have rebuilt it.
  if (!ctx.index.isStale(doc.uri)) return;
  const content = validateDocumentContent(ctx.connection, doc);
  if (content === null) return;
  try {
    if (rewireDependents) {
      await parseAndIndexDocument(ctx, doc, content, ModificationSource.DidOpen);
      return;
    }
    const tree = parse(content, doc.uri);
    await ctx.index.upsertFile(
      doc.uri, doc.version, tree, content, ModificationSource.DidOpen,
    );
  } catch (err) {
    logError(
      ctx.connection, ErrorCategory.Parse,
      `repairOpenDocument(${doc.uri})`, err,
    );
  }
}

async function handleDidChangeContent(
  ctx: ServerContext,
  doc: TextDocument,
): Promise<void> {
  await handleOpenedOrChangedContent(ctx, doc, ModificationSource.DidChange);
}

function handleDidClose(
  ctx: ServerContext,
  uri: string,
): void {
  deleteTree(uri);
  ctx.index.removeFile(uri);
  ctx.pikeCache.delete(uri);
  ctx.autodocCache.delete(uri);
  ctx.pendingParserDocuments.delete(uri);
  ctx.justOpenedDocuments.delete(uri);
  ctx.roxenActive.delete(uri);
  const hadProblems = ctx.diagnosticDelivery.closed(uri);
  ctx.diagnosticManager.onDidClose(uri);
  ctx.workspaceCheck.closed(uri, hadProblems);
}

/**
 * Record whether this document is a Roxen file.
 *
 * Done here, on open and on change, because this is where the text is already
 * in hand and the handler is already async. Hover and completion then read a
 * plain map instead of touching the filesystem on every keystroke. The files
 * around the document matter too: diskChanges.ts asks again when they change.
 *
 * A file that stops carrying a marker stops being a Roxen file on the next
 * change, which is why this re-runs on every change rather than only on open.
 */
export async function refreshRoxenActivation(ctx: ServerContext, doc: TextDocument): Promise<void> {
  ctx.roxenActive.set(doc.uri, isRoxenOrigin(await documentRoxenOrigin(ctx, doc.uri, doc.getText())));
}

async function flushPendingParserDocuments(ctx: ServerContext): Promise<void> {
  const pending = [...ctx.pendingParserDocuments.values()];
  ctx.pendingParserDocuments.clear();
  for (const doc of pending) {
    await handleDidChangeContent(ctx, doc);
  }
}

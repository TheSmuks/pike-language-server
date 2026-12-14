/**
 * Advanced feature handlers — call hierarchy, code lens, document sync
 * (didOpen, didSave), and document links.
 *
 * Extracted from navigationHandler.ts to keep file sizes under 500 lines.
 */

import {
  type Connection,
  type CancellationToken,
} from "vscode-languageserver/node";
import type {
  CallHierarchyPrepareParams,
  CallHierarchyIncomingCallsParams,
  CallHierarchyOutgoingCallsParams,
  CallHierarchyItem,
  CallHierarchyIncomingCall,
  CallHierarchyOutgoingCall,
  TypeHierarchyPrepareParams,
  TypeHierarchySupertypesParams,
  TypeHierarchySubtypesParams,
  TypeHierarchyItem,
} from "vscode-languageserver-protocol";
import type { NavigationContext } from "./navigationHandler";
import { restoreEmptyLiveEntries, withDemotionHeld } from "./restoreLiveEntries";
import { parse, withBorrowedTree } from "../parser";
import { isPikeUnavailable } from "./pikeWorkerTypes";
import {
  prepareCallHierarchy,
  getIncomingCalls,
  getOutgoingCalls,
} from "./callHierarchy";
import {
  prepareTypeHierarchy,
  getSupertypes,
  getSubtypes,
} from "./typeHierarchy";
import { produceCodeLenses, resolveCodeLens } from "./codeLens";
import { registerDocumentLinkHandler } from "./documentLink";
import { prepareGlobalQuery } from "./workspaceResolution";
import { computeContentHash } from "./diagnosticManager";
import { uriToPath } from "../util/uri";
import { logError, logWarn, ErrorCategory } from "../util/errorLog.js";

/**
 * Register advanced feature handlers on the connection.
 */
export function registerAdvancedHandlers(
  connection: Connection,
  ctx: NavigationContext,
): void {
  registerCallHierarchyHandlers(connection, ctx);
  registerTypeHierarchyHandlers(connection, ctx);
  registerCodeLensHandler(connection, ctx);
  registerDidOpenHandler(ctx);
  registerDidSaveHandler(ctx);
  registerDocumentLinkHandler(connection, ctx.documents, () => ctx.index.resolver);
}

// ---------------------------------------------------------------------------
// Handler registration helpers
// ---------------------------------------------------------------------------

// Call hierarchy handlers (extracted to keep registration functions <50 lines)

async function handlePrepareCallHierarchy(
  params: CallHierarchyPrepareParams,
  token: CancellationToken,
  ctx: NavigationContext,
): Promise<CallHierarchyItem[] | null> {
  if (token.isCancellationRequested) return null;
  const table = await ctx.getSymbolTable(params.textDocument.uri);
  if (!table) return null;
  return prepareCallHierarchy(
    table, params.textDocument.uri,
    params.position.line, params.position.character,
  );
}

async function handleIncomingCalls(
  params: CallHierarchyIncomingCallsParams,
  token: CancellationToken,
  connection: Connection,
  ctx: NavigationContext,
): Promise<CallHierarchyIncomingCall[]> {
  if (token.isCancellationRequested) return [];
  await restoreEmptyLiveEntries(ctx.index);
  if (!ctx.index) return [];
  await prepareGlobalQuery({
    connection, index: ctx.index,
    workspaceRoot: ctx.index.workspaceRoot, cancellationToken: token,
  });
  if (token.isCancellationRequested) return [];
  return getIncomingCalls(params.item, ctx.index);
}

async function handleOutgoingCalls(
  params: CallHierarchyOutgoingCallsParams,
  token: CancellationToken,
  connection: Connection,
  ctx: NavigationContext,
): Promise<CallHierarchyOutgoingCall[]> {
  if (token.isCancellationRequested) return [];
  await restoreEmptyLiveEntries(ctx.index);
  const item = params.item;
  const uri = item.uri;
  const table = await ctx.getSymbolTable(uri);
  if (!table) return [];
  const doc = ctx.documents.get(uri);
  if (!doc) return [];
  const index = ctx.index;
  if (!index) return [];
  // prepareGlobalQuery may index the whole workspace; the parses it runs can
  // evict this document's cached tree, so hold a borrow across it.
  return withBorrowedTree(parse(doc.getText(), uri), async (tree) => {
    await prepareGlobalQuery({
      connection, index,
      workspaceRoot: index.workspaceRoot, cancellationToken: token,
    });
    if (token.isCancellationRequested) return [];
    return await getOutgoingCalls(item, tree, table, uri, index, {
      documents: ctx.documents, index, stdlibIndex: ctx.stdlibIndex,
    });
  });
}

// Type hierarchy handlers

async function handlePrepareTypeHierarchy(
  params: TypeHierarchyPrepareParams,
  token: CancellationToken,
  ctx: NavigationContext,
): Promise<TypeHierarchyItem[] | null> {
  if (token.isCancellationRequested) return null;
  const table = await ctx.getSymbolTable(params.textDocument.uri);
  if (!table) return null;
  return prepareTypeHierarchy(
    table, params.textDocument.uri,
    params.position.line, params.position.character,
  );
}

async function handleSupertypes(
  params: TypeHierarchySupertypesParams,
  token: CancellationToken,
  connection: Connection,
  ctx: NavigationContext,
): Promise<TypeHierarchyItem[]> {
  if (token.isCancellationRequested) return [];
  await restoreEmptyLiveEntries(ctx.index);
  if (!ctx.index) return [];
  const table = await ctx.getSymbolTable(params.item.uri);
  if (!table) return [];
  await prepareGlobalQuery({
    connection, index: ctx.index,
    workspaceRoot: ctx.index.workspaceRoot, cancellationToken: token,
  });
  if (token.isCancellationRequested) return [];
  return getSupertypes(ctx.index, table, params.item.uri, params.item);
}

async function handleSubtypes(
  params: TypeHierarchySubtypesParams,
  token: CancellationToken,
  connection: Connection,
  ctx: NavigationContext,
): Promise<TypeHierarchyItem[]> {
  if (token.isCancellationRequested) return [];
  await restoreEmptyLiveEntries(ctx.index);
  if (!ctx.index) return [];
  await prepareGlobalQuery({
    connection, index: ctx.index,
    workspaceRoot: ctx.index.workspaceRoot, cancellationToken: token,
  });
  if (token.isCancellationRequested) return [];
  return getSubtypes(ctx.index, params.item.uri, params.item);
}

/** Register call hierarchy request handlers (incoming/outgoing calls). */
function registerCallHierarchyHandlers(
  connection: Connection,
  ctx: NavigationContext,
): void {
  connection.onRequest(
    "textDocument/prepareCallHierarchy",
    (params, token) => handlePrepareCallHierarchy(params, token, ctx),
  );
  connection.onRequest(
    "callHierarchy/incomingCalls",
    // Sweeping queries hold demotion: see withDemotionHeld (#205).
    (params, token) => withDemotionHeld(ctx.index, () => handleIncomingCalls(params, token, connection, ctx)),
  );
  connection.onRequest(
    "callHierarchy/outgoingCalls",
    (params, token) => withDemotionHeld(ctx.index, () => handleOutgoingCalls(params, token, connection, ctx)),
  );
}

/** Register type hierarchy request handlers (supertypes/subtypes). */
function registerTypeHierarchyHandlers(
  connection: Connection,
  ctx: NavigationContext,
): void {
  connection.onRequest(
    "textDocument/prepareTypeHierarchy",
    (params, token) => handlePrepareTypeHierarchy(params, token, ctx),
  );
  connection.onRequest(
    "typeHierarchy/supertypes",
    // Sweeping queries hold demotion: see withDemotionHeld (#205).
    (params, token) => withDemotionHeld(ctx.index, () => handleSupertypes(params, token, connection, ctx)),
  );
  connection.onRequest(
    "typeHierarchy/subtypes",
    (params, token) => withDemotionHeld(ctx.index, () => handleSubtypes(params, token, connection, ctx)),
  );
}

/** Register code lens handler (reference counts above declarations). */
function registerCodeLensHandler(
  connection: Connection,
  ctx: NavigationContext,
): void {
  connection.onCodeLens(async (params, token: CancellationToken) => {
    if (token.isCancellationRequested) return null;
    const table = await ctx.getSymbolTable(params.textDocument.uri);
    if (!table) return null;

    // Emit bare lenses; reference counts are filled in lazily on resolve.
    return produceCodeLenses(table, params.textDocument.uri);
  });

  connection.onCodeLensResolve((lens) => resolveCodeLens(lens, ctx.index));
}

/** Extract AutoDoc XML if the content hash has changed. */
function extractAutodocIfStale(
  source: string,
  uri: string,
  ctx: NavigationContext,
): void {
  const autodocHash = computeContentHash(source);
  const cachedAutodoc = ctx.autodocCache.get(uri);
  if (cachedAutodoc && cachedAutodoc.hash === autodocHash) return;

  const filepath = uriToPath(uri);
  ctx.worker
    .autodoc(source, filepath)
    .then((result) => {
      if (result.xml) {
        ctx.autodocCache.set(uri, {
          xml: result.xml,
          hash: autodocHash,
          timestamp: Date.now(),
        });
      }
    })
    .catch((err: unknown) => {
      // A missing Pike binary is expected and already reported once at
      // startup; re-warning on every save is noise, not information.
      if (isPikeUnavailable(err)) return;
      logWarn(ctx.connection, `AutoDoc extraction failed for ${uri}: ${err instanceof Error ? err.message : String(err)}`);
    });
}

/** Register didOpen handler — extract AutoDoc XML + lazy dep resolution. */
function registerDidOpenHandler(ctx: NavigationContext): void {
  ctx.documents.onDidOpen((event) => {
    const doc = event.document;
    const source = doc.getText();
    if (source === undefined || source === null) {
      logError(ctx.connection, ErrorCategory.System, `registerDidOpenHandler(${doc.uri})`, new Error("unexpected null content"));
      return;
    }
    extractAutodocIfStale(source, doc.uri, ctx);

    // Fire-and-forget: resolve dependencies for background-indexed files.
    // This is a no-op if the file was already fully resolved (upsertFile).
    ctx.index.ensureDependenciesResolved(doc.uri).catch(() => {
      // Swallow — dependency resolution failure is non-critical.
      // Cross-file features will gracefully return no results.
    });
  });
}

/** Register didSave handler — diagnostics + AutoDoc extraction. */
function registerDidSaveHandler(ctx: NavigationContext): void {
  ctx.documents.onDidSave(async (event) => {
    const doc = event.document;

    // Delegate to DiagnosticManager (handles cache, diagnose, publish)
    await ctx.diagnosticManager.onDidSave(doc.uri);

    // Extract AutoDoc XML alongside diagnostics (non-critical)
    const source = doc.getText();
    extractAutodocIfStale(source, doc.uri, ctx);
  });
}

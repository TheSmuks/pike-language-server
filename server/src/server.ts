/**
 * Pike Language Server — main entry point.
 *
 * Communicates over stdio. Provides documentSymbol, definition, references,
 * hover, completion, rename, and diagnostics (parse errors + Pike compilation).
 *
 * Architecture:
 * - `createPikeServer(connection)` — wires all handlers onto a connection.
 *   Used by tests to create an in-process server with PassThrough streams.
 * - Top-level `connection.listen()` — the production entry point over stdio.
 */

import {
  createConnection,
  ResponseError,
  ErrorCodes,
  type Connection,
} from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";

import { registerHoverHandler } from "./features/hoverHandler";
import { registerFormattingHandler } from "./features/formattingHandler";
import { registerNavigationHandlers } from "./features/navigationHandler";
import { trackRequests } from "./features/requestPriority";
import { handleInitialized, type InitializedContext } from "./serverLifecycle";
import { startWithSettings, updateSettings } from "./settingsUpdate";

import {
  createServerContext,
  getSymbolTable,
  type ServerContext,
  type AutodocEntry,
  documentRoxenOrigin,
} from "./serverContext";
import { PikeWorker } from "./features/pikeWorker";
import { LRUCache } from "./util/lruCache";
import type { WorkspaceIndex } from "./features/workspaceIndex";
import type { DiagnosticManager } from "./features/diagnosticManager";
import { registerInitHandler } from "./serverInitHandler";
import { listenForFolderChanges } from "./folderChanges";
import { filesAppeared, registerFileWatchHandlers } from "./serverFileWatchHandler";
import { registerShutdownHandler } from "./serverShutdownHandler";
import { registerDocumentHandlers } from "./serverDocumentHandler";
import { registerCommandHandler } from "./serverCommands";
import { withRealNames } from "./clientNames";
import { fitAnswers } from "./features/fitAnswers";
import { registerPullDiagnostics } from "./features/diagnosticDelivery";

// ---------------------------------------------------------------------------
// Server factory — reusable for production and tests
// ---------------------------------------------------------------------------

export interface PikeServer {
  connection: Connection;
  documents: import("vscode-languageserver/node").TextDocuments<TextDocument>;
  index: WorkspaceIndex;
  worker: PikeWorker;
  autodocCache: LRUCache<AutodocEntry>;
  diagnosticManager: DiagnosticManager;
  /** Server context for test inspection (resource state, config, etc.). */
  context: ServerContext;
}

export function createPikeServer(toClient: Connection): PikeServer {
  const connection = withRealNames(toClient, () => ctx.clientFolders);
  const ctx: ServerContext = createServerContext(connection);

  // -- Initialization handlers --
  registerInitHandler(connection, ctx);

  registerPostInitHandler(connection, ctx);

  // -- File watchers & renames --
  registerFileWatchHandlers(connection, ctx);

  // -- Extracted feature handlers --
  registerFeatureHandlers(connection, ctx);

  // -- Shutdown --
  registerShutdownHandler(connection, ctx);

  // -- Text document lifecycle --
  registerDocumentHandlers(ctx.documents, ctx);

  ctx.documents.listen(connection);
  return buildReturn(ctx, toClient);
}

// ---------------------------------------------------------------------------
// Thin registration helpers (each under 50 lines)
// ---------------------------------------------------------------------------

function registerPostInitHandler(
  connection: Connection,
  ctx: ServerContext,
): void {
  const started = initializedContext(connection, ctx);
  connection.onInitialized(() => {
    const start = startWithSettings(ctx, started, () => handleInitialized(started));
    listenForFolderChanges(ctx, started);
    return start;
  });
  connection.onDidChangeConfiguration(({ settings }) => updateSettings(ctx, started, settings));
}

/** `ctx` for the start-up steps. Accessors: settings and shutdown change or read these later. */
function initializedContext(connection: Connection, ctx: ServerContext): InitializedContext {
  return {
    connection,
    documents: ctx.documents,
    get index() { return ctx.index; },
    worker: ctx.worker,
    diagnosticManager: ctx.diagnosticManager,
    get backgroundIndexEnabled() { return ctx.backgroundIndexEnabled; },
    get backgroundIndexBatchSize() { return ctx.backgroundIndexBatchSize; },
    get clientFeatures() { return ctx.clientFeatures; },
    get clientTellsPikeNotFound() { return ctx.settings.startOptions.pikeNotFoundNotification; },
    resourceConfig: ctx.resourceConfig,
    resourceState: ctx.resourceState,
    get backgroundIndexCts() { return ctx.backgroundIndexCts; },
    set backgroundIndexCts(source) { ctx.backgroundIndexCts = source; },
    get memoryTimer() { return ctx.memoryTimer; },
    set memoryTimer(timer) { ctx.memoryTimer = timer; },
  };
}

/**
 * What runs before each request: it records activity and waits for a
 * hibernated server to wake up, which costs nothing when it is awake.
 */
function requestGate(ctx: ServerContext): () => Promise<void> {
  return async () => {
    // LSP lifecycle, enforced before anything else touches server state: a
    // request after `shutdown` used to be served normally, and serving it
    // respawned the Pike worker that shutdown had just killed.
    if (ctx.lifecycleState === "shutdown") {
      throw new ResponseError(ErrorCodes.InvalidRequest, "Server is shutting down");
    }
    if (ctx.lifecycleState === "uninitialized") {
      throw new ResponseError(ErrorCodes.ServerNotInitialized, "Server is not initialized");
    }
    ctx.hibernationManager.recordActivity();
    await ctx.hibernationManager.wakeGate();
  };
}

function registerFeatureHandlers(
  connection: Connection,
  ctx: ServerContext,
): void {
  // Use getters for fields that are replaced during initialization.
  // ctx.index is a placeholder at registration time; handleInitialize
  // replaces it with the real index. A direct value capture would hold
  // the stale placeholder forever.
  const beforeRequest = requestGate(ctx);
  const handlerContext = {
    documents: ctx.documents,
    get index() { return ctx.index; },
    worker: ctx.worker,
    getSymbolTable: (uri: string) => getSymbolTable(ctx, uri),
    autodocCache: ctx.autodocCache,
    get stdlibIndex() { return ctx.stdlibIndex; },
    get predefBuiltins() { return ctx.predefBuiltins; },
    get predefAutodoc() { return ctx.predefAutodoc; },
    get roxenIndex() { return ctx.roxenIndex; },
    get roxenActive() { return ctx.roxenActive; },
    roxenOrigin: (uri: string, source: string) => documentRoxenOrigin(ctx, uri, source),
    diagnosticManager: ctx.diagnosticManager,
    upsertInFlight: ctx.upsertInFlight,
    get debugTelemetry() { return ctx.debugTelemetry; },
    get clientFeatures() { return ctx.clientFeatures; },
    get clientOpensReferences() { return ctx.clientOpensReferences; },
    connection: ctx.connection,
    filesAppeared: (uris: string[]) => filesAppeared(ctx, uris),
    beforeRequest,
  };

  // Not tracked: they are asked when something is stuck, and must not wait for it.
  registerCommandHandler(connection, ctx, beforeRequest);
  registerPullDiagnostics(connection, ctx, beforeRequest);
  const tracked = fitAnswers(trackRequests(connection, ctx), () => ctx.clientFeatures);
  registerHoverHandler(tracked, handlerContext);
  registerNavigationHandlers(tracked, handlerContext);
  registerFormattingHandler(tracked, {
    documents: ctx.documents,
    formattingConfig: ctx.formattingConfig,
    beforeRequest,
  });
}

function buildReturn(ctx: ServerContext, connection: Connection): PikeServer {
  return {
    connection,
    documents: ctx.documents,
    get index() { return ctx.index; },
    worker: ctx.worker,
    autodocCache: ctx.autodocCache,
    diagnosticManager: ctx.diagnosticManager,
    context: ctx,
  };
}

// ---------------------------------------------------------------------------
// Production entry: handled by main.ts
// ---------------------------------------------------------------------------

// server.ts is imported by main.ts, which handles process entry.
// Do NOT start listening here — main.ts owns the entry point.
// Having two connection.listen() calls on the same stdio causes protocol
// corruption (undefined document content → "Cannot read properties of
// undefined (reading 'charAt')").

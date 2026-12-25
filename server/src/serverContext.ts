/**
 * Server context — shared mutable state and caches for a Pike server instance.
 *
 * Extracted from server.ts to keep createPikeServer under the 50-line
 * TigerStyle function limit.
 */

import { readClientFeatures, type ClientFeatures } from "./clientFeatures";
import { FileOutlines } from "./features/fileOutline";
import type { FoundFile } from "./features/dependencyClosure";
import type { Connection } from "vscode-languageserver/node";
import { TextDocuments } from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import { initParser } from "./parser";
import { WorkspaceIndex, ModificationSource } from "./features/workspaceIndex";
import { withDocumentVersions } from "./features/fitAnswers";
import { holdsOldIncludes } from "./features/workspaceTypes";
import { PikeWorker } from "./features/pikeWorker";
import { LRUCache } from "./util/lruCache";
import type { PikeCacheEntry } from "./features/diagnosticManager";
import type { SymbolTable } from "./features/symbolTable";
import {
  loadStdlibAutodocIndex,
  loadPredefBuiltinIndex,
  loadPredefAutodocIndex,
} from "./util/staticDataValidation.js";
import * as bundledData from "./bundledData";
import { logError, logInfo, logWarn, ErrorCategory } from "./util/errorLog.js";
import { parse } from "./parser";
import { DiagnosticManager } from "./features/diagnosticManager";
import { defaultResourceConfig } from "./features/resourceConfiguration";
import { DEFAULT_SETTINGS } from "./settings";
import { createSettingsState, type SettingsState } from "./applySettings";
import type { ResourceConfiguration } from "./features/resourceTypes";
import { ResourceStateTracker, createResourceStateSender } from "./features/resourceState";
import { HibernationManager, HIBERNATION_DEFAULTS } from "./features/hibernation";
import { CancellationTokenSource } from "vscode-languageserver/node";
import { roxenOrigin, type RoxenOrigin } from "./features/roxenActivation";
import { fileURLToPath } from "node:url";
import { asRoxenIndex, type RoxenIndexData } from "./features/roxenIndex";

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface AutodocEntry {
  xml: string;
  hash: string;
  timestamp: number;
}

export interface FormattingConfig {
  insertFinalNewline: boolean;
  operatorSpacing: boolean;
}

/**
 * Where the server is in the LSP lifecycle.
 *
 * The protocol requires a request before `initialize` to fail with
 * ServerNotInitialized, a second `initialize` to fail with InvalidRequest, and
 * any request after `shutdown` to fail with InvalidRequest. All three were
 * answered normally instead — and answering after shutdown respawned the Pike
 * worker that shutdown had just killed, leaving an orphan process behind.
 */
export type LifecycleState = "uninitialized" | "running" | "shutdown";

export interface ServerContext {
  connection: Connection;
  /** LSP lifecycle position — see LifecycleState. */
  lifecycleState: LifecycleState;
  documents: TextDocuments<TextDocument>;
  worker: PikeWorker;
  autodocCache: LRUCache<AutodocEntry>;
  pikeCache: LRUCache<PikeCacheEntry>;
  index: WorkspaceIndex;
  diagnosticManager: DiagnosticManager;
  upsertInFlight: Map<string, Promise<any>>;
  /** Per document, its newest open or edit while the index does not hold it yet. */
  editsInFlight: Map<string, Promise<void>>;
  /** Feature requests whose answer is not ready yet. */
  requestsRunning: Set<Promise<unknown>>;
  /** Dependency walks under way, each with the files it parsed but has not built. */
  dependencyWalks: Set<Map<string, FoundFile>>;
  /** Per document, the walk through what it depends on, until it ends. */
  dependenciesInFlight: Map<string, Promise<void>>;
  /** Files a request indexed, whose own dependencies no walk has followed yet. */
  indexedOnDemand: Set<string>;
  /** Declarations of files outside the index, read when a name leads there. */
  outlines: FileOutlines;
  formattingConfig: FormattingConfig;
  backgroundIndexEnabled: boolean;
  backgroundIndexBatchSize: number;
  /** What the client said about settings, and what applies. */
  settings: SettingsState;
  /** The folders the client has open, in its order: more, maybe, than the index searches. */
  clientFolders: string[];
  /** While folders were added or removed and the index is not yet that of the new list. */
  foldersChanging?: Promise<void>;
  /** What the client announced. Set by `initialize`. */
  clientFeatures: ClientFeatures;
  /** The client has the command `pike.showReferences` (its option says so). */
  clientOpensReferences: boolean;
  /** The client handles `pike/compilerChecks` (its option says so). */
  clientShowsCompilerChecks: boolean;
  backgroundIndexCts?: import("vscode-languageserver/node").CancellationTokenSource;
  memoryTimer?: ReturnType<typeof setInterval>;
  stdlibIndex: Record<string, { signature: string; markdown: string }>;
  predefBuiltins: Record<string, string>;
  predefAutodoc: Record<string, {
    signature: string;
    markdown: string;
    params?: Array<{ name: string; type: string }>;
    returnType?: string;
  }>;
  /** Enables verbose internal telemetry logs for race/staleness debugging. */
  debugTelemetry: boolean;
  /** `pike.roxen.mode` — whether files may be treated as Roxen files. */
  roxenMode: import("./features/roxenActivation").RoxenMode;
  /** Bundled Roxen vocabulary, used when no installation resolves a symbol. */
  roxenIndex: RoxenIndexData;
  /**
   * Which open documents are Roxen files, keyed by URI.
   *
   * Activation is decided once per document change, where the text is already
   * in hand and the handler is already async, rather than on every hover and
   * keystroke — the directory-inheritance tier reads the filesystem, and
   * completion must not.
   */
  roxenActive: Map<string, boolean>;
  /** Latest document version dropped while parser initialization was pending. */
  pendingParserDocuments: Map<string, TextDocument>;
  /**
   * URIs whose didOpen has been seen but whose first content event has not.
   *
   * `TextDocuments` emits didOpen and didChangeContent back to back on open,
   * so the content handler cannot tell the initial event from a keystroke.
   * The didOpen listener records the URI synchronously and the content handler
   * consumes it, which is what lets the open path do work — repairing the
   * index entries of open documents its upsert invalidated — that must never
   * run per keystroke. Bounded by the open document set: entries are removed
   * on the first content event and on close.
   */
  justOpenedDocuments: Set<string>;
  /**
   * Coalescing state for the open-document index repair.
   *
   * Both the post-open upsert and the dependency-closure walk ask for a
   * repair, and several documents can open in the same tick. A request that
   * arrives while a pass is running sets `rerun` rather than starting a pass
   * of its own.
   */
  indexRepair: { inFlight: Promise<void> | null; rerun: boolean; requestedAt: number };
  /** Resource-resilience configuration (indexing, memory). Changed in place. */
  resourceConfig: ResourceConfiguration;
  /** Resource-state tracker (activity, hibernation, state transitions). */
  resourceState: ResourceStateTracker;
  /** Hibernation manager — tracks idle timer and triggers hibernate/wake. */
  hibernationManager: HibernationManager;
}

// ---------------------------------------------------------------------------
// Cache creation helper
// ---------------------------------------------------------------------------

/**
 * Create the autodoc and pike LRU caches. Not coupled: a new compiler answer
 * says nothing about the documentation, which is taken on open and on save.
 */
function createCaches(): {
  autodocCache: LRUCache<AutodocEntry>;
  pikeCache: LRUCache<PikeCacheEntry>;
} {
  const autodocCache = new LRUCache<AutodocEntry>({
    maxEntries: 50,
    maxBytes: 5 * 1024 * 1024,
    estimateSize: (entry) => entry.xml.length,
  });

  const pikeCache = new LRUCache<PikeCacheEntry>({
    maxEntries: 50,
    maxBytes: 25 * 1024 * 1024,
    estimateSize: (entry) => JSON.stringify(entry).length,
  });

  return { autodocCache, pikeCache };
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Worker setup helper
// ---------------------------------------------------------------------------

function setupWorker(connection: Connection): PikeWorker {
  const worker = new PikeWorker();
  worker.setErrorHandler((ctx, err) => {
    logError(connection, ErrorCategory.Worker, ctx, err);
  });
  worker.setWarningHandler((ctx, msg) => {
    logWarn(connection, `[${ctx}] ${msg}`);
  });
  return worker;
}

// ---------------------------------------------------------------------------
// Diagnostic manager factory
// ---------------------------------------------------------------------------

/** `context` is called once documents are open, long after it is set. */
function createDiagnosticManager(
  worker: PikeWorker,
  documents: TextDocuments<TextDocument>,
  connection: Connection,
  index: WorkspaceIndex,
  pikeCache: LRUCache<PikeCacheEntry>,
  context: () => ServerContext,
): DiagnosticManager {
  return new DiagnosticManager({
    worker,
    documents,
    connection,
    index,
    pikeCache,
    cacheSet: (uri, entry) => { pikeCache.set(uri, entry); },
    debugTelemetry: DEFAULT_SETTINGS.debugTelemetry,
    compilerChecks: {
      origin: (uri, source) => documentRoxenOrigin(context(), uri, source),
      roxenIndex: () => context().roxenIndex,
      clientHandlesNotification: () => context().clientShowsCompilerChecks,
    },
    getSymbolTable: uri => getSymbolTable(context(), uri),
  });
}

// ---------------------------------------------------------------------------
// Static data loading helper
// ---------------------------------------------------------------------------

function loadStaticIndices(connection: Connection) {
  return {
    stdlibIndex: loadStdlibAutodocIndex(bundledData.stdlibAutodoc, connection),
    predefBuiltins: loadPredefBuiltinIndex(bundledData.predefBuiltins, connection),
    predefAutodoc: loadPredefAutodocIndex(bundledData.predefAutodoc, connection),
    roxenIndex: loadRoxenIndex(connection),
  };
}

/**
 * Validate and return the bundled Roxen index.
 *
 * `asRoxenIndex` already degrades to an empty index on a malformed file, but
 * silently — and silence here looks exactly like "this file is not a Roxen
 * file", which is the state a user would spend a long time trying to explain.
 * The other three static indices say what a failed load costs; this one now
 * does too.
 */
function loadRoxenIndex(connection: Connection): RoxenIndexData {
  const index = asRoxenIndex(bundledData.roxenIndex);
  if (Object.keys(index.symbols).length > 0) return index;

  logWarn(
    connection,
    "roxen-index.json validation failed — Roxen constants and API symbols will be unavailable",
  );
  return index;
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/**
 * Create hibernation hooks referencing the worker, index, and bg-index CTS holder.
 * The manager drives hibernate/wake via these callbacks.
 *
 * The index arrives as a mutable ref, not a value. These hooks are built before
 * `initialize`, while `ctx.index` is still the `/tmp/unused` placeholder, and
 * `serverInitHandler` swaps in the real index once it knows the workspace root.
 * Capturing the placeholder by value meant hibernation saved an empty index
 * under `/tmp/unused` and cleared one nobody read — silently, since neither
 * operation errors, so waking simply never found a warm cache.
 */
export function createHibernationHooks(
  connection: Connection,
  worker: PikeWorker,
  indexRef: { current: WorkspaceIndex },
  bgIndexCtsHolder: { cts?: CancellationTokenSource },
): import("./features/hibernation").HibernationCallbacks {
  return {
    onCancelBackgroundIndex: async () => {
      if (bgIndexCtsHolder.cts) {
        bgIndexCtsHolder.cts.cancel();
        bgIndexCtsHolder.cts = new CancellationTokenSource();
      }
    },
    onSaveCache: async () => {
      const { saveCache, computeWasmHash } = await import("./features/persistentCache");
      const { resolve: resolvePath, dirname: dirnamePath } = await import("node:path");
      const { fileURLToPath: toFilePath } = await import("node:url");
      const wasmPath = resolvePath(
        dirnamePath(toFilePath(import.meta.url)),
        "tree-sitter-pike.wasm",
      );
      const wasmHash = computeWasmHash(wasmPath);
      await saveCache(indexRef.current.workspaceRoot, indexRef.current, wasmHash);
    },
    onClearIndex: () => { indexRef.current.clear(); },
    onStopWorker: () => { worker.stop(); },
    onWakeStart: async () => {
      // Rehydration happens through normal on-demand indexing on next request.
    },
    onSustainedActivity: () => {
      logInfo(connection, "[hibernation] sustained activity — scheduling reindex");
    },
  };
}

/**
 * Create the shared mutable server context (documents, caches, index, etc.).
 * Called once at the top of createPikeServer.
 */
/** Resource-resilience tracker, with the cancellation source it owns. */
function createResourceState(connection: Connection): ResourceStateTracker {
  return new ResourceStateTracker(
    createResourceStateSender(connection),
    new CancellationTokenSource(),
  );
}

export function createServerContext(
  connection: Connection,
): ServerContext {
  const documents = new TextDocuments(TextDocument);
  // Fire-and-forget parser init. handleInitialized awaits the cached promise.
  initParser().catch(() => {});

  const worker = setupWorker(connection);
  const { autodocCache, pikeCache } = createCaches();
  // Placeholder until `initialize` supplies the real workspace root. Held in a
  // ref so everything built before then — the hibernation hooks below — follows
  // the swap instead of freezing onto `/tmp/unused`.
  const indexRef = { current: new WorkspaceIndex({ workspaceRoot: "/tmp/unused" }) };
  const diagnosticManager = createDiagnosticManager(
    worker, documents, withDocumentVersions(connection, documents, () => context.clientFeatures), indexRef.current, pikeCache,
    () => context,
  );
  const { stdlibIndex, predefBuiltins, predefAutodoc, roxenIndex } = loadStaticIndices(connection);

  const resourceState = createResourceState(connection);

  // Mutable holder for the background-index CTS.
  const bgIndexCtsHolder: { cts?: CancellationTokenSource } = {};

  const hibernationManager = new HibernationManager(
    { ...HIBERNATION_DEFAULTS, idleTimeoutMs: HIBERNATION_DEFAULTS.idleTimeoutMs },
    createHibernationHooks(connection, worker, indexRef, bgIndexCtsHolder),
  );

  const context: ServerContext = {
    connection,
    documents,
    worker,
    autodocCache,
    pikeCache,
    // Backed by the ref so `ctx.index = …` in serverInitHandler is visible to
    // everything that captured it before initialize.
    get index() { return indexRef.current; },
    set index(next: WorkspaceIndex) { indexRef.current = next; },
    diagnosticManager,
    stdlibIndex,
    predefBuiltins,
    predefAutodoc,
    roxenIndex,
    resourceState,
    hibernationManager,
    ...mutableContextDefaults(),
  };
  return context;
}

/** What the open document `uri` with the text `source` has to do with Roxen. */
export async function documentRoxenOrigin(ctx: ServerContext, uri: string, source: string): Promise<RoxenOrigin> {
  try {
    return await roxenOrigin(fileURLToPath(uri), source, {
      mode: ctx.roxenMode,
      roxenHome: ctx.index.roxenPaths?.roxenHome ?? null,
      workspaceRoot: ctx.index.workspaceRoot,
      resolveInherit: async (name, file) => (await ctx.index.resolver.resolveInherit(`"${name}"`, true, file))?.uri ?? null,
    });
  } catch {
    // A non-file URI (untitled buffer) has no path to walk. That is no reason
    // to fail the change or the compile that asked.
    return ctx.roxenMode === "on" ? "own" : ctx.roxenMode === "off" ? "off" : "plain";
  }
}

/**
 * The context fields that start at a fixed value and are rewritten later by
 * `initialize` or by request handlers. Fresh objects every call — sharing a
 * Map between connections would leak one workspace's state into another.
 */
function mutableContextDefaults() {
  return {
    lifecycleState: "uninitialized" as LifecycleState,
    upsertInFlight: new Map<string, Promise<any>>(),
    editsInFlight: new Map<string, Promise<void>>(),
    requestsRunning: new Set<Promise<unknown>>(),
    dependencyWalks: new Set<Map<string, FoundFile>>(),
    dependenciesInFlight: new Map<string, Promise<void>>(),
    indexedOnDemand: new Set<string>(),
    outlines: new FileOutlines(),
    formattingConfig: { insertFinalNewline: DEFAULT_SETTINGS.formatInsertFinalNewline, operatorSpacing: DEFAULT_SETTINGS.formatOperatorSpacing },
    backgroundIndexEnabled: DEFAULT_SETTINGS.backgroundIndexEnabled,
    backgroundIndexBatchSize: DEFAULT_SETTINGS.backgroundIndexBatchSize,
    clientFolders: [],
    clientFeatures: readClientFeatures(),
    clientOpensReferences: false,
    clientShowsCompilerChecks: false,
    debugTelemetry: DEFAULT_SETTINGS.debugTelemetry,
    roxenMode: DEFAULT_SETTINGS.roxenMode,
    roxenActive: new Map<string, boolean>(),
    pendingParserDocuments: new Map<string, TextDocument>(),
    justOpenedDocuments: new Set<string>(),
    indexRepair: { inFlight: null as Promise<void> | null, rerun: false, requestedAt: 0 },
    settings: createSettingsState(),
    resourceConfig: defaultResourceConfig(),
  };
}

// ---------------------------------------------------------------------------
// Cache helpers
// ---------------------------------------------------------------------------

/** Clear both the pike and autodoc caches. */
export function cacheClear(ctx: ServerContext): void {
  ctx.pikeCache.clear();
  ctx.autodocCache.clear();
}

// ---------------------------------------------------------------------------
// Symbol table resolver
// ---------------------------------------------------------------------------

/**
 * Get or build the symbol table for a document.
 * Uses the workspace index for lazy rebuild.
 */
export async function getSymbolTable(
  ctx: ServerContext,
  uri: string,
): Promise<SymbolTable | null> {
  const doc = ctx.documents.get(uri);
  const entry = ctx.index.getFile(uri);
  if (entry?.symbolTable) {
    // Open documents are authoritative. Returning an older indexed table for
    // the current document lets semantic token ranges from a previous edit get
    // cached under the new version, which paints partial words after rapid edits.
    if (!doc || (entry.version === doc.version && !holdsOldIncludes(entry))) return entry.symbolTable;
  }

  const inFlight = ctx.upsertInFlight.get(uri);
  if (inFlight) {
    await inFlight;
    const currentDoc = ctx.documents.get(uri);
    const currentTable = ctx.index.getSymbolTable(uri);
    if (currentTable && (!currentDoc || currentTable.version === currentDoc.version)) {
      return currentTable;
    }
  }

  const currentDoc = ctx.documents.get(uri);
  if (!currentDoc) return null;

  try {
    const content = currentDoc.getText();
    const tree = parse(content, uri);
    const promise = ctx.index.upsertFile(
      uri, currentDoc.version, tree, content, ModificationSource.DidChange,
    );
    ctx.upsertInFlight.set(uri, promise);
    try {
      await promise;
    } finally {
      // Guard: only delete if this promise is still the in-flight one.
      // A concurrent operation for the same URI may have overwritten it.
      if (ctx.upsertInFlight.get(uri) === promise) {
        ctx.upsertInFlight.delete(uri);
      }
    }
    const updatedTable = ctx.index.getSymbolTable(uri);
    if (updatedTable?.version !== currentDoc.version) return null;
    return updatedTable;
  } catch (err) {
    logError(ctx.connection, ErrorCategory.Index, `getSymbolTable(${uri})`, err);
    return null;
  }
}

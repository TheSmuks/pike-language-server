/**
 * Server lifecycle handlers — post-initialization and configuration changes.
 *
 * Extracted from server.ts to keep the main file under the 500-line
 * project convention.
 */

import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Connection, TextDocuments, DidChangeWatchedFilesNotification, CancellationTokenSource } from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import { isParserReady, parse, initParser } from "./parser";
import type { WorkspaceIndex } from "./features/workspaceIndex";
import { ModificationSource } from "./features/workspaceIndex";
import { indexWorkspaceFiles } from "./features/backgroundIndex";
import { loadCache, deserializeSymbolTable, computeWasmHash, type CachedFileEntry } from "./features/persistentCache";
import { loadManifest, restoreStubs } from "./features/cacheManifest";
import { SymbolIndex } from "./features/symbolIndex";
import { PikeWorker, PikeUnavailableError } from "./features/pikeWorker";
import { isPikeAllowed } from "./features/pikeTrust";
import { logError, logInfo, logWarn, ErrorCategory, logUnsupportedCharset } from "./util/errorLog.js";
import { isOlderThanPike8 } from "./version.js";
import { readSource } from "./util/sourceDecoder.js";
import type { DiagnosticManager } from "./features/diagnosticManager";
import { hashContent } from "./features/cacheHash";
import { createIndexWarmRefresh } from "./features/indexWarmRefresh";
import { isOverMemoryBudget } from "./serverInitHandler";
import type { ResourceConfiguration } from "./features/resourceTypes";
import type { ResourceStateTracker } from "./features/resourceState";
import { createHeapPressureGovernor } from "./features/memoryGovernor";
import type { HibernationManager } from "./features/hibernation";

// ---------------------------------------------------------------------------
// Fail-fast error handlers (T040)
// ---------------------------------------------------------------------------

/**
 * Install process-level fail-fast error handlers.
 * uncaughtException → logged, then process.exit(1).
 * unhandledRejection → logged as critical (Node 15+ exits by default).
 */
export function installFailFastHandlers(): void {
  const fakeConn = { console: { error: (msg: string) => process.stderr.write(msg + "\n") } } as unknown as Parameters<typeof logError>[0];

  process.on("uncaughtException", (err: Error) => {
    logError(fakeConn, ErrorCategory.System, "uncaughtException (fatal)", err);
    setImmediate(() => process.exit(1));
  });

  process.on("unhandledRejection", (reason: unknown) => {
    logError(fakeConn, ErrorCategory.System, "unhandledRejection (fatal)", reason);
  });
}

// ---------------------------------------------------------------------------
// Cache restore + refresh (M2: two-phase startup)
// ---------------------------------------------------------------------------

/**
 * Restore cached entries into the index. Skips files already present.
 * Reconstructs forward dependencies from serialized dependency lists.
 */
function restoreCachedEntries(
  index: WorkspaceIndex,
  cached: CachedFileEntry[],
): number {
  let restored = 0;
  for (const entry of cached) {
    if (!entry.symbolTable) continue;
    if (index.getFile(entry.uri)) continue;

    const table = deserializeSymbolTable(entry.symbolTable);
    const fileEntry = index.upsertCachedFile(
      entry.uri, entry.version, table, entry.contentHash,
    );
    if (entry.dependencies.length > 0) {
      index.restoreDependencies(fileEntry.uri, new Set(entry.dependencies));
    }
    restored++;
  }
  return restored;
}

/**
 * Check if a single cached entry's content hash matches disk.
 * Returns the disk content string if stale, undefined if up-to-date.
 */
async function checkEntryStaleness(
  connection: Connection,
  entry: CachedFileEntry,
  index: WorkspaceIndex,
): Promise<string | undefined> {
  const current = index.getFile(entry.uri);
  if (!current) return undefined;
  if (
    current.lastModSource === ModificationSource.DidOpen ||
    current.lastModSource === ModificationSource.BackgroundIndex
  ) {
    return undefined; // Already re-indexed
  }

  try {
    const filePath = fileURLToPath(entry.uri);
    const diskContent = await readSource(filePath, (declared) =>
      logUnsupportedCharset(connection, `checkEntryStaleness(${filePath})`, declared),
    );
    const diskHash = hashContent(diskContent);
    if (diskHash === entry.contentHash) return undefined;
    return diskContent;
  } catch {
    return undefined;
  }
}

/**
 * Background refresh of cached entries whose content has changed on disk.
 * Reads each cached file, hashes it, re-indexes changed files and
 * invalidates their dependents via invalidateWithDependents (M3).
 */
async function refreshStaleCacheEntries(
  connection: Connection,
  index: WorkspaceIndex,
  cached: CachedFileEntry[],
): Promise<number> {
  if (!isParserReady()) return 0;

  let reindexed = 0;

  for (const entry of cached) {
    if (!entry.symbolTable) continue;

    const diskContent = await checkEntryStaleness(connection, entry, index);
    if (!diskContent) continue;

    index.invalidateWithDependents(entry.uri);
    try {
      const tree = parse(diskContent, entry.uri);
      index.upsertBackgroundFile(entry.uri, 0, tree, diskContent);
      reindexed++;
    } catch (err) {
      // Failure left the entry invalidated; surface it, don't count as reindexed.
      logError(connection, ErrorCategory.Index, `refreshStaleCacheEntries(${entry.uri})`, err);
    }
  }

  return reindexed;
}

export interface InitializedContext {
  connection: Connection;
  documents: TextDocuments<TextDocument>;
  index: WorkspaceIndex;
  worker: PikeWorker;
  diagnosticManager: DiagnosticManager;
  formattingConfig: { insertFinalNewline: boolean; operatorSpacing: boolean };
  backgroundIndexEnabled: boolean;
  backgroundIndexBatchSize: number;
  clientSupportsWatchedFiles: boolean;
  clientSupportsSemanticTokensRefresh: boolean;
  backgroundIndexCts?: import("vscode-languageserver-protocol").CancellationTokenSource;
  memoryTimer?: ReturnType<typeof setInterval>;
  /** Phase 3: resource config for memory-budget checks. */
  resourceConfig: ResourceConfiguration;
  /** Phase 3: resource state tracker for degraded-mode transitions. */
  resourceState: ResourceStateTracker;
  /** Phase 6: hibernation manager for idle-session hibernation. */
  hibernationManager?: HibernationManager;
}

// ---------------------------------------------------------------------------
// Post-init steps
// ---------------------------------------------------------------------------

async function initParserStep(connection: Connection): Promise<void> {
  try {
    logInfo(connection, "[init] step 7a: initializing tree-sitter parser");
    await initParser();
    logInfo(connection, "[init] step 7a: parser initialized");
  } catch (err) {
    logError(connection, ErrorCategory.System, "[init] step 7a FAILED: parser init", err);
  }
}

async function indexOpenDocumentsStep(
  connection: Connection,
  documents: TextDocuments<TextDocument>,
  index: WorkspaceIndex,
): Promise<void> {
  const openDocs = documents.all();
  if (openDocs.length > 0) {
    logInfo(connection, `[init] step 7b: indexing ${openDocs.length} open document(s)`);
    for (const doc of openDocs) {
      try {
        const content = doc.getText();
        const tree = parse(content, doc.uri);
        await index.upsertFile(
          doc.uri, doc.version, tree, content, ModificationSource.DidOpen,
        );
      } catch (err) {
        logError(connection, ErrorCategory.Index, `[init] step 7b: failed to index ${doc.uri}`, err);
      }
    }
    logInfo(connection, "[init] step 7b: open documents indexed");
  } else {
    logInfo(connection, "[init] step 7b: no open documents to index");
  }
}

function probePikeBinaryStep(connection: Connection, worker: PikeWorker): void {
  logInfo(connection, "[init] step 7c: probing Pike binary");
  worker.ping().catch((err: unknown) => {
    if (err instanceof PikeUnavailableError) {
      logInfo(connection, "[init] step 7c: Pike binary NOT found — degraded mode");
      try {
        connection.window.showWarningMessage(
          "Pike binary not found. Syntax highlighting and navigation still work. " +
          "Install Pike for diagnostics, hover info, and completion.",
        );
      } catch {
        // Connection may be closed during teardown
      }
    } else {
      logError(connection, ErrorCategory.Worker, "[init] step 7c: Pike ping failed", err);
    }
  });
}

function registerFileWatchersStep(connection: Connection, index: WorkspaceIndex, clientSupportsWatchedFiles: boolean): void {
  if (clientSupportsWatchedFiles) {
    logInfo(connection, "[init] step 7d: registering file watchers");
    connection.client.register(
      DidChangeWatchedFilesNotification.type,
      {
        watchers: [
          { globPattern: '**/*.{pike,pmod,h,inc}' },
        ],
      },
    ).then(() => { index.filesOnDisk.isWatched = true; }, () => {
      // Registration may still fail (e.g., client rejects it)
    });
  } else {
    logInfo(connection, "[init] step 7d: skipped — client does not support file watchers");
  }
}

function warmUpPikeWorker(connection: Connection, worker: PikeWorker, backgroundIndexEnabled: boolean): void {
  if (!backgroundIndexEnabled) return;
  worker.warmUp().then((ready) => {
    if (ready) {
      const version = worker.pikeVersion || "unknown"; // Empty when Pike's text cannot be read.
      logInfo(connection, `[init] Pike worker pre-warmed successfully (Pike ${version})`);
      if (isOlderThanPike8(version)) {
        logWarn(connection, `[init] Pike version ${version} predates 8.0 — some features may not work correctly`);
      }
    } else {
      logInfo(connection, "[init] Pike worker warm-up skipped (Pike unavailable)");
    }
  });
}

function startBackgroundIndexing(
  connection: Connection,
  index: WorkspaceIndex,
  backgroundIndexEnabled: boolean,
  backgroundIndexBatchSize: number,
  ctx: InitializedContext,
): void {
  const mode = ctx.resourceConfig.indexing.mode;

  if (!backgroundIndexEnabled) {
    logInfo(connection, "[init] step 7f: background indexing disabled by settings");
    return;
  }

  // openFiles mode: no workspace scan. Files are indexed on demand.
  if (mode === "openFiles") {
    logInfo(connection, "[init] step 7f: openFiles mode — skipping workspace scan");
    return;
  }

  ctx.backgroundIndexCts = new CancellationTokenSource();

  const refresh = createIndexWarmRefresh({
    connection,
    documents: ctx.documents,
    index,
    clientSupportsSemanticTokensRefresh: ctx.clientSupportsSemanticTokensRefresh,
    diagnosticManager: ctx.diagnosticManager,
  });

  logInfo(connection, `[init] step 7f: starting ${mode} workspace indexing (batch size ${backgroundIndexBatchSize})`);
  indexWorkspaceFiles({
    connection,
    index,
    workspaceRoot: index.workspaceRoot,
    batchSize: backgroundIndexBatchSize,
    indexingMode: mode,
    ignoreGlobs: ctx.resourceConfig.indexing.ignoreGlobs,
    maxFileSizeBytes: ctx.resourceConfig.indexing.maxFileSizeBytes,
    fullScanFileLimit: ctx.resourceConfig.indexing.fullScanFileLimit,
    cancellationToken: ctx.backgroundIndexCts.token,
    onFileIndexed: refresh.onFileIndexed,
  }).then(() => {
    logInfo(connection, "[init] step 7f: background indexing complete");
  }).catch((err) => {
    logError(connection, ErrorCategory.Index, "[init] step 7f FAILED: background index", err);
  });
}

function startMemoryMonitorStep(ctx: InitializedContext, connection: Connection): void {
  // 10s not 60s: heap can blow the --max-old-space-size cap within one 60s window.
  const MEMORY_CHECK_INTERVAL_MS = 10_000;

  // Budget-aware governor: V8 heap in use vs memory.budgetMb, with
  // demotion/recovery hysteresis (ADR 0040: not RSS, which demotion cannot
  // lower).
  const governor = createHeapPressureGovernor({
    index: ctx.index,
    documents: ctx.documents,
    resourceState: ctx.resourceState,
    memoryBudget: ctx.resourceConfig.memory,
    connection,
  });

  ctx.memoryTimer = setInterval(() => {
    // Hibernation idle check — fires on the same timer as memory monitoring.
    // The manager's checkIdleTimeout is a no-op when hibernation is disabled
    // or documents are open.
    void ctx.hibernationManager?.checkIdleTimeout().catch((err: unknown) => {
      logWarn(connection, `[hibernation] idle check error: ${err}`);
    });

    governor.check();
  }, MEMORY_CHECK_INTERVAL_MS);
  if (ctx.memoryTimer.unref) ctx.memoryTimer.unref();
}

function handleCacheLoad(
  connection: Connection,
  index: WorkspaceIndex,
  cached: CachedFileEntry[] | null,
  ctx: InitializedContext,
): void {
  // T036: Enter degraded mode if heap exceeds memory budget after cache restore.
  if (isOverMemoryBudget(ctx.resourceConfig, connection)) {
    ctx.resourceState.transition("degraded", "memory budget exceeded after cache restore");
    logWarn(connection, "[init] step 7e: degraded mode — skipping background indexing");
    return;
  }

  if (!cached) {
    logInfo(connection, "[init] step 7e: no cache found — fresh start");
    startBackgroundIndexing(connection, index, ctx.backgroundIndexEnabled, ctx.backgroundIndexBatchSize, ctx);
    return;
  }

  const restored = restoreCachedEntries(index, cached);
  const depLinks = cached.reduce((n, e) => n + e.dependencies.length, 0);
  logInfo(connection, `[init] step 7e: restored ${restored} files from cache (${depLinks} dependency links)`);

  refreshStaleCacheEntries(connection, index, cached).then((reindexed) => {
    if (reindexed > 0) {
      logInfo(connection, `[init] step 7e: refreshed ${reindexed} stale cache entries`);
    }
    startBackgroundIndexing(connection, index, ctx.backgroundIndexEnabled, ctx.backgroundIndexBatchSize, ctx);
  }).catch((err) => {
    logError(connection, ErrorCategory.System, "[init] step 7e: cache refresh failed", err);
  });
}

export async function handleInitialized(ctx: InitializedContext): Promise<void> {
  const {
    connection,
    documents,
    index,
    worker,
    clientSupportsWatchedFiles,
    backgroundIndexEnabled,
    backgroundIndexBatchSize,
  } = ctx;

  logInfo(connection, "[init] step 7: onInitialized — starting post-init");

  await initParserStep(connection);
  await indexOpenDocumentsStep(connection, documents, index);
  if (isPikeAllowed()) {
    probePikeBinaryStep(connection, worker);
  } else {
    // Not in `initialize`: vscode-languageclient drops notifications until then.
    logInfo(connection, "[init] step 7c: compiler-backed features are off, Pike is not started because trust is \"syntaxOnly\"");
  }
  registerFileWatchersStep(connection, index, clientSupportsWatchedFiles);

  const wasmPath = resolve(import.meta.dirname ?? dirname(fileURLToPath(import.meta.url)), 'tree-sitter-pike.wasm');
  const currentWasmHash = computeWasmHash(wasmPath);

  // Lazy restore: prefer the lightweight manifest (stub entries, no symbol
  // tables resident) so startup stays fast and low-RAM. Fall back to the eager
  // per-file restore only for old caches written before the manifest existed.
  const manifest = await loadManifest(index.workspaceRoot, currentWasmHash).catch(() => null);

  if (isPikeAllowed()) warmUpPikeWorker(connection, worker, backgroundIndexEnabled);

  if (manifest) {
    const stubs = restoreStubs(index, manifest);
    index.symbolIndex = new SymbolIndex(manifest);
    logInfo(connection, `[init] step 7e: restored ${stubs} stubs, ${index.symbolIndex.size} resident symbols (lazy)`);
    startBackgroundIndexing(connection, index, backgroundIndexEnabled, backgroundIndexBatchSize, ctx);
  } else {
    loadCache(index.workspaceRoot, currentWasmHash)
      .catch((err) => { logError(connection, ErrorCategory.System, "[init] step 7e FAILED: cache load", err); return null; })
      .then((cached) => handleCacheLoad(connection, index, cached, ctx))
      .catch((err) => { logError(connection, ErrorCategory.System, "[init] step 7e: cache restore failed", err); });
  }

  logInfo(connection, "[init] step 7: onInitialized complete — server fully operational");
  startMemoryMonitorStep(ctx, connection);
}

// ---------------------------------------------------------------------------
// Configuration change handler (registered via connection.onDidChangeConfiguration)
// ---------------------------------------------------------------------------

export interface ConfigContext {
  worker: PikeWorker;
  diagnosticManager: DiagnosticManager;
  formattingConfig: { insertFinalNewline: boolean; operatorSpacing: boolean };
}

export function handleConfigurationChange(
  ctx: ConfigContext,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  settings: any,
): void {
  const config = settings.settings?.pike?.languageServer;
  if (!config) return;

  applyDiagnosticConfig(config, ctx.diagnosticManager);
  applyWorkerConfig(config, ctx.worker);
  applyFormattingConfig(config, ctx.formattingConfig);
}

interface DiagnosticConfig {
  diagnosticMode?: string;
  diagnosticDebounceMs?: number;
  maxNumberOfProblems?: number;
  pikeBinaryPath?: string;
  workerRequestTimeoutMs?: number;
  workerIdleTimeoutMs?: number;
  workerMaxRequestsBeforeRestart?: number;
  workerMaxActiveMinutes?: number;
  workerNiceValue?: number;
  formatInsertFinalNewline?: boolean;
  formatOperatorSpacing?: boolean;
}

function applyDiagnosticConfig(
  config: DiagnosticConfig,
  diagnosticManager: DiagnosticManager,
): void {
  if (config.diagnosticMode) {
    const mode = config.diagnosticMode;
    if (mode === "realtime" || mode === "saveOnly" || mode === "off") {
      diagnosticManager.setDiagnosticMode(mode);
    }
  }
  if (config.diagnosticDebounceMs && config.diagnosticDebounceMs > 0) {
    diagnosticManager.setDebounceMs(config.diagnosticDebounceMs);
  }
  if (config.maxNumberOfProblems && config.maxNumberOfProblems > 0) {
    diagnosticManager.setMaxNumberOfProblems(config.maxNumberOfProblems);
  }
}

function applyWorkerConfig(config: DiagnosticConfig, worker: PikeWorker): void {
  const u: Partial<{
    pikeBinaryPath: string; requestTimeoutMs: number; idleTimeoutMs: number;
    maxRequestsBeforeRestart: number; maxActiveMinutes: number; niceValue: number;
  }> = {};
  if (config.pikeBinaryPath) u.pikeBinaryPath = config.pikeBinaryPath;
  if (config.workerRequestTimeoutMs != null && config.workerRequestTimeoutMs > 0) u.requestTimeoutMs = config.workerRequestTimeoutMs;
  if (config.workerIdleTimeoutMs != null && config.workerIdleTimeoutMs >= 0) u.idleTimeoutMs = config.workerIdleTimeoutMs;
  if (config.workerMaxRequestsBeforeRestart != null && config.workerMaxRequestsBeforeRestart >= 0) u.maxRequestsBeforeRestart = config.workerMaxRequestsBeforeRestart;
  if (config.workerMaxActiveMinutes != null && config.workerMaxActiveMinutes >= 0) u.maxActiveMinutes = config.workerMaxActiveMinutes;
  if (config.workerNiceValue != null && config.workerNiceValue >= 0) u.niceValue = config.workerNiceValue;
  if (Object.keys(u).length > 0) worker.updateConfig(u);
}

function applyFormattingConfig(
  config: DiagnosticConfig,
  formattingConfig: { insertFinalNewline: boolean; operatorSpacing: boolean },
): void {
  if (config.formatInsertFinalNewline != null) {
    formattingConfig.insertFinalNewline = config.formatInsertFinalNewline;
  }
  if (config.formatOperatorSpacing != null) {
    formattingConfig.operatorSpacing = config.formatOperatorSpacing;
  }
}

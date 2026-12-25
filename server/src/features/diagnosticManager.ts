/**
 * DiagnosticManager — real-time diagnostics with debouncing.
 *
 * Design: decision 0013 (debouncing/supersession), decision 0018 (FIFO
 * queue moved to PikeWorker).
 *
 * Per-file debounce timers, version-gated supersession, cross-file
 * propagation, and diagnostic mode selection.
 *
 * The PikeWorker now owns the FIFO queue — DiagnosticManager no longer
 * maintains its own.  All calls to worker.diagnose(), worker.autodoc(),
 * etc. are automatically serialized by PikeWorker.enqueue().
 */

import {
  Connection,
  Diagnostic,
  TextDocuments,
} from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import type { RoxenOrigin } from "./roxenActivation";
import { CompilerChecks } from "./compilerChecks";

import { PikeWorker } from "./pikeWorker.js";
import { isPikeUnavailable } from "./pikeWorkerTypes";
import type { PikeDiagnostic } from "./pikeWorkerTypes.js";
import { getParseDiagnostics } from "./diagnostics";
import { safeLintDiagnostics, safeParse } from "./sourceFindings";
import { deprecatedUsesElsewhere } from "./deprecatedElsewhere";
import { DiagnosticRules } from "./diagnosticRules";
import { suppress } from "./diagnosticSuppressions";
import { parse } from "../parser";
import { readClientFeatures } from "../clientFeatures";
import type { WorkspaceIndex } from "./workspaceIndex";
import { logError, logInfo, ErrorCategory } from "../util/errorLog.js";
import { uriToPath } from "../util/uri";
import { isConnectionClosed } from "../util/connectionClosed";
import {
  computeContentHash, mergeDiagnostics, publishable,
  buildStaleDiagnostic, buildTimeoutDiagnostic, type PublishOptions,
} from "./diagnosticUtils";
import { type FileDiagnosticState } from "./diagnosticTypes";
import { propagateToDependents, collectDependencyOverlays } from "./diagnosticPropagation";

// Re-export utilities for backward compatibility
export { mergeDiagnostics, computeContentHash } from "./diagnosticUtils";
export { lineToColumn } from "./diagnosticRanges";

export type { DiagnosticMode, DiagnosticManagerOptions, PikeCacheEntry } from "./diagnosticManagerTypes";
import type { DiagnosticMode, DiagnosticManagerOptions, PikeCacheEntry } from "./diagnosticManagerTypes";

// --------------------------------------------------------------------------
// DiagnosticManager
// --------------------------------------------------------------------------

export class DiagnosticManager {
  private readonly worker: PikeWorker;
  private readonly documents: TextDocuments<TextDocument>;
  private readonly connection: Connection;
  private index: WorkspaceIndex;
  private readonly pikeCache: { get(key: string): PikeCacheEntry | undefined; delete(key: string): boolean };
  private readonly cacheSet: (uri: string, entry: PikeCacheEntry) => void;
  private debounceMs: number;
  private readonly staleMs: number;
  private mode: DiagnosticMode;
  private readonly publishing: PublishOptions;
  private debugTelemetry: boolean;
  private readonly compilerChecks: CompilerChecks;
  private readonly getSymbolTable: DiagnosticManagerOptions["getSymbolTable"];
  private disposed = false;

  private readonly fileStates = new Map<string, FileDiagnosticState>();

  constructor(options: DiagnosticManagerOptions) {
    this.worker = options.worker;
    this.documents = options.documents;
    this.connection = options.connection;
    this.index = options.index;
    this.pikeCache = options.pikeCache;
    this.cacheSet = options.cacheSet;
    this.debounceMs = options.debounceMs ?? 500;
    this.staleMs = options.staleMs ?? 2000;
    this.mode = options.mode ?? "realtime";
    this.publishing = { maxProblems: options.maxNumberOfProblems ?? 100, client: readClientFeatures(), rules: new DiagnosticRules(options.connection) };
    this.debugTelemetry = options.debugTelemetry ?? false;
    this.getSymbolTable = options.getSymbolTable;
    this.compilerChecks = new CompilerChecks(options.connection, options.compilerChecks);
  }

  setDebugTelemetry(enabled: boolean): void {
    this.debugTelemetry = enabled;
  }

  // -----------------------------------------------------------------------
  // Public API
  // -----------------------------------------------------------------------

  /** Get the current diagnostic mode. */
  get diagnosticMode(): DiagnosticMode {
    return this.mode;
  }

  /** Set the diagnostic mode. Takes effect immediately. */
  setDiagnosticMode(mode: DiagnosticMode): void {
    this.mode = mode;
    if (mode !== "realtime") {
      for (const [uri, state] of this.fileStates) {
        this.clearTimers(state);
        this.fileStates.delete(uri);
      }
    }
  }

  /** Update the workspace index reference (called after onInitialize). */
  setIndex(idx: WorkspaceIndex): void {
    this.index = idx;
  }

  /** Update the debounce interval. Takes effect on next timer reset. */
  setDebounceMs(ms: number): void {
    this.debounceMs = ms;
  }

  /** Update how diagnostics reach the client. */
  setPublishing(options: Partial<PublishOptions>): void {
    Object.assign(this.publishing, options);
  }

  /** Set the severities of codes. Open files show them at once. */
  configureRules(severities: unknown): void {
    if (!this.publishing.rules.configure(severities)) return;
    for (const { uri } of this.documents.all()) void this.republish(uri);
  }

  /**
   * Called on didChange. In realtime mode, resets debounce timer.
   * Parse diagnostics are published immediately (they're cheap — tree-sitter ERROR scan).
   * Lint diagnostics (unused vars, unreachable code) are deferred to the debounced path
   * because buildSymbolTable is expensive.
   */
  onDidChange(uri: string): void {
    if (this.disposed) return;
    const doc = this.documents.get(uri);
    if (!doc) return;

    // Always publish parse diagnostics immediately (tree-sitter, no worker).
    // Only scan for ERROR nodes — buildSymbolTable is deferred to the debounced path.
    // Merge with last known pike diagnostics so that existing pike diagnostics
    // are not cleared while a debounced run is pending or skipped.
    try {
      const source = doc.getText();
      const tree = parse(source, uri);
      if (!this.disposed) {
        const lines = source.split('\n');
        const parseDiags = getParseDiagnostics(tree);
        const cached = this.pikeCache.get(uri);
        const pikeDiags = cached ? cached.diagnostics : [];
        const merged = mergeDiagnostics(parseDiags, pikeDiags, tree, [], lines, uriToPath(uri), uri);
        this.connection.sendDiagnostics({
          uri,
          diagnostics: publishable(uri, suppress(merged, uri, source, "nobody"), this.publishing),
        });
      }
    } catch (err) {
      // The session is over; every publish path already stops on `disposed`,
      // so recording it keeps an in-flight edit from retrying a dead socket.
      if (isConnectionClosed(err)) {
        this.disposed = true;
        return;
      }
      // Parse failure — log but don't crash the manager
      logError(this.connection, ErrorCategory.Parse, `diagnosticManager.publishParseDiags(${uri})`, err);
    }

    if (this.mode !== "realtime") return;

    // Reset debounce timer
    const state = this.getOrCreateState(uri);
    this.clearDebounceTimer(state);

    state.version = doc.version;
    state.contentHash = computeContentHash(doc.getText());
    state.propagationChain = null; // a real edit starts a new wave

    state.timer = setTimeout(() => {
      state.timer = null;
      this.dispatchDiagnose(uri);
    }, this.debounceMs);

    // Don't prevent process exit
    if (state.timer.unref) state.timer.unref();
  }

  /**
   * Called on didSave. Fires immediate diagnose regardless of mode.
   * In "off" mode, only parse diagnostics are published.
   */
  async onDidSave(uri: string): Promise<void> {
    if (this.mode === "off" || this.disposed) return;

    // Cancel any pending debounce timer — we're doing it now
    const state = this.fileStates.get(uri);
    if (state) {
      this.clearDebounceTimer(state);
    }

    await this.runDiagnose(uri);
  }

  /** Publish again after a file this one depends on was read. */
  async republish(uri: string): Promise<void> {
    if (this.mode === "off" || this.disposed) return;
    const state = this.fileStates.get(uri);
    // A diagnose that has not got Pike's answer yet publishes later than now.
    if (state?.timer || (state?.inFlight && !this.pikeCache.get(uri))) return;
    await this.runDiagnose(uri);
  }

  /**
   * Called on didClose. Cancels timer, clears diagnostics.
   */
  onDidClose(uri: string): void {
    if (this.disposed) return;
    const state = this.fileStates.get(uri);
    if (state) {
      this.clearTimers(state);
      this.fileStates.delete(uri);
    }

    if (!this.disposed) {
      this.compilerChecks.report(uri, false);
      this.connection.sendDiagnostics({ uri, diagnostics: [] });
    }
  }

  /** Dispose all timers. */
  dispose(): void {
    this.disposed = true;
    for (const [, state] of this.fileStates) {
      this.clearTimers(state);
    }
    this.fileStates.clear();
  }

  // -----------------------------------------------------------------------
  // Internal: diagnose dispatch
  // -----------------------------------------------------------------------

  /**
   * Dispatch a diagnose for the given URI.
   * Checks supersession (version gate) before running.
   */
  private dispatchDiagnose(uri: string): void {
    if (this.disposed) return;
    const doc = this.documents.get(uri);
    if (!doc) return;

    const state = this.fileStates.get(uri);
    if (!state) return;

    // Supersession check: if the document version has changed since we set
    // the timer, skip — a newer timer will handle it.
    if (doc.version !== state.version) return;

    // The answer on its way is about an older text or an older dependency.
    if (state.inFlight) { state.isDueAgain = true; return; }

    // Fire-and-forget: PikeWorker's FIFO queue handles serialization
    this.runDiagnose(uri);
  }

  private publishParseAndLintDiagnostics(
    uri: string, source: string, doc: { version: number }, elsewhere: Diagnostic[], pikeDiagnostics?: PikeDiagnostic[],
  ): void {
    const { tree: parseTree, diagnostics: parseDiags, lines } = safeParse(this.connection, source, uri);
    const lintDiags = [...safeLintDiagnostics(this.connection, this.index, parseTree, uri, doc.version, source), ...elsewhere];
    const lspDiagnostics = mergeDiagnostics(parseDiags, pikeDiagnostics ?? [], parseTree ?? undefined, lintDiags, lines, uriToPath(uri), uri);
    this.publishDiagnostics(uri, suppress(lspDiagnostics, uri, source, pikeDiagnostics ? "compiler" : "lint"), doc.version);
  }

  private async findDeprecatedElsewhere(uri: string): Promise<Diagnostic[]> {
    try {
      const table = await this.getSymbolTable?.(uri);
      if (!table) return [];
      const { uses, skipped } = await deprecatedUsesElsewhere(this.index, this.documents, uri, table);
      const state = this.fileStates.get(uri);
      if (skipped > 0 && state && !state.saidLookupLimit) {
        state.saidLookupLimit = true;
        logInfo(this.connection, `deprecated names of other files: ${skipped} uses in ${uri} are over the limit of one file and are not marked`);
      }
      return uses;
    } catch (err) {
      logError(this.connection, ErrorCategory.Diagnostics, `findDeprecatedElsewhere(${uri})`, err);
      return [];
    }
  }

  /** When the compiler last answered for a document, for caches built on it. */
  diagnosedAt(uri: string): number {
    return this.pikeCache.get(uri)?.timestamp ?? 0;
  }

  /** Compile a text as the document at `uri`, with its paths and unsaved dependencies. */
  compile(uri: string, source: string) {
    return this.worker.diagnose(source, uriToPath(uri), {
      modulePaths: this.index.pikePaths.modulePaths,
      includePaths: this.index.pikePaths.includePaths,
      programPaths: this.index.pikePaths.programPaths,
      dependencies: collectDependencyOverlays(uri, this.index, this.documents, {
        connection: this.connection,
      }),
    });
  }

  /** Run diagnose for a URI. Handles caching, timeout, staleness. */
  private async runDiagnose(uri: string): Promise<void> {
    if (this.disposed) return;
    const live = this.documents.get(uri);
    if (!live) return;
    const source = live.getText();
    // An edit changes the document in place: after an await, its version is no longer that of `source`.
    const doc = { version: live.version };
    const contentHash = computeContentHash(source);

    const cached = this.pikeCache.get(uri);
    if (cached && cached.contentHash === contentHash) {
      this.publishParseAndLintDiagnostics(uri, source, doc, await this.findDeprecatedElsewhere(uri), cached.diagnostics);
      this.compilerChecks.report(uri, false);
      return;
    }

    // Parse and lint diagnostics run for Roxen code too.
    const origin = await this.compilerChecks.origin(uri, source);
    if (!this.documents.get(uri)) return; // Closed meanwhile.
    this.compilerChecks.report(uri, origin === "own");
    if (origin === "own") {
      this.publishParseAndLintDiagnostics(uri, source, doc, await this.findDeprecatedElsewhere(uri));
      return;
    }

    const state = this.getOrCreateState(uri);
    state.inFlight = true;
    state.isDueAgain = false;
    state.lastDiagnostics = [];

    state.staleTimer = setTimeout(() => {
      this.publishDiagnostics(uri, [...state.lastDiagnostics, buildStaleDiagnostic()], doc.version);
    }, this.staleMs);
    if (state.staleTimer.unref) state.staleTimer.unref();

    try {
      await this.diagnoseWithPike(uri, source, doc, contentHash, state, origin);
    } catch (err) {
      this.clearStaleTimer(state);
      if (!this.disposed) {
        if (!isPikeUnavailable(err)) {
          logError(this.connection, ErrorCategory.Diagnostics, `diagnosticManager.dispatchDiagnose(${uri})`, err);
        }
      }
      this.publishParseAndLintDiagnostics(uri, source, doc, await this.findDeprecatedElsewhere(uri));
    } finally {
      state.inFlight = false;
      // What came due meanwhile keeps the chain it was scheduled with.
      if (state.isDueAgain) this.dispatchDiagnose(uri);
      else state.propagationChain = null;
    }
  }

  /** Ask the worker, then publish — the body of a non-Roxen diagnose. */
  private async diagnoseWithPike(
    uri: string,
    source: string,
    doc: { version: number },
    contentHash: string,
    state: FileDiagnosticState,
    origin: RoxenOrigin,
  ): Promise<void> {
    const result = await this.compile(uri, source);
    this.clearStaleTimer(state);

    if (result.timedOut) {
      const { diagnostics: parseDiags } = safeParse(this.connection, source, uri);
      this.publishDiagnostics(uri, suppress([...parseDiags, buildTimeoutDiagnostic()], uri, source, "nobody"), doc.version);
      return;
    }

    const diagnostics = this.compilerChecks.relevant(result.diagnostics, source, origin);
    const elsewhere = await this.findDeprecatedElsewhere(uri);
    // Together: what publishes from the cache in between would leave the lint out.
    this.cacheSet(uri, { contentHash, diagnostics, timestamp: Date.now() });
    this.publishParseAndLintDiagnostics(uri, source, doc, elsewhere, diagnostics);
    this.propagateToDependents(uri);
  }

  // -----------------------------------------------------------------------
  // Internal: cross-file propagation
  // -----------------------------------------------------------------------

  /**
   * After diagnosing file A, schedule re-diagnosis for files that depend on A.
   * Uses a short debounce so dependent files batch together.
   */
  private propagateToDependents(editedUri: string): void {
    propagateToDependents(editedUri, {
      index: this.index,
      documents: this.documents,
      debounceMs: this.debounceMs,
      getOrCreateState: this.getOrCreateState.bind(this),
      clearDebounceTimer: this.clearDebounceTimer.bind(this),
      dispatchDiagnose: this.dispatchDiagnose.bind(this),
      invalidatePikeCache: (uri) => { this.pikeCache.delete(uri); },
    }, this.fileStates);
  }

  // -----------------------------------------------------------------------
  // Internal: helpers
  // -----------------------------------------------------------------------

  private getOrCreateState(uri: string): FileDiagnosticState {
    let state = this.fileStates.get(uri);
    if (!state) {
      state = {
        timer: null,
        version: 0,
        contentHash: "",
        inFlight: false,
        isDueAgain: false,
        staleTimer: null,
        lastDiagnostics: [],
        propagationChain: null,
        saidLookupLimit: false,
      };
      this.fileStates.set(uri, state);
    }
    return state;
  }

  private clearDebounceTimer(state: FileDiagnosticState): void {
    if (state.timer) {
      clearTimeout(state.timer);
      state.timer = null;
    }
  }

  private clearStaleTimer(state: FileDiagnosticState): void {
    if (state.staleTimer) {
      clearTimeout(state.staleTimer);
      state.staleTimer = null;
    }
  }

  private clearTimers(state: FileDiagnosticState): void {
    this.clearDebounceTimer(state);
    this.clearStaleTimer(state);
  }

  /** Publish diagnostics and cache them for staleness overlay. */
  private publishDiagnostics(
    uri: string,
    diagnostics: Diagnostic[],
    expectedVersion?: number,
  ): void {
    if (this.disposed) return;

    if (expectedVersion !== undefined) {
      const liveDoc = this.documents.get(uri);
      if (!liveDoc) {
        if (this.debugTelemetry) {
          logInfo(this.connection, `[telemetry] diagnostics drop-no-live-doc uri=${uri} expectedVersion=${expectedVersion}`);
        }
        return;
      }
      if (liveDoc.version !== expectedVersion) {
        if (this.debugTelemetry) {
          logInfo(this.connection, `[telemetry] diagnostics drop-version-mismatch uri=${uri} expectedVersion=${expectedVersion} liveVersion=${liveDoc.version}`);
        }
        return;
      }
    }

    const truncated = publishable(uri, diagnostics, this.publishing);
    const state = this.fileStates.get(uri);
    if (state) {
      state.lastDiagnostics = truncated;
    }
    try {
      this.connection.sendDiagnostics({ uri, diagnostics: truncated });
      if (this.debugTelemetry) {
        logInfo(this.connection, `[telemetry] diagnostics published uri=${uri} count=${truncated.length}${expectedVersion !== undefined ? ` version=${expectedVersion}` : ""}`);
      }
    } catch {
      // Connection may be closed during teardown — not an error
    }
  }
}

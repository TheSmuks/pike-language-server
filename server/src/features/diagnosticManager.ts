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
  type CodeAction,
  Connection,
  Diagnostic,
  TextDocuments,
} from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import type { RoxenOrigin } from "./roxenActivation";
import { CompilerChecks } from "./compilerChecks";

import { PikeWorker } from "./pikeWorker.js";
import { isPikeUnavailable } from "./pikeWorkerTypes";
import { safeLintDiagnostics, safeParse } from "./sourceFindings";
import { deprecatedUsesElsewhere } from "./deprecatedElsewhere";
import { DiagnosticRules } from "./diagnosticRules";
import { suppress } from "./diagnosticSuppressions";
import { readClientFeatures } from "../clientFeatures";
import type { WorkspaceIndex } from "./workspaceIndex";
import { logError, logInfo, ErrorCategory } from "../util/errorLog.js";
import { uriToPath } from "../util/uri";
import { isConnectionClosed } from "../util/connectionClosed";
import {
  computeContentHash, publishable,
  buildStaleDiagnostic, buildTimeoutDiagnostic, buildUncompiledDiagnostic, type PublishOptions,
} from "./diagnosticUtils";
import { isSilent, newFileState, outcomeOf, type CompilerOutcome, type DiagnosticRun, type FileDiagnosticState } from "./diagnosticTypes";
import { insertPragmaAction, mergeWithPreview, type CompilerAnswer, type StrictTypesPreview } from "./strictTypesPreview";
import { propagateToDependents, collectDependencyOverlays } from "./diagnosticPropagation";

// Re-export utilities for backward compatibility
export { mergeDiagnostics, computeContentHash } from "./diagnosticUtils";
export { lineToColumn } from "./diagnosticRanges";

export type { DiagnosticMode, DiagnosticManagerOptions, PikeCacheEntry } from "./diagnosticManagerTypes";
import type { DiagnosticMode, DiagnosticManagerOptions, PikeCacheEntry } from "./diagnosticManagerTypes";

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
  private strictTypesPreview: StrictTypesPreview = "off";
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

  get diagnosticMode(): DiagnosticMode {
    return this.mode;
  }

  /** Set the diagnostic mode. Takes effect immediately: what runs still shows its result, nothing new begins. */
  setDiagnosticMode(mode: DiagnosticMode): void {
    this.mode = mode;
    if (mode === "realtime") return;
    for (const state of this.fileStates.values()) this.clearDebounceTimer(state);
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

  /** Show what `#pragma strict_types` would add. Open files follow at once; one is compiled again only when nobody asked before. */
  setStrictTypesPreview(level: StrictTypesPreview): void {
    if (level === this.strictTypesPreview) return;
    this.strictTypesPreview = level;
    if (this.mode === "off") return;
    // Also behind a compile that runs, which was not asked for the preview.
    for (const { uri } of this.documents.all()) if (!this.fileStates.get(uri)?.timer) void this.runDiagnose(uri, "publish");
  }

  /**
   * Called on didChange. In realtime mode, resets debounce timer. Parse diagnostics are
   * published immediately (cheap: tree-sitter ERROR scan). Lint waits for the debounce,
   * because buildSymbolTable is expensive.
   */
  onDidChange(uri: string): void {
    if (this.disposed) return;
    const doc = this.documents.get(uri);
    if (!doc) return;

    // Always publish parse diagnostics immediately (tree-sitter, no worker). Only scan for ERROR nodes.
    // Merged with Pike's last ones, which are not cleared while a run is pending or skipped.
    try {
      const source = doc.getText();
      const { tree, diagnostics: parseDiags, lines } = safeParse(this.connection, source, uri);
      if (!this.disposed) {
        const merged = mergeWithPreview(this.strictTypesPreview, this.pikeCache.get(uri), parseDiags, tree ?? undefined, [], lines, uriToPath(uri), uri);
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
      // Log but don't crash the manager
      logError(this.connection, ErrorCategory.Parse, `diagnosticManager.publishParseDiags(${uri})`, err);
    }

    if (this.mode !== "realtime") return;

    // Reset debounce timer
    const state = this.getOrCreateState(uri);
    this.clearDebounceTimer(state);

    state.contentHash = computeContentHash(doc.getText());
    state.propagationChain = null; // a real edit starts a new wave

    this.diagnoseLater({ uri, version: doc.version, state }, this.debounceMs);
  }

  /** Called on didSave. Fires immediate diagnose regardless of mode. In "off" mode, only parse diagnostics are published. */
  async onDidSave(uri: string): Promise<void> {
    if (this.mode === "off" || this.disposed) return;

    // Cancel any pending debounce timer — we're doing it now
    const state = this.fileStates.get(uri);
    if (state) {
      this.clearDebounceTimer(state);
    }

    await this.runDiagnose(uri, "compile");
  }

  /** Publish again after a file this one depends on was read. */
  async republish(uri: string): Promise<void> {
    if (this.mode === "off" || this.disposed) return;
    const state = this.fileStates.get(uri);
    // A diagnose that has not got Pike's answer yet publishes later than now.
    if (state?.timer || (state?.running && !this.pikeCache.get(uri))) return;
    await this.runDiagnose(uri, "publish");
  }

  /** Resolves when all that is due for the document is done, now instead of after the debounce. */
  async settled(uri: string): Promise<void> {
    const state = this.fileStates.get(uri);
    await (state?.timer ? this.onDidSave(uri) : state?.running);
    // Uses of deprecated names can be marked only now, when the files it depends on are read.
    if (this.mode === "realtime" || this.pikeCache.get(uri)) await this.republish(uri);
  }

  /** Called on didClose. Cancels timer, clears diagnostics. */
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

    // Fire-and-forget: the diagnose reports its own errors.
    void this.runDiagnose(uri, "compile");
  }

  /** `uncompiled` says why there is no answer, and is shown: without it the file looks clean. */
  private async publishParseAndLintDiagnostics(run: DiagnosticRun, answer?: CompilerAnswer, uncompiled?: string): Promise<void> {
    const elsewhere = await this.findDeprecatedElsewhere(run.uri);
    this.publishFindings(run, uncompiled === undefined ? elsewhere : [...elsewhere, buildUncompiledDiagnostic(uncompiled)], answer);
  }

  private publishFindings(run: DiagnosticRun, elsewhere: Diagnostic[], answer?: CompilerAnswer): void {
    const { uri, source, version } = run;
    const { tree: parseTree, diagnostics: parseDiags, lines } = safeParse(this.connection, source, uri);
    const lintDiags = [...safeLintDiagnostics(this.connection, this.index, parseTree, uri, version, source), ...elsewhere];
    const lspDiagnostics = mergeWithPreview(this.strictTypesPreview, answer, parseDiags, parseTree ?? undefined, lintDiags, lines, uriToPath(uri), uri);
    this.publishDiagnostics(run, suppress(lspDiagnostics, uri, source, answer ? "compiler" : "lint"));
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

  /** What became of the last compile of an open document. */
  compilerOutcome(uri: string): CompilerOutcome | null {
    return this.fileStates.get(uri)?.outcome ?? null;
  }

  /** The action that inserts `#pragma strict_types`, if the preview shows that it adds nothing. */
  insertPragmaAction(document: TextDocument): CodeAction | null {
    return this.strictTypesPreview === "off" ? null : insertPragmaAction(document, this.pikeCache.get(document.uri));
  }

  /** Compile a text as the document at `uri`, with its paths and unsaved dependencies. */
  compile(uri: string, source: string, strictTypes = false) {
    return this.worker.diagnose(source, uriToPath(uri), {
      modulePaths: this.index.pikePaths.modulePaths,
      includePaths: this.index.pikePaths.includePaths,
      programPaths: this.index.pikePaths.programPaths,
      dependencies: collectDependencyOverlays(uri, this.index, this.documents, {
        connection: this.connection,
      }),
      strictTypes,
    });
  }

  /**
   * Diagnose a document, one run at a time. What comes due during a run is done
   * right after it, once: "compile" when the answer on its way can be about an
   * older text or an older dependency, "publish" when that answer will do.
   * The promise is done when nothing is due any more.
   */
  private runDiagnose(uri: string, due: "compile" | "publish"): Promise<void> {
    if (this.disposed || !this.documents.get(uri)) return Promise.resolve();
    const state = this.getOrCreateState(uri);
    if (!state.running) {
      state.running = this.runWhileDue(uri, state).finally(() => { state.running = null; });
    } else if (state.due !== "compile") {
      state.due = due;
    }
    return state.running;
  }

  private async runWhileDue(uri: string, state: FileDiagnosticState): Promise<void> {
    let due = "publish" as FileDiagnosticState["due"];
    while (due !== null) {
      state.due = null;
      await this.diagnoseText(uri, state, due === "compile");
      // A timer that was set meanwhile runs later, and does what is due.
      due = state.timer || this.fileStates.get(uri) !== state ? null : state.due;
    }
    // What is scheduled keeps the chain it was scheduled with.
    if (!state.timer) state.propagationChain = null;
  }

  /** Diagnose the text as it is now. Handles caching, timeout, staleness. */
  private async diagnoseText(uri: string, state: FileDiagnosticState, compilesAnyway: boolean): Promise<void> {
    const live = this.documents.get(uri);
    if (!live || this.disposed) return;
    const source = live.getText();
    // An edit changes the document in place: after an await, its version is no longer that of `source`.
    const run: DiagnosticRun = { uri, source, version: live.version, contentHash: computeContentHash(source), state };

    const cached = this.pikeCache.get(uri);
    const isAnswered = cached?.contentHash === run.contentHash && (this.strictTypesPreview === "off" || cached.strictTypes !== undefined);
    if (!compilesAnyway && isAnswered) {
      await this.publishParseAndLintDiagnostics(run, cached);
      this.compilerChecks.report(uri, false);
      return;
    }

    // Parse and lint diagnostics run for Roxen code too.
    const origin = await this.compilerChecks.origin(uri, source);
    if (!this.documents.get(uri) || this.fileStates.get(uri) !== state) return; // Closed meanwhile.
    this.compilerChecks.report(uri, origin === "own");
    if (origin === "own") {
      state.outcome = { kind: "roxen" };
      return this.publishParseAndLintDiagnostics(run);
    }

    state.lastDiagnostics = [];
    state.staleTimer = setTimeout(() => {
      this.publishDiagnostics(run, [...state.lastDiagnostics, buildStaleDiagnostic()]);
    }, this.staleMs);
    if (state.staleTimer.unref) state.staleTimer.unref();

    try {
      await this.diagnoseWithPike(run, origin);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      state.outcome = { kind: "failed", reason };
      this.clearStaleTimer(state);
      // That there is no Pike is said once, not in each file.
      if (isPikeUnavailable(err)) return await this.publishParseAndLintDiagnostics(run);
      if (!this.disposed) logError(this.connection, ErrorCategory.Diagnostics, `diagnosticManager.diagnoseText(${uri})`, err);
      await this.publishParseAndLintDiagnostics(run, undefined, `The Pike compiler gave no answer, so its messages about the file are missing: ${reason}`);
    }
  }

  /** Ask the worker, then publish — the body of a non-Roxen diagnose. */
  private async diagnoseWithPike(run: DiagnosticRun, origin: RoxenOrigin): Promise<void> {
    const { uri, source, contentHash } = run;
    const result = await this.compile(uri, source, this.strictTypesPreview !== "off");
    this.clearStaleTimer(run.state);
    const diagnostics = this.compilerChecks.relevant(result.diagnostics, source, origin);
    run.state.outcome = outcomeOf(result, diagnostics);

    if (result.timedOut) {
      const { diagnostics: parseDiags } = safeParse(this.connection, source, uri);
      this.publishDiagnostics(run, suppress([...parseDiags, buildTimeoutDiagnostic()], uri, source, "nobody"));
      return;
    }

    if (run.state.outcome.kind === "failed" && isSilent(result)) {
      if (result.askAgainInMs !== undefined) this.diagnoseLater(run, result.askAgainInMs);
      return await this.publishParseAndLintDiagnostics(run, undefined, run.state.outcome.reason);
    }

    const { strictTypes } = result;
    if (strictTypes?.state === "skipped") logInfo(this.connection, `strict_types preview: ${uri} takes too long to compile twice, so nothing is shown for it`);
    const answer = { diagnostics, strictTypes };
    const elsewhere = await this.findDeprecatedElsewhere(uri);
    // Together: what publishes from the cache in between would leave the lint out.
    this.cacheSet(uri, { contentHash, ...answer, timestamp: Date.now() });
    this.publishFindings(run, elsewhere, answer);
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

  private getOrCreateState(uri: string): FileDiagnosticState {
    let state = this.fileStates.get(uri);
    if (!state) {
      state = newFileState();
      this.fileStates.set(uri, state);
    }
    return state;
  }

  private diagnoseLater({ uri, version, state }: Pick<DiagnosticRun, "uri" | "version" | "state">, waitMs: number): void {
    if (state.timer) return; // An edit has set it.
    state.version = version;
    state.timer = setTimeout(() => { state.timer = null; this.dispatchDiagnose(uri); }, waitMs);
    state.timer.unref?.();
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

  /** Publish what a run found, unless the document has changed or was closed since. */
  private publishDiagnostics({ uri, version, state }: DiagnosticRun, diagnostics: Diagnostic[]): void {
    if (this.disposed) return;

    // A document that is opened again can have the version of before.
    const live = this.fileStates.get(uri) === state ? this.documents.get(uri) : undefined;
    if (live?.version !== version) {
      if (this.debugTelemetry) {
        logInfo(this.connection, `[telemetry] diagnostics ${live ? "drop-version-mismatch" : "drop-no-live-doc"} uri=${uri} expectedVersion=${version} liveVersion=${live?.version}`);
      }
      return;
    }

    const truncated = publishable(uri, diagnostics, this.publishing);
    state.lastDiagnostics = truncated;
    try {
      this.connection.sendDiagnostics({ uri, diagnostics: truncated });
      if (this.debugTelemetry) {
        logInfo(this.connection, `[telemetry] diagnostics published uri=${uri} count=${truncated.length} version=${version}`);
      }
    } catch {
      // Connection may be closed during teardown — not an error
    }
  }
}

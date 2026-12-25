/**
 * PikeWorker: manages a Pike subprocess for diagnostics and type queries.
 *
 * Architecture (decision 0018 — shared-server deployment):
 * - One Pike process per LSP server instance
 * - Communication over stdio using JSON protocol (newline-delimited)
 * - Strict FIFO queue: ALL calls serialized through a single queue.
 *   No concurrent writes to stdin — exactly one request in flight at a time.
 * - stdin backpressure: writes wait for drain when the pipe buffer fills.
 * - Idle eviction: kill after N minutes of no requests (default 5)
 * - Memory ceiling: restart after N requests or M minutes of active use
 * - CPU politeness: spawned with nice +5 on Linux
 * - Timeout: 5s per request (configurable), surfaced as diagnostic on timeout
 * - Lazy start (on first request)
 * - Content-hash caching (via caller, with LRU eviction)
 */

import type {
  CancellationToken,
} from "vscode-languageserver/node";
import {
  validateDiagnoseResult,
  validateAutodocResult,
  validateTypeAtResult,
  validateResolveResult,
  validatePingResult,
} from "../util/jsonValidation.js";
import { PikeWorkerProcess } from "./pikeWorkerProcess.js";
import { LRUCache } from "../util/lruCache.js";
import { computeContentHash } from "./diagnosticUtils.js";
import { withTypeProbe } from "./typeProbe.js";
import type { Position } from "vscode-languageserver-types";
import type {
  CompileEnvironment,
  PikeWorkerConfig,
  PikeResponse,
  PikeRequest,
  DiagnoseResult,
  AutodocResult,
  TypeAtResult,
  ResolveResult,
} from "./pikeWorkerTypes.js";
import {
  PikeUnavailableError,
  PikePriority,
  clampPriority,
} from "./pikeWorkerTypes.js";

// Re-export all types and constants so existing imports continue to work
export type {
  PikeWorkerConfig,
  PikeDiagnostic,
  DiagnoseResult,
  AutodocResult,
  TypeAtResult,
  TypeMember,
  CompileEnvironment,
  ResolveResult,
  PikeRequest,
  PikeResponse,
  QueueItem,
} from "./pikeWorkerTypes.js";
export {
  DEFAULT_CONFIG,
  PikeUnavailableError,
  PikePriority,
  clampPriority,
} from "./pikeWorkerTypes.js";

/** Symbols that did not resolve, kept at most. */
const FAILURES_MAX = 2_000;

/** The environment as worker.pike names it. */
function environmentParams(environment: CompileEnvironment | undefined): Record<string, unknown> {
  return {
    module_paths: environment?.modulePaths ?? [],
    include_paths: environment?.includePaths ?? [],
    program_paths: environment?.programPaths ?? [],
    dependencies: environment?.dependencies ?? [],
  };
}

// ---------------------------------------------------------------------------
// PikeWorker class
// ---------------------------------------------------------------------------

export class PikeWorker extends PikeWorkerProcess {

  // -----------------------------------------------------------------------
  // Interactive-query result caches
  //
  // typeAt compiles the source and resolve loads a module on every call, so
  // hovering the same variable twice would pay the full cost twice.
  //
  // `types` is keyed by a hash of all that the request says: the source with the
  // probe in it, which stands for the source, the position and the expression,
  // the paths, and the texts of the open files that the source uses. Files on
  // disk are not in it. So it is forgotten when those may have changed: at a
  // diagnose, which refreshes the worker's module caches, and when a file
  // changes on disk. What did not compile is remembered too; a timeout is not.
  //
  // `resolve` is keyed by symbol (workspace-global). What could NOT be resolved
  // is remembered apart, in `failures`, for as long as a type is.
  //
  // All are cleared on stop()/restart(), because the worker resets its
  // module-path state.
  // -----------------------------------------------------------------------

  private readonly types = new LRUCache<TypeAtResult>({
    maxEntries: 512,
    maxBytes: 8 * 1024 * 1024,
    estimateSize: (v) => JSON.stringify(v).length,
  });

  private readonly resolveCache = new LRUCache<ResolveResult>({
    maxEntries: 512,
    maxBytes: 8 * 1024 * 1024,
    estimateSize: (v) => JSON.stringify(v).length,
  });

  /** Symbols that did not resolve. */
  private readonly failures = new Set<string>();

  /** Counts the changes of files on disk: the worker keeps what it compiled of them until the next. */
  private filesVersion = 1;

  /** Ask again what module paths or other files decide: they have changed. */
  forgetAnswers(): void {
    this.filesVersion++;
    this.types.clear();
    this.failures.clear();
  }

  private rememberFailure(symbol: string): void {
    if (this.failures.size >= FAILURES_MAX) this.failures.clear();
    this.failures.add(symbol);
  }

  /**
   * Clear interactive-query caches. Called whenever the worker stops so a
   * fresh process (with reset module-path state) never serves stale results.
   */
  override stop(): void {
    super.stop();
    this.resolveCache.clear();
    this.forgetAnswers();
  }

  // -----------------------------------------------------------------------
  // FIFO-queued request — all public methods go through this
  // -----------------------------------------------------------------------

  /**
   * Enqueue a request.  The queue guarantees that at most one request is
   * written to stdin at any time.  Returns a promise that resolves with
   * the Pike worker's response.
   */

  private checkBackoff(): boolean {
    return this.health.checkAndClearBackoff();
  }

  private prepareRestart(): void {
    // Stopping rejects what the worker still has to answer, and a completion
    // whose question is rejected leaves members out (#337). A restart that is
    // due keeps memory in bounds and can wait until nothing is under way.
    if (this.pending.size === 0 && this.shouldForceRestart()) {
      this.restarting = true;
      try {
        this.stop();
        this.start();
      } catch {
        this.start();
      }
      this.restarting = false;
    }
  }

  private enqueue(method: string, params: Record<string, unknown> = {}, token?: CancellationToken, priority: number = PikePriority.normal): Promise<PikeResponse> {
    if (this.pikeAvailable === false) {
      return Promise.reject(new PikeUnavailableError());
    }
    if (!this.checkBackoff()) {
      return Promise.reject(
        new Error(`Pike worker is in crash-loop backoff until ${new Date(this.health.backoffUntilMs).toISOString()}`),
      );
    }

    this.prepareRestart();
    this.start();

    const id = ++this.requestId;
    this.requestCount++;
    const request: PikeRequest = { id, method, params };
    // Pike's decoder refuses a request with half of a surrogate pair in it, and
    // a cut emoji leaves one. The replacement is as long, so places stay right.
    const payload = JSON.stringify(request, (_, value: unknown) =>
      typeof value === "string" ? value.replace(/\p{Surrogate}/gu, "\ufffd") : value) + "\n";

    this.resetIdleTimer();
    this.lastRequestTime = Date.now();

    return this.enqueuePromise(id, payload, priority, token);
  }

  private enqueuePromise(id: number, payload: string, priority: number, token?: CancellationToken): Promise<PikeResponse> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        for (const q of this.queues) {
          const queueIdx = q.findIndex(item => item.payload === payload);
          if (queueIdx !== -1) { q.splice(queueIdx, 1); break; }
        }
        // Force-kill the unresponsive process so the next request starts fresh.
        // Without this, a hung Pike process blocks all subsequent requests.
        this.forceKillForTimeout(id);
        reject(new Error(`TIMEOUT: Pike worker timeout for id=${id}`));
      }, this.config.requestTimeoutMs);

      const item = { payload, resolve, reject, timeout, token, priority };
      this.pending.set(id, { resolve: item.resolve, reject: item.reject, timeout: item.timeout });
      this.queues[clampPriority(item.priority)].push(item);
      this.drainQueue();
    });
  }

  // -----------------------------------------------------------------------
  // Public API — all delegate to enqueue()
  // -----------------------------------------------------------------------

  /** Diagnose a source file. */
  async diagnose(
    source: string,
    filepath: string,
    options?: CompileEnvironment & { strict?: boolean },
    token?: CancellationToken,
  ): Promise<DiagnoseResult> {
    try {
      const response = await this.enqueue("diagnose", {
        source,
        file: filepath,
        strict: options?.strict ?? false,
        ...environmentParams(options),
      }, token, PikePriority.background);

      if (response.error) {
        throw new Error(`Pike diagnose failed: ${response.error.message}`);
      }

      this.forgetAnswers();
      return validateDiagnoseResult(response.result);
    } catch (err) {
      // Check if this was a timeout — surface as a special result
      if ((err as Error).message?.startsWith("TIMEOUT:")) {
        return {
          diagnostics: [],
          exit_code: 1,
          timedOut: true,
        };
      }
      // Crash-loop backoff — surface as a special result so the caller
      // can show a user-friendly diagnostic instead of logging an error.
      if ((err as Error).message?.includes("crash-loop backoff")) {
        return {
          diagnostics: [],
          exit_code: 1,
          timedOut: false,
        };
      }
      throw err;
    }
  }

  /** Extract AutoDoc XML from Pike source. */
  async autodoc(source: string, file?: string, token?: CancellationToken): Promise<AutodocResult> {
    const response = await this.enqueue("autodoc", {
      source,
      file: file ?? "<autodoc>",
    }, token, PikePriority.interactive);

    if (response.error) {
      return { xml: "", error: response.error.message };
    }

    return validateAutodocResult(response.result);
  }

  /**
   * The type of `expression`, which stands at `position` of `source`.
   *
   * The source is compiled, which runs its compile-time code as a diagnose does.
   * The expression is typed and not run. An error in the source before the
   * expression, or a syntax error anywhere, leaves it without an answer.
   */
  async typeAt(
    source: string, position: Position, expression: string,
    options: CompileEnvironment & { file: string }, token?: CancellationToken,
  ): Promise<TypeAtResult> {
    const probed = withTypeProbe(source, position, expression);
    const params = { source: probed, file: options.file, ...environmentParams(options) };
    const key = computeContentHash(JSON.stringify(params));
    const known = this.types.get(key);
    if (known) return known;
    let response: PikeResponse;
    try {
      response = await this.enqueue(
        "typeAt", { ...params, files_version: this.filesVersion }, token, PikePriority.interactive);
    } catch (err) {
      if ((err as Error).message?.startsWith("TIMEOUT:")) return { status: "timedOut" };
      throw err;
    }
    if (response.error) throw new Error(`Pike typeAt failed: ${response.error.message}`);
    const result = validateTypeAtResult(response.result);
    this.types.set(key, result);
    return result;
  }

  /** Resolve a symbol to its kind, source location, and inheritance chain. */
  async resolve(symbol: string, token?: CancellationToken): Promise<ResolveResult> {
    const cached = this.resolveCache.get(symbol);
    if (cached) return cached;
    if (this.failures.has(symbol)) return { resolved: false };

    try {
      const response = await this.enqueue("resolve", { symbol }, token, PikePriority.interactive);
      if (response.error) {
        return { resolved: false, error: response.error.message };
      }
      const result = validateResolveResult(response.result);
      if (result.resolved) this.resolveCache.set(symbol, result);
      else this.rememberFailure(symbol);
      return result;
    } catch (err) {
      if ((err as Error).message?.startsWith("TIMEOUT:")) {
        return { resolved: false, error: "Timeout" };
      }
      throw err;
    }
  }

  /** Health check. */
  async ping(): Promise<{ status: string; pike_version: string }> {
    const response = await this.enqueue("ping");
    if (response.error) {
      throw new Error(`Pike ping failed: ${response.error.message}`);
    }
    return validatePingResult(response.result);
  }

  /**
   * Pre-warm the worker: spawn the Pike process and verify it responds.
   *
   * Call during initialization (before user interaction) so the first real
   * request doesn't pay the cold-start cost of process spawning.
   * No-op if the worker is already running.
   *
   * @returns true if the worker is ready, false if Pike is unavailable
   */
  async warmUp(): Promise<boolean> {
    try {
      this.start(); // Idempotent — no-op if already running
      const pong = await this.ping();
      this.pikeVersion = pong.pike_version ?? null;
      return true;
    } catch {
      // Pike may not be installed or the harness may be missing.
      // This is fine — features that need Pike will gracefully degrade.
      return false;
    }
  }

  /** Restart the worker (after crash, idle eviction, or memory ceiling). */
  async restart(): Promise<void> {
    this.restarting = true;

    // Reject every in-flight request: the process that would have answered
    // them is going away, so their promises can never resolve. Previously we
    // cleared their timeouts and dropped them from the map, which left the
    // awaiting callers hanging forever (their timeout was the only thing that
    // could have rejected them). Rejecting keeps success distinguishable from
    // failure — callers fall back to degraded results instead of stalling.
    this.rejectAllPending(new Error("Pike worker restarting — in-flight request aborted"));

    this.stop();
    this.start();
    this.restarting = false;

    // Retry loop: up to 3 ping attempts with increasing backoff
    const delays = [100, 200, 300];
    for (const delay of delays) {
      await new Promise((r) => setTimeout(r, delay));
      try {
        await this.ping();
        return;
      } catch {
        // Continue to next attempt
      }
    }

    const message = 'Pike worker failed to restart after 3 ping attempts';
    this.onCriticalError?.('worker.restart', new Error(message));
    throw new Error(message);
  }
}

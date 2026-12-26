/**
 * PikeWorker: manages a Pike subprocess for diagnostics and type queries.
 *
 * Architecture (decision 0018 — shared-server deployment):
 * - One Pike process per LSP server instance
 * - Communication over stdio using JSON protocol (newline-delimited)
 * - One request in flight at a time. The others wait by priority, and none for
 *   ever behind more urgent ones (pikeWorkerQueue.ts)
 * - stdin backpressure: writes wait for drain when the pipe buffer fills.
 * - Idle eviction: kill after N minutes of no requests (default 5)
 * - Memory ceiling: a fresh process after N requests or M minutes of active use,
 *   between two requests
 * - CPU politeness: spawned with nice +5 on Linux
 * - Timeout: 5s per request (configurable) from when it is sent, surfaced as
 *   diagnostic on timeout. What waits behind it goes to a fresh process
 * - Lazy start (on first request)
 * - Content-hash caching (via caller, with LRU eviction)
 */

import type {
  CancellationToken,
  CancellationTokenSource,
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
import { folderOf, foldersOf, ownFolderFirst, type WorkspaceRoot } from "../util/workspaceFolders.js";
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
  QueueItem,
} from "./pikeWorkerTypes.js";
import {
  PikeCrashedError,
  PikeUnavailableError,
  PikePriority,
} from "./pikeWorkerTypes.js";

// Re-export all types and constants so existing imports continue to work
export type {
  PikeWorkerConfig,
  PikeDiagnostic,
  DiagnoseResult,
  StrictTypesAnswer,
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
/** Texts that crashed Pike, kept at most. */
const CRASHES_MAX = 100;

const crashed = (how: string): string =>
  `The Pike compiler crashed on this text, so its messages about the file are missing. It is asked again when the text changes. (${how})`;
const PAUSED = "The Pike compiler crashed several times in a row and is paused for a moment, so its messages about the file are missing.";

const notAsked = (why: string): DiagnoseResult => ({ diagnostics: [], exit_code: 1, timedOut: false, notAsked: why });

// ---------------------------------------------------------------------------
// PikeWorker class
// ---------------------------------------------------------------------------

export class PikeWorker extends PikeWorkerProcess {

  /**
   * Pike reads the files that diagnose() names itself, whoever calls it, and the
   * text in the call is not used. For a client without unsaved texts (ADR 0060).
   */
  compilesFilesOnDisk = false;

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
  // changes on disk. What did not compile or took too long is remembered too.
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
  /**
   * Symbols that hung the worker, and hashes of texts that crashed it, with all
   * else that was said about them. A compile does not change what they do, so
   * they are not asked again before a file on disk has changed (#342, #349).
   */
  private readonly hanging = new Set<string>();
  private readonly crashing = new Map<string, string>();

  /** Counts the changes of files on disk: the worker keeps what it compiled of them until the next. */
  private filesVersion = 1;
  /** Counts the files that came or went: Pike lists a module folder once. */
  private foldersVersion = 1;

  /** The workspace's folders. A file is compiled with the paths in its own first, as names are looked up. */
  workspaceRoot: WorkspaceRoot = "";

  /** The environment as worker.pike names it. */
  private environmentParams(file: string, environment: CompileEnvironment | undefined): Record<string, unknown> {
    const asSeenFrom = (paths: string[] = []): string[] => ownFolderFirst(this.workspaceRoot, file, paths);
    return {
      module_paths: asSeenFrom(environment?.modulePaths),
      include_paths: asSeenFrom(environment?.includePaths),
      program_paths: asSeenFrom(environment?.programPaths),
      dependencies: environment?.dependencies ?? [],
      folders_version: this.foldersVersion,
    };
  }

  /** Ask again what module paths or other files decide: they have changed. */
  forgetAnswers(): void {
    this.forgetCompiled();
    this.hanging.clear();
    this.crashing.clear();
  }

  /** What a compile may have changed. */
  private forgetCompiled(): void {
    this.filesVersion++;
    this.types.clear();
    this.failures.clear();
  }

  /** The same, and list the module folders again: a file is there that was not, or is gone. */
  forgetFolders(): void {
    this.foldersVersion++;
    this.forgetAnswers();
  }

  private remember(what: string, among: Set<string>, max: number): void {
    if (among.size >= max) among.clear();
    among.add(what);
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

  /**
   * Queue a request. The worker has one at a time; pikeWorkerQueue.ts says which
   * is next. Resolves with the worker's response.
   */
  private enqueue(
    method: string, params: Record<string, unknown> = {}, token?: QueueItem["token"], priority: number = PikePriority.normal,
  ): Promise<PikeResponse> {
    if (this.pikeAvailable === false) {
      return Promise.reject(new PikeUnavailableError());
    }
    if (!this.health.checkAndClearBackoff()) return Promise.reject(this.backoffError());

    const id = ++this.requestId;
    const request: PikeRequest = { id, method, params };
    // Pike's decoder refuses a request with half of a surrogate pair in it, and
    // a cut emoji leaves one. The replacement is as long, so places stay right.
    const payload = JSON.stringify(request, (_, value: unknown) =>
      typeof value === "string" ? value.replace(/\p{Surrogate}/gu, "\ufffd") : value) + "\n";
    this.resetIdleTimer();
    return new Promise((resolve, reject) => {
      const item: QueueItem = { id, payload, resolve, reject, token, priority, queuedAtMs: Date.now() };
      if (params.module_paths && foldersOf(this.workspaceRoot).length > 1) {
        this.folderOfRequest.set(item, folderOf(this.workspaceRoot, String(params.file)) ?? "");
      }
      this.queue.add(item);
      this.sendNext();
    });
  }

  /** The last question that nobody waits for any more and whose answer is still wanted. */
  private lateQuestion: CancellationTokenSource | null = null;

  /**
   * Nobody waits for this question now, but who asks again would have the
   * answer. Only the last such question stays in the queue: a moving pointer
   * leaves more behind than the worker can answer.
   */
  keepLate(question: CancellationTokenSource): void {
    this.lateQuestion?.cancel();
    this.lateQuestion = question;
  }

  // -----------------------------------------------------------------------
  // Public API — all delegate to enqueue()
  // -----------------------------------------------------------------------

  /** Diagnose a source file. With `strictTypes`, also say what `#pragma strict_types` would add. */
  async diagnose(
    source: string,
    filepath: string,
    options?: CompileEnvironment & { strictTypes?: boolean },
    token?: CancellationToken,
  ): Promise<DiagnoseResult> {
    const params = {
      ...(this.compilesFilesOnDisk ? { from_disk: true } : { source }),
      file: filepath,
      // Half the time is left for the second compile, less some for the answer.
      strict_types_start_ms_max: options?.strictTypes ? Math.floor(this.config.requestTimeoutMs * 0.4) : 0,
      ...this.environmentParams(filepath, options),
    };
    const key = computeContentHash(JSON.stringify([source, params]));
    const known = this.crashing.get(key);
    if (known !== undefined) return notAsked(known);
    try {
      const response = await this.enqueue("diagnose", params, token, PikePriority.background);

      if (response.error) {
        throw new Error(`Pike diagnose failed: ${response.error.message}`);
      }

      this.forgetCompiled();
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
      if (err instanceof PikeCrashedError) {
        if (this.crashing.size >= CRASHES_MAX) this.crashing.clear();
        this.crashing.set(key, crashed(err.message));
        this.onWarning?.("worker.crashed", `Pike crashed while it compiled ${filepath}: ${err.message}`);
        return notAsked(crashed(err.message));
      }
      // Crash-loop backoff — surface as a special result so the caller
      // can show a user-friendly diagnostic instead of logging an error.
      if ((err as Error).message?.includes("crash-loop backoff")) {
        return { ...notAsked(PAUSED), askAgainInMs: this.health.backoffRemainingMs };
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
    const params = { source: probed, file: options.file, ...this.environmentParams(options.file, options) };
    const key = computeContentHash(JSON.stringify(params));
    const known = this.types.get(key);
    if (known) return known;
    const { types } = this;
    // The same question may be in front of it in the queue.
    const needed = { get isCancellationRequested() { return token?.isCancellationRequested === true || types.has(key); } };
    let response: PikeResponse;
    try {
      response = await this.enqueue(
        "typeAt", { ...params, files_version: this.filesVersion }, needed, PikePriority.interactive);
    } catch (err) {
      if (!(err as Error).message?.startsWith("TIMEOUT:") && !(err instanceof PikeCrashedError)) throw err;
      // Of the compile alone. To ask again would hang or crash again, and end another process.
      types.set(key, { status: "timedOut" });
      return { status: "timedOut" };
    }
    const answered = types.get(key);
    if (answered) return answered;
    if (response.error) throw new Error(`Pike typeAt failed: ${response.error.message}`);
    const result = validateTypeAtResult(response.result);
    types.set(key, result);
    return result;
  }

  /** Resolve a symbol to its kind, source location, and inheritance chain. */
  async resolve(symbol: string, token?: CancellationToken): Promise<ResolveResult> {
    const cached = this.resolveCache.get(symbol);
    if (cached) return cached;
    if (this.failures.has(symbol)) return { resolved: false };
    if (this.hanging.has(symbol)) return { resolved: false, error: "Timeout" };

    try {
      const response = await this.enqueue("resolve", { symbol }, token, PikePriority.interactive);
      if (response.error) {
        return { resolved: false, error: response.error.message };
      }
      const result = validateResolveResult(response.result);
      if (result.resolved) this.resolveCache.set(symbol, result);
      else this.remember(symbol, this.failures, FAILURES_MAX);
      return result;
    } catch (err) {
      if ((err as Error).message?.startsWith("TIMEOUT:")) {
        this.remember(symbol, this.hanging, FAILURES_MAX);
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

    // The process that would have answered is going away: without this the
    // caller would wait until the timeout. What is queued goes to the new one.
    this.rejectInFlight(new Error("Pike worker restarting — in-flight request aborted"));
    this.endProcess();
    this.start();
    this.restarting = false;
    this.sendNext();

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

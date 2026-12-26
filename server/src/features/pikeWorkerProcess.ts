/**
 * PikeWorkerProcess: subprocess lifecycle management for the Pike worker.
 *
 * Handles spawning, stopping, stdin/stdout, response parsing, idle eviction,
 * and memory ceiling checks. PikeWorker (the public API) extends this class.
 *
 * Extracted from pikeWorker.ts to keep each file under 500 lines.
 */

import { type ChildProcess } from "node:child_process";
import { LSPErrorCodes } from "vscode-languageserver/node";
import { PikeWorkerQueue } from "./pikeWorkerQueue.js";
import type {
  PikeWorkerConfig,
  PikeResponse,
  QueueItem,
} from "./pikeWorkerTypes.js";
import {
  DEFAULT_CONFIG,
  PikeCrashedError,
  PikeUnavailableError,
} from "./pikeWorkerTypes.js";
import { shouldEvictIdle, shouldForceRestart as checkForceRestart } from "./pikeWorkerLifecycle.js";
import { processResponseBuffer } from "./pikeWorkerResponseParser.js";
import { handlePikeStderr } from "./pikeWorkerStderr.js";
import { assertPikeAllowed } from "./pikeTrust";
import {
  buildSpawnCommand,
  assertPikeRuntimeReady,
} from "./pikeWorkerPaths.js";
import {
  trySpawnWorker,
  writeToWorkerStdin,
  isPermanentSpawnFailure,
} from "./pikeWorkerSpawn.js";
import {
  PikeWorkerHealthMonitor,
  isIdleEvictionCandidate,
  CRASH_BACKOFF_THRESHOLD,
  CRASH_BACKOFF_MS,
} from "./pikeWorkerHealth.js";

// ---------------------------------------------------------------------------
// PikeWorkerProcess — base class for subprocess lifecycle
// ---------------------------------------------------------------------------

export abstract class PikeWorkerProcess {

  protected proc: ChildProcess | null = null;
  protected requestId = 0;
  protected buffer = "";
  protected restarting = false;
  protected consecutiveMalformed = 0;
  protected static readonly MALFORMED_RESTART_THRESHOLD = 5;

  // Health monitoring (heartbeat, crash-backoff, health-checks — US3 ADR 0032)
  protected readonly health = new PikeWorkerHealthMonitor();

  protected readonly config: PikeWorkerConfig;

  protected readonly queue = new PikeWorkerQueue();
  /** The workspace folder whose paths a request has first, where the workspace has several. */
  protected readonly folderOfRequest = new WeakMap<QueueItem, string>();
  /** The same of what the process was asked. It keeps the modules it compiled, and what they named on those paths. */
  private folderOfProcess: string | undefined;
  /** The request the worker has. It reads its input in order, so a second could be neither overtaken nor withdrawn. */
  private inFlight: { item: QueueItem; timer?: ReturnType<typeof setTimeout> } | null = null;

  // Idle eviction
  protected idleTimer: ReturnType<typeof setTimeout> | null = null;
  protected lastRequestTime = 0;

  // Memory ceiling tracking
  protected requestCount = 0;
  protected startTime = 0;

  // Pike binary availability: null=unknown, true=available, false=not found (exit 127).
  protected pikeAvailable: boolean | null = null;
  // The last spawn attempt never produced a process, so nothing can drain the queue.
  protected spawnFailed = false;

  pikeVersion: string | null = null;

  // Callbacks set by the server after construction.
  protected onCriticalError: ((ctx: string, err: unknown) => void) | null = null;
  protected onWarning: ((ctx: string, msg: string) => void) | null = null;
  protected warnedAboutMissingLibs = false;

  constructor(config?: Partial<PikeWorkerConfig>) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  setErrorHandler(handler: (ctx: string, err: unknown) => void): void {
    this.onCriticalError = handler;
  }

  setWarningHandler(handler: (ctx: string, msg: string) => void): void {
    this.onWarning = handler;
  }

  updateConfig(config: Partial<PikeWorkerConfig>): void {
    // That the old one was not found says nothing about the new one.
    if (config.pikeBinaryPath !== undefined && config.pikeBinaryPath !== this.config.pikeBinaryPath) this.pikeAvailable = null;
    Object.assign(this.config, config);
  }

  /** Start the Pike worker process (lazy — called on first request). */
  start(): void {
    if (this.proc && !this.proc.killed) return;

    // Before the runtime is looked up: a compiled binary writes it to disk.
    assertPikeAllowed();
    assertPikeRuntimeReady();

    const { cmd, args, cwd, env } = buildSpawnCommand(
      this.config.pikeBinaryPath,
      this.config.niceValue,
      this.config.libraryPath,
    );

    const attempt = trySpawnWorker(cmd, args, cwd, env);
    if (!attempt.proc) {
      this.failSpawn(attempt.error);
      return;
    }
    this.proc = attempt.proc;

    const stdout = this.proc.stdout;
    const stderr = this.proc.stderr;
    if (!stdout || !stderr) {
      throw new Error("Pike worker: failed to create stdio streams");
    }
    const exitingProc = this.proc;
    // The stream decodes, because a chunk can end in the middle of a character.
    stdout.setEncoding("utf8");
    stdout.on("data", (data: string) => {
      if (this.proc !== exitingProc) return; // It was given up on.
      this.buffer += data;
      // Guard against unbounded buffer growth (e.g. Pike binary dump without
      // newlines). A >1MB line with no delimiter means the response stream is
      // desynced — the buffer can no longer be parsed into responses. Clearing
      // it alone would strand the request until its timeout, so
      // reject it now and restart the worker to recover a clean stream.
      if (this.buffer.length > 1_000_000) {
        this.buffer = "";
        this.onCriticalError?.("worker.bufferOverflow", new Error("Response buffer exceeded 1MB — restarting worker"));
        this.rejectInFlight(new Error("Pike worker response stream desynced (buffer overflow)"));
        this.restart().catch((err) => this.onCriticalError?.("worker.bufferOverflowRestart", err));
        return;
      }
      this.processBuffer();
    });

    stderr.on("data", (data: Buffer) => {
      this.warnedAboutMissingLibs = handlePikeStderr(data.toString().trim(), {
        pikeAvailable: this.pikeAvailable,
        warnedAboutMissingLibs: this.warnedAboutMissingLibs,
        consecutiveCrashes: this.health.consecutiveCrashCount,
        config: this.config,
        onCriticalError: this.onCriticalError,
        onWarning: this.onWarning,
        crashBackoffThreshold: CRASH_BACKOFF_THRESHOLD,
      });
    });

    // An unlistened `error` is an uncaughtException, and serverLifecycle turns
    // that into process.exit(1).
    this.proc.on("error", (err) => {
      if (this.restarting || this.proc !== exitingProc) return;
      this.failSpawn(err);
    });

    this.proc.on("exit", (code, signal) => {
      // Only reject pending if this is the CURRENT proc (not an old one
      // that was killed during a restart cycle)
      if (!this.restarting && this.proc === exitingProc) {
        // Detect "binary not found" (exit code 127 on Linux)
        if (code === 127) {
          this.pikeAvailable = false;
        }

        // Track consecutive crashes (non-zero, non-127 exit) to prevent
        // infinite crash loops when Pike hits an internal fatal error.
        if (code !== 0 && code !== 127) {
          const shouldBackoff = this.health.recordCrash();
          if (shouldBackoff) {
            this.onWarning?.(
              "worker.crashBackoff",
              `Pike worker crashed ${this.health.consecutiveCrashCount} times in a row — ` +
              `pausing diagnostics for ${CRASH_BACKOFF_MS / 1000}s. ` +
              `This is likely a Pike compiler bug (check stderr for "Fatal error").`,
            );
          }
        }

        if (code === 127) {
          this.abandonWorker(new PikeUnavailableError());
          return;
        }
        // What was not sent yet is not to blame. After several crashes in a
        // row sendNext() gives up on that, too.
        this.proc = null;
        // Pike does not kill itself: the kernel does when memory runs out, or a user, and the text is not to blame.
        const Exited = signal === "SIGKILL" ? Error : PikeCrashedError;
        this.rejectInFlight(new Exited(`Pike worker exited (code=${code}, signal=${signal})`));
        this.sendNext();
      }
    });

    // Reset tracking
    this.spawnFailed = false;
    this.requestCount = 0;
    this.folderOfProcess = undefined;
    this.startTime = Date.now();
    this.buffer = "";
    this.consecutiveMalformed = 0;
  }

  /** Drop a process that is gone, rejecting everything it will never answer. */
  protected abandonWorker(error: Error): void {
    this.proc = null;
    this.rejectInFlight(error);
    for (const item of this.queue.clear()) item.reject(error);
  }

  /** A worker that never started is as dead an end as one that exited 127. */
  protected failSpawn(err: unknown): void {
    this.clearIdleTimer();
    this.spawnFailed = true;
    if (isPermanentSpawnFailure(err)) this.pikeAvailable = false;
    this.onCriticalError?.("worker.spawnFailed", err);
    this.abandonWorker(this.pikeAvailable === false
      ? new PikeUnavailableError()
      : new Error(`Pike worker failed to spawn: ${String(err)}`));
  }

  /** Stop the Pike worker. Whatever it was asked is rejected. */
  stop(): void {
    this.clearIdleTimer();
    this.stopHeartbeat();
    this.endProcess();
    this.abandonWorker(new Error("Pike worker stopped"));
  }

  /**
   * End the process and leave the queue as it is. SIGTERM, then SIGKILL when it
   * still runs after 3s.
   */
  protected endProcess(): void {
    if (this.proc && !this.proc.killed) {
      const dying = this.proc;
      dying.kill("SIGTERM");
      // Force-kill after grace period. kill() is idempotent on dead processes.
      // `killed` only says that a signal was sent.
      const forceTimer = setTimeout(() => {
        if (dying.exitCode === null && dying.signalCode === null) dying.kill("SIGKILL");
      }, 3000);
      forceTimer.unref();
    }
    // The exit handler then knows that this was intended.
    this.proc = null;
  }

  /** Check if the worker process is alive. */
  get isAlive(): boolean {
    return this.proc !== null && !this.proc.killed;
  }

  /**
   * Check if Pike is available.
   * - null = not yet attempted
   * - true = available
   * - false = binary not found or permanently unavailable
   */
  get isAvailable(): boolean {
    return this.pikeAvailable !== false;
  }

  /** Get current request count since last start. */
  get currentRequestCount(): number {
    return this.requestCount;
  }

  // -----------------------------------------------------------------------
  // Sending, one request at a time
  // -----------------------------------------------------------------------

  /**
   * Send the next request, unless the worker still has one. Starts a process
   * where there is none, and a fresh one when the old one has done enough: the
   * worker has nothing to answer then, so nothing is lost.
   */
  protected sendNext(): void {
    if (this.inFlight) return;
    const item = this.takeNext();
    if (!item) return;
    this.inFlight = { item };
    try {
      if (!this.health.checkAndClearBackoff()) throw this.backoffError();
      if (this.shouldForceRestart() || this.isOfOtherFolder(item)) this.endProcess();
      if (!this.isAlive) this.queue.discountStart();
      this.start();
    } catch (err) {
      this.abandonWorker(err instanceof Error ? err : new Error(String(err)));
    }
    if (this.inFlight?.item !== item) return; // Rejected: there is no process.

    this.requestCount++;
    this.folderOfProcess = this.folderOfRequest.get(item) ?? this.folderOfProcess;
    // From here on: waiting for its turn says nothing about the worker.
    this.inFlight.timer = setTimeout(() => this.forceKillForTimeout(item.id), this.config.requestTimeoutMs);
    this.writeToStdin(item.payload).catch((err) => {
      if (this.inFlight?.item !== item) return;
      this.rejectInFlight(err instanceof Error ? err : new Error(String(err)));
      this.sendNext();
    });
  }

  /**
   * Did the process compile for another folder of the workspace? Its modules
   * then have that folder's `Util`, and a new order of the paths does not make
   * Pike look again.
   */
  private isOfOtherFolder(item: QueueItem): boolean {
    const folder = this.folderOfRequest.get(item);
    return folder !== undefined && this.folderOfProcess !== undefined && folder !== this.folderOfProcess;
  }

  /** The next one that somebody still needs. */
  private takeNext(): QueueItem | undefined {
    // Bounded: every round takes one from the queue.
    for (;;) {
      const item = this.queue.next(this.config.backgroundWaitMsMax, Date.now());
      if (!item?.token?.isCancellationRequested) return item;
      item.resolve({ id: item.id, error: { code: LSPErrorCodes.RequestCancelled, message: "Request cancelled" } });
    }
  }

  protected backoffError(): Error {
    return new Error(`Pike worker is in crash-loop backoff until ${new Date(this.health.backoffUntilMs).toISOString()}`);
  }

  protected writeToStdin(payload: string): Promise<void> {
    return writeToWorkerStdin(this.proc, payload);
  }

  // ---------------------------------------------------------------------------
  // Idle eviction
  // ---------------------------------------------------------------------------

  /**
   * Reset the idle eviction timer. Called on every request and by the heartbeat
   * manager to keep the worker alive during active use. Public so external
   * callers (heartbeat/watchdog) can indicate activity.
   */
  resetIdleTimer(): void {
    this.clearIdleTimer();
    this.idleTimer = setTimeout(() => {
      if (shouldEvictIdle(this.proc, this.inFlight ? 1 : 0, [this.queue.length])) {
        this.stop();
      }
    }, this.config.idleTimeoutMs);
    if (this.idleTimer?.unref) this.idleTimer.unref();
    this.lastRequestTime = Date.now();
  }

  /** Take the request the worker has from it. */
  private takeInFlight(): QueueItem | undefined {
    const item = this.inFlight?.item;
    clearTimeout(this.inFlight?.timer);
    this.inFlight = null;
    return item;
  }

  protected rejectInFlight(error: Error): void {
    this.takeInFlight()?.reject(error);
  }

  protected clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  // ---------------------------------------------------------------------------
  // Memory ceiling check
  // ---------------------------------------------------------------------------

  protected shouldForceRestart(): boolean {
    return checkForceRestart(
      this.proc, this.requestCount,
      this.config.maxRequestsBeforeRestart,
      this.startTime, this.config.maxActiveMinutes,
    );
  }

  // ---------------------------------------------------------------------------
  // Force-kill for timeout (T037/T038)
  // ---------------------------------------------------------------------------

  /**
   * Force-kill the Pike process when a request times out.
   * A hung process gets SIGKILL — SIGTERM may never deliver under load.
   * What waits behind the request goes to a fresh process.
   */
  forceKillForTimeout(timedOutRequestId: number): void {
    const dying = this.proc;
    this.onWarning?.(
      "worker.timeoutForceKill",
      `Request id=${timedOutRequestId} timed out — force-killing Pike process (pid=${dying?.pid})`,
    );

    try { dying?.kill("SIGKILL"); } catch { /* may have already exited */ }
    // The exit handler then knows that this was intended.
    this.proc = null;
    this.rejectInFlight(new Error(`TIMEOUT: Pike worker timeout for id=${timedOutRequestId}`));
    this.sendNext();
  }

  // ---------------------------------------------------------------------------
  // Heartbeat, health-check, and backoff (US3, ADR 0032)
  // Delegated to PikeWorkerHealthMonitor.
  // ---------------------------------------------------------------------------

  get isHeartbeatActive(): boolean { return this.health.isHeartbeatActive; }

  startHeartbeat(): void {
    this.health.startHeartbeat(() => this.proc, this.config.heartbeatIntervalMs ?? 30_000);
  }

  stopHeartbeat(): void { this.health.stopHeartbeat(); }

  get consecutiveHealthCheckFailures(): number { return this.health.consecutiveHealthCheckFailures; }

  recordHealthCheckFailure(): void { this.health.recordHealthCheckFailure(); }

  recordHealthCheckSuccess(): void { this.health.recordHealthCheckSuccess(); }

  static computeBackoffDelayMs(attempt: number, baseMs: number, maxMs: number): number {
    return PikeWorkerHealthMonitor.computeBackoffDelayMs(attempt, baseMs, maxMs);
  }

  isIdleEvictionCandidate(thresholdMs: number): boolean {
    return isIdleEvictionCandidate(this.proc, this.lastRequestTime, thresholdMs);
  }

  // ---------------------------------------------------------------------------
  // Internal: response parsing
  // ---------------------------------------------------------------------------

  protected processBuffer(): void {
    this.buffer = processResponseBuffer(
      this.buffer,
      {
        malformedRestartThreshold: PikeWorkerProcess.MALFORMED_RESTART_THRESHOLD,
        onCriticalError: this.onCriticalError,
        onResponse: (response: PikeResponse) => {
          this.consecutiveMalformed = 0;
          // Successful response means the worker is healthy — reset crash counter.
          this.health.resetCrashes();
          if (this.inFlight?.item.id !== response.id) {
            console.debug(`[pike-worker] Discarding response to no request, id=${response.id}`);
            return;
          }
          this.takeInFlight()?.resolve(response);
          // After whoever waited for it has seen it: that may answer the next one, too.
          queueMicrotask(() => this.sendNext());
        },
        onMalformed: (err, line, consecutiveMalformed) => {
          this.consecutiveMalformed = consecutiveMalformed;
          this.onCriticalError?.(
            "worker.malformedResponse",
            new Error(`Malformed response (${consecutiveMalformed}/${PikeWorkerProcess.MALFORMED_RESTART_THRESHOLD}): ${String(err).slice(0, 200)} | line=${line.slice(0, 200)}`),
          );
          if (consecutiveMalformed >= PikeWorkerProcess.MALFORMED_RESTART_THRESHOLD) {
            this.onCriticalError?.("worker.malformedThreshold", new Error("Too many malformed responses"));
            this.consecutiveMalformed = 0;
            this.restart().catch((restartErr) => {
              this.onCriticalError?.('worker.autoRestart', restartErr);
            });
          }
        },
      },
    );
  }

  // Abstract method: subclass (PikeWorker) provides restart with its enqueue/ping logic
  abstract restart(): Promise<void>;
}

/**
 * Types and constants for the PikeWorker subsystem.
 *
 * Extracted from pikeWorker.ts to keep each file under 500 lines.
 */

// ---------------------------------------------------------------------------
// Configuration (tunable per deployment)
// ---------------------------------------------------------------------------

export interface PikeWorkerConfig {
  /** Idle timeout in milliseconds before killing the worker. Default: 300000 (5 min). */
  idleTimeoutMs: number;
  /** Max requests before forced restart. Default: 100. */
  maxRequestsBeforeRestart: number;
  /** Max active minutes before forced restart. Default: 30. */
  maxActiveMinutes: number;
  /** How long the worker may take for one request, in milliseconds. Waiting for its turn does not count. Default: 5000 (5s). */
  requestTimeoutMs: number;
  /**
   * For how many milliseconds more urgent requests may hold a background one
   * back; what it waits for others like it does not count. Longer than two
   * quick requests take, shorter than a compile that is felt (ADR 0051).
   * Default: 50.
   */
  backgroundWaitMsMax: number;
  /** Process nice value (Linux). Default: 5. Set to 0 to disable. */
  niceValue: number;
  /** Path to the Pike binary. Default: "pike". */
  pikeBinaryPath: string;
  /**
   * Heartbeat interval in milliseconds. The server sends periodic heartbeat
   * notifications to the worker so it can self-terminate if the server crashes
   * or hibernates. Default: 30000 (30s).
   */
  heartbeatIntervalMs?: number;
  /**
   * Extra directories to add to LD_LIBRARY_PATH when spawning the Pike
   * worker subprocess. Useful on systems where Pike's native modules
   * depend on libraries not on the default linker search path.
   * Default: unset (inherit the extension host's LD_LIBRARY_PATH).
   */
  libraryPath?: string;
}

export const DEFAULT_CONFIG: PikeWorkerConfig = {
  idleTimeoutMs: 5 * 60 * 1000,
  maxRequestsBeforeRestart: 100,
  maxActiveMinutes: 30,
  requestTimeoutMs: 5_000,
  backgroundWaitMsMax: 50,
  niceValue: 5,
  pikeBinaryPath: process.env.PIKE_BINARY ?? "pike",
};

// ---------------------------------------------------------------------------
// Result types
// ---------------------------------------------------------------------------

/** A line that continues a message, or an error of a file whose compilation failed. */
export interface RelatedMessage extends Pick<PikeDiagnostic, "line" | "message" | "file" | "expected_type" | "actual_type"> {
  /** Where the file is, when it is another one. */
  path?: string;
  /** On an error of a file that did not compile. A line that continues a message has none. */
  severity?: "error";
}

export interface PikeDiagnostic {
  line: number;
  /** Pike says error or warning; "information" is the server's own (compilerChecks.ts). */
  severity: "error" | "warning" | "information";
  message: string;
  /**
   * File the compiler raised this against. Differs from the document being
   * compiled when the error is inside an #include'd file, in which case `line`
   * is a line of THAT file and means nothing in this one.
   */
  file?: string;
  expected_type?: string;
  actual_type?: string;
  /** The lines that continue the message, in Pike's order. */
  related?: RelatedMessage[];
  /** The code of a note the server adds. Pike gives its messages none. */
  code?: string;
}

/** What `#pragma strict_types` would add to the messages of a file (ADR 0061). */
export interface StrictTypesAnswer {
  /**
   * "declared": the file has the pragma, and nothing is left to add.
   * "skipped": the first compile took so long that a second would not have ended in time.
   */
  state: "compiled" | "declared" | "skipped";
  /** What Pike says with the pragma and not without. Lines are those of the file as it is. */
  diagnostics: PikeDiagnostic[];
  /** How many more there are, when they are too many for one answer. */
  omitted: number;
}

export interface DiagnoseResult {
  diagnostics: PikeDiagnostic[];
  exit_code: number;
  /** Set when the request timed out — caller should surface as diagnostic. */
  timedOut?: boolean;
  /** Pike gave up after its limit of errors: there may be more. */
  truncated?: boolean;
  /** Pike made a program of the source. Not so without an error where a `#require` in it is not met. */
  has_program?: boolean;
  /** Pike was not asked, and why. The list above is empty then, which says nothing about the file. */
  notAsked?: string;
  /** Pike is asked again after this long, although nothing has changed. */
  askAgainInMs?: number;
  /** When it was asked for. */
  strictTypes?: StrictTypesAnswer;
}

export interface AutodocResult {
  xml: string;
  error?: string;
}

/** A member of an object type. `->` does not reach a protected one. */
export interface TypeMember {
  name: string;
  type: string;
  isProtected: boolean;
}

/** What the compiler says about an expression. "No type" is the type `mixed`. */
export type TypeAtResult =
  | {
    status: "typed";
    /** As Pike prints it. */
    type: string;
    /** What `->` reaches on an object, or on the elements of an array; null for any other type. */
    members: TypeMember[] | null;
    /** `members` leaves out some, because there are too many for one answer. */
    truncated?: true;
  }
  /** The first error in the source, which kept the compiler from the expression. */
  | { status: "failed"; message: string; line: number }
  | { status: "timedOut" };

/** What a compile needs to know about a document besides its text. */
export interface CompileEnvironment {
  modulePaths?: string[];
  includePaths?: string[];
  programPaths?: string[];
  /** Workspace dependency files, leaf-first; the worker evicts its module
   *  caches for each and compiles `source` overlays in place of disk. */
  dependencies?: Array<{ file: string; source?: string }>;
}

export interface ResolveResult {
  resolved: boolean;
  name?: string;
  kind?: string;         // "class" | "function" | "module" | "variable"
  source_file?: string;
  source_line?: number;
  methods?: Array<{ name: string; source_file?: string; source_line?: number }>;
  constants?: Array<{ name: string; source_file?: string; source_line?: number }>;
  inherits?: Array<{ name: string; source_file?: string; source_line?: number }>;
  inherited_methods?: string[];
  inherited_constants?: string[];
  error?: string;
}

// ---------------------------------------------------------------------------
// Internal protocol types
// ---------------------------------------------------------------------------

export interface PikeRequest {
  id: number;
  method: string;
  params: Record<string, unknown>;
}

export interface PikeResponse {
  id: number;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

// ---------------------------------------------------------------------------
// PikeUnavailableError
// ---------------------------------------------------------------------------

/**
 * Error thrown when Pike binary is not available.
 * Used for graceful degradation — callers can catch and fall back to
 * tree-sitter-only features without spamming error logs.
 */
export class PikeUnavailableError extends Error {
  readonly name = "PikeUnavailableError";
  constructor(message = "Pike binary not available") {
    super(message);
    this.constructor = PikeUnavailableError;
    Object.setPrototypeOf(this, PikeUnavailableError.prototype);
  }
}

/** The Pike process ended by itself while it had the request. */
export class PikeCrashedError extends Error {}

// ---------------------------------------------------------------------------
// Priority queue types
// ---------------------------------------------------------------------------

import type { CancellationToken } from "vscode-languageserver/node";

export interface QueueItem {
  id: number;
  payload: string;
  resolve: (response: PikeResponse) => void;
  reject: (error: Error) => void;
  queuedAtMs: number;
  /** Read when its turn comes: then a request that nobody needs any more is not sent. */
  token?: Pick<CancellationToken, "isCancellationRequested">;
  /** Priority: lower number = higher priority. Default 0 (highest). */
  priority: number;
}

/** Priority constants for PikeWorker requests.
 *  Lower number = higher priority. Interactive requests (hover, completion)
 *  should be serviced before background work (diagnostics). */
export const PikePriority = {
  /** Interactive: typeAt, autodoc for hover/completion. */
  interactive: 0,
  /** Default: general requests. */
  normal: 1,
  /** Background: diagnostics, indexing. */
  background: 2,
} as const;

/** Clamp a priority number to a valid sub-queue index (0–2). */
export function clampPriority(p: number): 0 | 1 | 2 {
  if (p <= 0) return 0;
  if (p >= 2) return 2;
  return 1;
}

/**
 * True when a rejection is simply "Pike is not installed".
 *
 * That is a supported steady state, not an incident: tree-sitter parsing,
 * symbols, folding and highlighting all work without the binary. The user is
 * told once, at startup. Logging it again on every save turns a known
 * configuration into a stream of warnings, which is what made a Pike-less
 * install look broken.
 */
export function isPikeUnavailable(err: unknown): boolean {
  return err instanceof Error && err.name === "PikeUnavailableError";
}

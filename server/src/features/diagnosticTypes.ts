/**
 * Shared diagnostic types.
 *
 * Extracted from diagnosticManager.ts to keep it under 500 lines.
 */

import type { Diagnostic } from "vscode-languageserver/node";
import type { DiagnoseResult, PikeDiagnostic } from "./pikeWorkerTypes";
import type { ServerCode } from "./diagnosticCodes";

// ---------------------------------------------------------------------------
// Per-file state
// ---------------------------------------------------------------------------

export interface FileDiagnosticState {
  /** Active debounce timer. */
  timer: ReturnType<typeof setTimeout> | null;
  /** Document version when timer was set (for supersession). */
  version: number;
  /** Content hash when timer was set (for cache check). */
  contentHash: string;
  /** The diagnose of this file that runs. There is never a second one: two would share the timer below. */
  running: Promise<void> | null;
  /** What came due during it and is done right after. */
  due: "compile" | "publish" | null;
  /** Staleness timer of the diagnose that runs. */
  staleTimer: ReturnType<typeof setTimeout> | null;
  /** Last published diagnostics (for staleness overlay). */
  lastDiagnostics: Diagnostic[];
  /**
   * URIs already re-diagnosed in the propagation wave that scheduled this
   * diagnose, or null when scheduled by a real edit. Cycle guard: a
   * propagated re-diagnose bypasses the content-hash cache, so an import
   * cycle would otherwise ping-pong forever.
   */
  propagationChain: Set<string> | null;
  /** What the last compile came to, null before the first has ended. */
  outcome: CompilerOutcome | null;
  /** The log says that some names of this file were not looked up. */
  saidLookupLimit: boolean;
}

/** Of a document about which nothing is known yet. */
export function newFileState(): FileDiagnosticState {
  return {
    timer: null,
    version: 0,
    contentHash: "",
    running: null,
    due: null,
    staleTimer: null,
    lastDiagnostics: [],
    propagationChain: null,
    outcome: null,
    saidLookupLimit: false,
  };
}

/**
 * What became of the compile of a document. The published diagnostics alone do
 * not tell a file without mistakes from one that nobody looked at.
 */
export type CompilerOutcome =
  | {
    kind: "compiled";
    /** Pike stopped at its limit of errors: there may be more. */
    truncated: boolean;
    /** Where the messages were taken out, because a name of Roxen is missing there. `file` is an included one. */
    uncheckedLines: Pick<PikeDiagnostic, "file" | "line">[];
  }
  /** Pike compiled nothing and has no error: a `#require` in the file is not met. */
  | { kind: "optedOut" }
  /** Roxen code, which stock Pike cannot compile (ADR 0050). */
  | { kind: "roxen" }
  | { kind: "failed"; reason: string };

const hasError = ({ diagnostics }: DiagnoseResult): boolean => diagnostics.some(({ severity }) => severity === "error");

/** Did the compile fail without a message that says so? The file would look clean. */
export function isSilent(result: DiagnoseResult): boolean {
  return result.exit_code !== 0 && !hasError(result);
}

/** `shown`: what is left of the messages in `result` for the user. */
export function outcomeOf(result: DiagnoseResult, shown: PikeDiagnostic[]): CompilerOutcome {
  if (result.timedOut) return { kind: "failed", reason: "Pike did not finish in time" };
  if (result.notAsked !== undefined) return { kind: "failed", reason: result.notAsked };
  const saysWhy = hasError(result);
  if (isSilent(result)) return { kind: "failed", reason: "Pike gave up without an error message" };
  if (result.has_program === false && !saysWhy) return { kind: "optedOut" };
  // Asked for, and without a word about it in what is published.
  if (result.strictTypes?.state === "skipped") return { kind: "failed", reason: "Pike took too long to compile it a second time for the strict types preview" };
  // One note for each name: a line can have several.
  const lines = new Map(shown.filter(({ code }) => code === ("roxen-name" satisfies ServerCode))
    .map(({ file, line }) => [`${file ?? ""}:${line}`, { file, line }]));
  return { kind: "compiled", truncated: result.truncated === true, uncheckedLines: [...lines.values()] };
}

/** One text of a document on its way through the compiler. */
export interface DiagnosticRun {
  readonly uri: string;
  readonly source: string;
  readonly version: number;
  readonly contentHash: string;
  /** The state of the document when the run began. A document that is closed and opened again has another. */
  readonly state: FileDiagnosticState;
}

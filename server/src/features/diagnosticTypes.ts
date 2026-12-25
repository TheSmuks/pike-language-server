/**
 * Shared diagnostic types.
 *
 * Extracted from diagnosticManager.ts to keep it under 500 lines.
 */

import type { Diagnostic } from "vscode-languageserver/node";
import type { DiagnoseResult } from "./pikeWorkerTypes";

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

/**
 * What became of the compile of a document. The published diagnostics alone do
 * not tell a file without mistakes from one that nobody looked at.
 */
export type CompilerOutcome =
  | { kind: "compiled"; /** Pike stopped at its limit of errors: there may be more. */ truncated: boolean }
  /** Roxen code, which stock Pike cannot compile (ADR 0050). */
  | { kind: "roxen" }
  | { kind: "failed"; reason: string };

export function outcomeOf(result: DiagnoseResult): CompilerOutcome {
  if (result.timedOut) return { kind: "failed", reason: "Pike did not finish in time" };
  if (result.notAsked !== undefined) return { kind: "failed", reason: result.notAsked };
  const saysWhy = result.diagnostics.some(({ severity }) => severity === "error");
  if (result.exit_code !== 0 && !saysWhy) return { kind: "failed", reason: "Pike gave up without an error message" };
  return { kind: "compiled", truncated: result.truncated === true };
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

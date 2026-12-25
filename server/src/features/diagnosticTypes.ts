/**
 * Shared diagnostic types.
 *
 * Extracted from diagnosticManager.ts to keep it under 500 lines.
 */

import type { Diagnostic } from "vscode-languageserver/node";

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
  /** The log says that some names of this file were not looked up. */
  saidLookupLimit: boolean;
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

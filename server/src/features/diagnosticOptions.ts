/** The client's options for diagnostics, at start-up and when its configuration changes. */

import type { DiagnosticManager } from "./diagnosticManager";

export interface DiagnosticOptions {
  diagnosticMode?: string;
  diagnosticDebounceMs?: number;
  maxNumberOfProblems?: number;
  /** Codes and their severities, or "off". Checked by DiagnosticRules. */
  diagnosticSeverity?: unknown;
}

export function applyDiagnosticOptions(manager: DiagnosticManager, options: DiagnosticOptions): void {
  const { diagnosticMode: mode, diagnosticDebounceMs, maxNumberOfProblems, diagnosticSeverity } = options;
  if (mode === "realtime" || mode === "saveOnly" || mode === "off") manager.setDiagnosticMode(mode);
  if (diagnosticDebounceMs && diagnosticDebounceMs > 0) manager.setDebounceMs(diagnosticDebounceMs);
  if (maxNumberOfProblems && maxNumberOfProblems > 0) manager.setPublishing({ maxProblems: maxNumberOfProblems });
  if (diagnosticSeverity !== undefined) manager.configureRules(diagnosticSeverity);
}

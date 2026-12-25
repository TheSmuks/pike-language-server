/**
 * The severity each code has for this user (ADR 0054): the setting
 * `diagnosticSeverity` maps a code to a severity, or to "off".
 */

import { DiagnosticSeverity, type Connection, type Diagnostic } from "vscode-languageserver/node";
import { DIAGNOSTIC_CODES } from "./diagnosticCodes";
import { logWarn } from "../util/errorLog";

const SEVERITIES: Readonly<Record<string, DiagnosticSeverity | null>> = {
  off: null,
  hint: DiagnosticSeverity.Hint,
  information: DiagnosticSeverity.Information,
  warning: DiagnosticSeverity.Warning,
  error: DiagnosticSeverity.Error,
};
export const SEVERITY_NAMES: readonly string[] = Object.keys(SEVERITIES);

/** Mistakes of a setting that are remembered as said. */
const WARNED_MAX = 100;

export class DiagnosticRules {
  /** Bounded by DIAGNOSTIC_CODES: another code is not taken. */
  private readonly severities = new Map<string, DiagnosticSeverity | null>();
  private raw = "{}";
  /** Said once, and not again when another code of the setting changes. */
  private warned: string[] = [];

  constructor(private readonly connection: Connection) {}

  /** Take the user's setting. Returns whether it is another one than before. */
  configure(setting: unknown): boolean {
    const raw = JSON.stringify(setting ?? {});
    if (raw === this.raw) return false;
    this.raw = raw;
    this.severities.clear();
    if (typeof setting !== "object" || setting === null || Array.isArray(setting)) {
      this.warn(`diagnosticSeverity must map codes to severities, not be ${raw}`);
      return true;
    }
    for (const [code, name] of Object.entries(setting)) {
      const severity = typeof name === "string" && Object.hasOwn(SEVERITIES, name) ? SEVERITIES[name] : undefined;
      if (!DIAGNOSTIC_CODES.includes(code)) this.warn(`diagnosticSeverity: there is no code "${code}"`);
      else if (severity === undefined) this.warn(`diagnosticSeverity: "${code}" must be one of ${SEVERITY_NAMES.join(", ")}`);
      else this.severities.set(code, severity);
    }
    return true;
  }

  /** The diagnostics that are on, each with its severity. */
  apply(diagnostics: Diagnostic[]): Diagnostic[] {
    if (this.severities.size === 0) return diagnostics;
    return diagnostics.flatMap(diagnostic => {
      const severity = this.severities.get(String(diagnostic.code));
      if (severity === null) return [];
      return [severity === undefined ? diagnostic : { ...diagnostic, severity }];
    });
  }

  private warn(message: string): void {
    if (this.warned.includes(message)) return;
    this.warned = [...this.warned.slice(1 - WARNED_MAX), message];
    logWarn(this.connection, message);
  }
}

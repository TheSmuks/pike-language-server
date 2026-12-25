/**
 * The severity each code has for this user (ADR 0054): the setting
 * `diagnosticSeverity` maps a code to a severity, or to "off".
 */

import { DiagnosticSeverity, type Connection } from "vscode-languageserver/node";
import { DIAGNOSTIC_CODES } from "./diagnosticCodes";
import { changeMessages, type Finding } from "./diagnosticFindings";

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

  /** The messages that are on, each with the severity of its code. */
  apply(findings: Finding[]): Finding[] {
    if (this.severities.size === 0) return findings;
    return changeMessages(findings, message => {
      const severity = this.severities.get(String(message.code));
      if (severity === null) return null;
      return severity === undefined ? message : { ...message, severity };
    });
  }

  private warn(message: string): void {
    if (this.warned.includes(message)) return;
    this.warned = [...this.warned.slice(1 - WARNED_MAX), message];
    // As every mistake in the settings (applySettings.ts): `pike/log` is shown by VS Code only.
    this.connection.console.warn(`Pike settings: ${message}`);
  }
}

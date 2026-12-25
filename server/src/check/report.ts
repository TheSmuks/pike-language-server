/** What a check found, as text and as JSON. SARIF is in sarif.ts. */

import { isAbsolute, relative, sep } from "node:path";
import { DiagnosticSeverity, type Diagnostic } from "vscode-languageserver-types";
import { uriToPath } from "../util/uri";
import type { CheckedFile } from "./session";

export interface Report {
  /** The paths in a report start here: where the command runs, which is where its reader stands. */
  cwd: string;
  root: string;
  serverVersion: string;
  pikeVersion: string;
  files: CheckedFile[];
  exitStatus: number;
}

const SEVERITY_NAMES = { 1: "error", 2: "warning", 3: "information", 4: "hint" } as const;
export type SeverityName = (typeof SEVERITY_NAMES)[DiagnosticSeverity];

export function severityName({ severity }: Diagnostic): SeverityName {
  return SEVERITY_NAMES[severity ?? DiagnosticSeverity.Error];
}

/** LSP allows markup in a message; the server sends text. */
export function messageText({ message }: Diagnostic): string {
  return typeof message === "string" ? message : message.value;
}

/** Relative with forward slashes, or absolute for a file on another drive. */
export function shownPath(path: string, cwd: string): string {
  const shown = relative(cwd, path);
  return isAbsolute(shown) ? path : shown.split(sep).join("/");
}

/** `file:line:column: severity: message [code]`, as compilers print it. What belongs to it is indented. */
export function asText({ files, cwd }: Report): string {
  const lines: string[] = [];
  for (const { path, diagnostics } of files) {
    const file = shownPath(path, cwd);
    for (const diagnostic of [...diagnostics].sort(byPlace)) {
      const { start } = diagnostic.range;
      const [first, ...rest] = messageText(diagnostic).trimEnd().split("\n");
      const place = `${file}:${start.line + 1}:${start.character + 1}`;
      lines.push(`${place}: ${severityName(diagnostic)}: ${first} [${diagnostic.code}]`, ...rest.map((line) => `    ${line}`));
      for (const { location, message } of diagnostic.relatedInformation ?? []) {
        const at = location.range.start;
        lines.push(`    ${shownPath(uriToPath(location.uri), cwd)}:${at.line + 1}:${at.character + 1}: ${message.trimEnd().replaceAll("\n", " ")}`);
      }
    }
  }
  return lines.map((line) => `${line}\n`).join("");
}

function byPlace(a: Diagnostic, b: Diagnostic): number {
  return a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character;
}

export type Counts = Record<SeverityName, number>;

export function countBySeverity(files: CheckedFile[]): Counts {
  const counts: Counts = { error: 0, warning: 0, information: 0, hint: 0 };
  for (const diagnostic of files.flatMap(({ diagnostics }) => diagnostics)) counts[severityName(diagnostic)]++;
  return counts;
}

/** The diagnostics are those of LSP, unchanged: lines and columns count from 0, a severity is a number. */
export function asJson({ files, cwd, root, serverVersion, pikeVersion, exitStatus }: Report): string {
  const summary = {
    files: files.length,
    notChecked: files.filter(({ notChecked }) => notChecked !== undefined).length,
    ...countBySeverity(files),
  };
  const shown = files.map(({ path, uri, diagnostics, notChecked }) => ({
    path: shownPath(path, cwd), uri, diagnostics, ...(notChecked && { notChecked: notChecked.reason }),
  }));
  return `${JSON.stringify({ version: 1, serverVersion, pikeVersion, root, exitStatus, summary, files: shown }, null, 1)}\n`;
}

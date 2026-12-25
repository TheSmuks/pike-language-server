/** What a check found, as text and as JSON. SARIF is in sarif.ts. */

import { isAbsolute, relative, sep } from "node:path";
import { DiagnosticSeverity, type Diagnostic } from "vscode-languageserver-types";
import type { ServerCode } from "../features/diagnosticCodes";
import { PREVIEW_SOURCE } from "../features/diagnosticFindings";
import { uriToPath } from "../util/uri";
import type { NotChecked } from "./notChecked";
import type { CheckedFile } from "./session";

export interface Report {
  /** The paths in a report start here: where the command runs, which is where its reader stands. */
  cwd: string;
  root: string;
  serverVersion: string;
  pikeVersion: string;
  /** Those that were opened. */
  files: CheckedFile[];
  /** All that was not checked, or not whole: some of `files`, and what the folders had besides. `isFailure`: for that the status is 2. */
  notChecked: (NotChecked & { isFailure: boolean })[];
  exitStatus: number;
}

export const SEVERITY_NAMES = { 1: "error", 2: "warning", 3: "information", 4: "hint" } as const;
export type SeverityName = (typeof SEVERITY_NAMES)[DiagnosticSeverity];

export function severityName({ severity }: Diagnostic): SeverityName {
  return SEVERITY_NAMES[severity ?? DiagnosticSeverity.Error];
}

/** How many problems of a file were found and are not in its list. */
export function hiddenIn({ diagnostics, found }: CheckedFile): number {
  // The notice that says so is in the list and was not found in the file. The
  // preview's own was: it stands for what Pike's answer had no room for.
  const isAdded = ({ code, source }: Diagnostic): boolean => code === ("too-many-problems" satisfies ServerCode) && source !== PREVIEW_SOURCE;
  return found.length - diagnostics.filter((diagnostic) => !isAdded(diagnostic)).length;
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
export function asText(report: Report): string {
  const { files, cwd } = report;
  const lines: string[] = [];
  for (const checked of files) {
    const file = shownPath(checked.path, cwd);
    for (const diagnostic of [...checked.diagnostics].sort(byPlace)) {
      const { start } = diagnostic.range;
      const [first, ...rest] = messageText(diagnostic).trimEnd().split("\n");
      const place = `${file}:${start.line + 1}:${start.character + 1}`;
      lines.push(`${place}: ${severityName(diagnostic)}: ${first} [${diagnostic.code}]`, ...rest.map((line) => `    ${line}`));
      for (const { location, message } of diagnostic.relatedInformation ?? []) {
        const at = location.range.start;
        lines.push(`    ${shownPath(uriToPath(location.uri), cwd)}:${at.line + 1}:${at.character + 1}: ${message.trimEnd().replaceAll("\n", " ")}`);
      }
    }
    if (hiddenIn(checked) > 0) lines.push(`${file}: ${hiddenIn(checked)} more problems are not shown`);
  }
  lines.push(...notCheckedLines(report));
  return lines.map((line) => `${line}\n`).join("");
}

export function notCheckedLines({ notChecked, cwd }: Report): string[] {
  return notChecked.map(({ path, reason }) => `${shownPath(path, cwd)}: not checked: ${reason}`);
}

function byPlace(a: Diagnostic, b: Diagnostic): number {
  return a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character;
}

export type Counts = Record<SeverityName, number>;

export function countBySeverity(files: CheckedFile[]): Counts {
  const counts: Counts = { error: 0, warning: 0, information: 0, hint: 0 };
  for (const severity of files.flatMap(({ found }) => found)) counts[SEVERITY_NAMES[severity]]++;
  return counts;
}

/** The diagnostics are those of LSP, unchanged: lines and columns count from 0, a severity is a number. */
export function asJson({ files, notChecked, cwd, root, serverVersion, pikeVersion, exitStatus }: Report): string {
  const summary = {
    files: files.length,
    checked: files.filter((file) => file.notChecked === undefined).length,
    notChecked: notChecked.length,
    ...countBySeverity(files),
  };
  const document = {
    version: 1, serverVersion, pikeVersion, root, exitStatus, summary,
    notChecked: notChecked.map((entry) => ({ ...entry, path: shownPath(entry.path, cwd) })),
    files: files.map((file) => ({
      path: shownPath(file.path, cwd), uri: file.uri, diagnostics: file.diagnostics,
      ...(hiddenIn(file) > 0 && { hidden: hiddenIn(file) }),
    })),
  };
  return `${JSON.stringify(document, null, 1)}\n`;
}

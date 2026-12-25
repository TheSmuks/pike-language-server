/**
 * What Pike would say if the file had `#pragma strict_types` (ADR 0061).
 *
 * The compiler's answer about a file without the pragma holds what the pragma
 * would add. It is shown beside the diagnostics, marked as a preview in the
 * text and the source, and never in place of one: the file is not wrong today.
 */

import { DiagnosticSeverity, type CodeAction, type Diagnostic } from "vscode-languageserver/node";
import type { TextDocument } from "vscode-languageserver-textdocument";
import { mergeDiagnostics, computeContentHash } from "./diagnosticUtils";
import { PREVIEW_SOURCE, type Finding } from "./diagnosticFindings";
import type { ServerCode } from "./diagnosticCodes";
import type { PikeDiagnostic } from "./pikeWorkerTypes";
import type { PikeCacheEntry } from "./diagnosticManagerTypes";

export type StrictTypesPreview = "off" | "hint" | "warning";

/** What Pike has said about a text. */
export type CompilerAnswer = Pick<PikeCacheEntry, "diagnostics" | "strictTypes">;

/** In the text too, because some editors show nothing else. */
export const PREVIEW_START = "With strict_types: ";

const SEVERITY = { hint: DiagnosticSeverity.Hint, warning: DiagnosticSeverity.Warning } as const;

type MergeArguments = Parameters<typeof mergeDiagnostics>;

/**
 * The diagnostics of a document, then the preview. They are placed and joined
 * apart, so that the first are the same with the preview and without. Only a
 * lint finding goes when the preview has the same in the same place, as it does
 * when the compiler has it.
 */
export function mergeWithPreview(
  level: StrictTypesPreview, answer: CompilerAnswer | undefined, parseDiags: Diagnostic[],
  ...[tree, lintDiags, lines, path, uri]: MergeArguments extends [unknown, unknown, ...infer Rest] ? Rest : never
): Finding[] {
  const { diagnostics, omitted } = level !== "off" && answer?.strictTypes || { diagnostics: [], omitted: 0 };
  const added = diagnostics.filter(one => !isRepeated(one, answer?.diagnostics ?? []));
  const found = added.length === 0 ? [] : mergeDiagnostics([], added, tree, [], lines, path, uri);
  // First, where the cap of a file does not reach it.
  const previews = level === "off" ? []
    : [...omitted > 0 ? [omittedNotice(omitted)] : [], ...found].map(finding => asPreview(finding, SEVERITY[level]));
  const place = ({ code, range: { start } }: Diagnostic): string => `${code}:${start.line}:${start.character}`;
  const previewed = new Set(previews.map(place));
  const lint = lintDiags?.filter(finding => !previewed.has(place(finding)));
  return [...mergeDiagnostics(parseDiags, answer?.diagnostics ?? [], tree, lint, lines, path, uri), ...previews];
}

/** Pike says this for each step of comparing a type, and takes more steps with the pragma: what is there already says it. */
const TYPE_STEP = /^Using deprecated .+ value\.$/s;

function isRepeated({ message, line, file }: PikeDiagnostic, known: PikeDiagnostic[]): boolean {
  return TYPE_STEP.test(message) && known.some(other => other.message === message && other.line === line && other.file === file);
}

function omittedNotice(omitted: number): Finding {
  const start = { line: 0, character: 0 };
  return {
    range: { start, end: start }, code: "too-many-problems" satisfies ServerCode,
    message: `Pike has ${omitted} more messages than fit here.`,
  };
}

function asPreview({ followUps, ...finding }: Finding, severity: DiagnosticSeverity): Finding {
  const text = typeof finding.message === "string" ? finding.message : finding.message.value;
  return {
    ...finding, severity, source: PREVIEW_SOURCE, message: PREVIEW_START + text,
    ...(followUps ? { followUps: followUps.map(followUp => asPreview(followUp, severity)) } : {}),
  };
}

// ---------------------------------------------------------------------------
// Inserting the pragma
// ---------------------------------------------------------------------------

export const INSERT_PRAGMA_KIND = "source.insertStrictTypes";

/** What has to stay in front: `#!` for the system, the others because Pike's own files have them first. */
const FIRST_LINES = /^#(?:!.*|[ \t]*(?:charset|pike)[ \t][^\\]*)$/;

/**
 * The action that inserts the pragma, when Pike has said that it changes
 * nothing. Beside an error Pike keeps its warnings to itself, so then, as while
 * a line is not checked, its silence says nothing.
 */
export function insertPragmaAction(document: TextDocument, entry: PikeCacheEntry | undefined): CodeAction | null {
  const text = document.getText();
  if (entry?.strictTypes?.state !== "compiled" || entry.contentHash !== computeContentHash(text)) return null;
  if (entry.strictTypes.diagnostics.length > 0 || entry.strictTypes.omitted > 0 || entry.diagnostics.some(({ severity }) => severity !== "warning")) return null;
  const lines = text.split(/\r?\n/);
  const line = lines.findIndex(candidate => !FIRST_LINES.test(candidate));
  // Every line is such a line: there is nothing to check.
  if (line < 0) return null;
  const at = { line, character: 0 };
  const newText = `#pragma strict_types${/\r?\n/.exec(text)?.[0] ?? "\n"}`;
  return {
    title: "Insert #pragma strict_types",
    kind: INSERT_PRAGMA_KIND,
    edit: { changes: { [document.uri]: [{ range: { start: at, end: at }, newText }] } },
  };
}

/**
 * Diagnostic merge utilities — pure functions for combining diagnostic sources.
 *
 * Extracted from diagnosticManager.ts to keep it under 500 lines.
 * Re-exported by diagnosticManager.ts so existing imports continue to work.
 */

import { createHash } from "node:crypto";
import {
  type Range,
  Diagnostic,
  DiagnosticRelatedInformation,
  DiagnosticSeverity,
  DiagnosticTag,
} from "vscode-languageserver/node";

/**
 * Build a notice shown when a file has more diagnostics than the configured
 * cap, so the user knows results were truncated rather than clean. Placed at
 * the top of the document; one slot is reserved for it within maxProblems.
 */
export function buildTruncationNotice(total: number, maxProblems: number): Diagnostic {
  const shown = maxProblems - 1;
  const hidden = total - shown;
  return {
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
    severity: DiagnosticSeverity.Information,
    source: "pike",
    code: "too-many-problems" satisfies ServerCode,
    message: `Showing first ${shown} of ${total} problems (${hidden} more hidden). Raise "pike.languageServer.maxNumberOfProblems" to see them all.`,
  };
}

/** Bound on fade-only hints per file; the largest Roxen 6.1 file has about 380. */
const HINTS_MAX = 1000;

/**
 * Cap a file's diagnostics at `maxProblems`, most severe first.
 *
 * Diagnostics arrive with parse errors and lint ahead of compiler errors, so
 * cutting by position dropped real errors in favour of lint. Hints get their
 * own bound: an editor does not list them as problems, so they must neither use
 * up the cap nor make a clean file say "Showing first 99 of 300 problems".
 */
export function capDiagnostics(diagnostics: Diagnostic[], maxProblems: number): Diagnostic[] {
  const isHint = (d: Diagnostic): boolean => d.severity === DiagnosticSeverity.Hint;
  const hints = diagnostics.filter(isHint).slice(0, HINTS_MAX);
  let problems = diagnostics.filter((d) => !isHint(d));
  if (problems.length > maxProblems) {
    const total = problems.length;
    const rank = (d: Diagnostic): number => d.severity ?? DiagnosticSeverity.Error;
    // Keep room for the notice so the total stays within maxProblems.
    problems = problems.sort((a, b) => rank(a) - rank(b)).slice(0, Math.max(0, maxProblems - 1));
    problems.push(buildTruncationNotice(total, maxProblems));
  }
  return [...problems, ...hints];
}

/** What decides how diagnostics reach the client. */
export interface PublishOptions {
  maxProblems: number;
  /** The client shows `relatedInformation`. */
  relatedInformation: boolean;
  /** The severities the user has set. */
  rules: DiagnosticRules;
}

/** What a client gets: what the user has on, at most `maxProblems`, each with the page of its code. */
export function publishable(diagnostics: Diagnostic[], options: PublishOptions): Diagnostic[] {
  const { rules } = options;
  const shown = options.relatedInformation ? diagnostics : diagnostics.map(relatedAsText);
  // Again after the cap, which adds a notice with a code of its own.
  return rules.apply(capDiagnostics(rules.apply(shown), options.maxProblems)).map(withPage);
}

/** Placeholder shown while a slow diagnose is still running. */
export function buildStaleDiagnostic(): Diagnostic {
  return {
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
    severity: DiagnosticSeverity.Information,
    source: "pike-lsp",
    code: "diagnostics-pending" satisfies ServerCode,
    message: "Diagnostics are being updated…",
  };
}

/** Shown when the Pike worker timed out compiling the file. */
export function buildTimeoutDiagnostic(): Diagnostic {
  return {
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
    severity: DiagnosticSeverity.Warning,
    source: "pike-lsp",
    code: "compile-timeout" satisfies ServerCode,
    message: "Compilation timed out, will retry on next save.",
  };
}

import type { PikeDiagnostic } from "./pikeWorker";
import { foldFollowUps, openingBrace, pikeMessageText, relatedAsText } from "./diagnosticFolding";
import { compilerCode, withPage, type ServerCode } from "./diagnosticCodes";
import { compilerRange, unusedNameRange } from "./diagnosticRanges";
import { CODE_DEPRECATED } from "./lintRules/deprecatedUses";
import type { DiagnosticRules } from "./diagnosticRules";
import type { Tree } from "../parser";

// ---------------------------------------------------------------------------
// mergeDiagnostics
// ---------------------------------------------------------------------------

/**
 * Merge parse diagnostics with Pike compilation diagnostics.
 *
 * Pike diagnostics report only line numbers (no column data). When a parsed
 * tree is available, lineToColumn uses it to find the first meaningful
 * token on the diagnostic line, providing column-level precision.
 *
 * Deduplication: Parse diagnostics on lines that have Pike diagnostics are
 * suppressed. Pike diagnostics are more semantically accurate.
 *
 * Every diagnostic has the code of its message family (diagnosticCodes.ts).
 */
export function mergeDiagnostics(
  parseDiags: Diagnostic[],
  pikeDiags: PikeDiagnostic[],
  tree?: Tree,
  lintDiags?: Diagnostic[],
  lines?: string[],
  /** Path of the document being compiled — lets a diagnostic raised inside an
   *  #include'd file be told apart from one raised here. */
  documentPath?: string,
  documentUri = "",
): Diagnostic[] {
  // Build set of line numbers that have Pike diagnostics.
  // Parse diagnostics on these lines will be suppressed (Pike is more precise).
  const pikeLines = new Set<number>();
  for (const pd of pikeDiags) {
    // A note that the line is not checked says nothing about its syntax.
    if (pd.severity === "information") continue;
    pikeLines.add(pd.line - 1); // Pike 1-based → LSP 0-based
  }

  // Filter parse diagnostics: suppress if the same line has a Pike diagnostic.
  const suppressedParseDiags = parseDiags.filter((diag) => {
    return !pikeLines.has(diag.range.start.line);
  });

  const taken = new Set<number>();
  const compilerDiags = withoutRepeats(foldFollowUps(pikeDiags).map(pd => {
    const diagnostic = buildPikeDiagnostic(pd, taken, tree, lines, documentPath);
    return pd.related ? { ...diagnostic, relatedInformation: relatedTo(pd, diagnostic, lines, documentUri) } : diagnostic;
  }));
  const { lint, compiler } = joinDeprecations(lintDiags ?? [], compilerDiags, documentUri);
  return [...suppressedParseDiags, ...withoutCompilerFindings(lint, compiler), ...compiler];
}

/**
 * Pike says that a line uses something deprecated, the lint rule says which
 * names do. When both speak of a line, each name is a warning of Pike and the
 * first one holds Pike's words.
 * ponytail: a second deprecated use on that line that the server cannot resolve is
 * not marked; Pike repeats itself too often to count its messages.
 */
function joinDeprecations(
  lintDiags: Diagnostic[], compilerDiags: Diagnostic[], uri: string,
): { lint: Diagnostic[]; compiler: Diagnostic[] } {
  const isDeprecation = ({ code }: Diagnostic): boolean => code === CODE_DEPRECATED;
  const said = new Map(compilerDiags.filter(isDeprecation).map(diag => [diag.range.start.line, diag]));
  const isSaid = (diag: Diagnostic): boolean => isDeprecation(diag) && said.has(diag.range.start.line);
  const named = new Set<number>();
  const uses = lintDiags.filter(isSaid).map(({ range, message, tags }): Diagnostic => {
    const { line } = range.start;
    const { message: words, relatedInformation = [], ...warning } = said.get(line)!;
    if (named.has(line)) return { ...warning, range, message, tags };
    named.add(line);
    const text = typeof words === "string" ? words : words.value;
    return { ...warning, range, message, tags, relatedInformation: [{ location: { uri, range }, message: text }, ...relatedInformation] };
  });
  return {
    lint: lintDiags.filter(diag => !isSaid(diag)),
    compiler: [...compilerDiags.filter(diag => !isDeprecation(diag) || !named.has(diag.range.start.line)), ...uses],
  };
}

/** Pike checks some expressions twice and says the same about the same place again. */
function withoutRepeats(diagnostics: Diagnostic[]): Diagnostic[] {
  const seen = new Set<string>();
  return diagnostics.filter(({ message, range }) => {
    const key = JSON.stringify([message, range]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The rest of what Pike said about a mistake. All of it is about the same place, except for the brace a block opens with. */
function relatedTo(pd: PikeDiagnostic, { range }: Diagnostic, lines: string[] | undefined, uri: string): DiagnosticRelatedInformation[] {
  let braces = 0;
  return (pd.related ?? []).map(({ message, file }) => {
    const brace = OPENING_BRACE.test(message) && file === undefined && lines ? openingBrace(lines, pd.line, braces++) : null;
    return { location: { uri, range: brace ?? range }, message };
  });
}

const OPENING_BRACE = /^Opening '\{' was here\.$/;

/**
 * The lint findings the compiler does not make itself. A finding goes when
 * Pike reports the same thing in the same place, or an error on its line: the
 * line may then mean something else than the lint rule read.
 */
function withoutCompilerFindings(lintDiags: Diagnostic[], compilerDiags: Diagnostic[]): Diagnostic[] {
  const place = ({ code, range: { start } }: Diagnostic): string => `${code}:${start.line}:${start.character}`;
  const found = new Set(compilerDiags.map(place));
  const errorLines = new Set(compilerDiags
    .filter(({ severity }) => severity === DiagnosticSeverity.Error)
    .map(({ range }) => range.start.line));
  return lintDiags.filter(diag => !found.has(place(diag)) && !errorLines.has(diag.range.start.line));
}

/**
 * Was this raised in a file other than the one being compiled?
 *
 * Unknown filenames count as local: the compiler omits `file` for most
 * diagnostics, and treating those as foreign would move every ordinary error
 * to the top of the document.
 */
function isForeignDiagnostic(pd: PikeDiagnostic, documentPath?: string): boolean {
  if (!pd.file || !documentPath) return false;
  return baseName(pd.file) !== baseName(documentPath);
}

/**
 * Re-anchor a diagnostic from an included file onto the include directive,
 * naming the real origin in the message so the user can find it.
 */
function foreignDiagnostic(pd: PikeDiagnostic, lines: string[]): Diagnostic {
  const line = includeDirectiveLine(lines, pd.file!);
  const text = lines[line] ?? "";
  return {
    range: {
      start: { line, character: 0 },
      end: { line, character: text.length },
    },
    ...severityAndSource(pd),
    message: `${baseName(pd.file!)}:${pd.line}: ${pd.message}`,
    code: codeOf(pd),
  };
}

/** Base name of a path, for comparing a compiler filename with a document. */
function baseName(path: string): string {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return cut >= 0 ? path.slice(cut + 1) : path;
}

/**
 * Where to put a diagnostic the compiler raised in a DIFFERENT file.
 *
 * Its line number belongs to that file, so publishing it at the same line of
 * the open document points at unrelated code — and at nothing at all when the
 * open document is shorter, which is how ranges past the end of the file got
 * out. The honest place is the `#include` directive that pulled the file in;
 * failing that, the top of the document.
 */
function includeDirectiveLine(lines: string[], file: string): number {
  const target = baseName(file);
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i];
    if (!text.includes("#include")) continue;
    if (text.includes(target)) return i;
  }
  return 0;
}

/** The server gives its own notes a code; Pike gives its messages none. */
function codeOf(pd: PikeDiagnostic): string {
  return pd.code ?? compilerCode(pd.message, pd.severity);
}

/** A note comes from the server, everything else from Pike. */
function severityAndSource(pd: PikeDiagnostic): Pick<Diagnostic, "severity" | "source"> {
  if (pd.severity === "information") return { severity: DiagnosticSeverity.Information, source: "pike-lsp" };
  return { severity: pd.severity === "error" ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning, source: "pike" };
}

const UNUSED_CODES = new Set(["unused-local", "unused-private"]);

/** When Pike's line has several candidates, the range covers them all, and not all are deprecated. */
function isOneName({ start, end }: Range, lines: string[] = []): boolean {
  return /^\w+$/.test((lines[start.line] ?? "").slice(start.character, start.line === end.line ? end.character : undefined));
}

/** Build one LSP Diagnostic from a raw Pike compiler diagnostic. */
function buildPikeDiagnostic(
  pd: PikeDiagnostic,
  taken: Set<number>,
  tree?: Tree,
  lines?: string[],
  documentPath?: string,
): Diagnostic {
  const foreign = isForeignDiagnostic(pd, documentPath);
  if (foreign && lines) return foreignDiagnostic(pd, lines);

  // Pike: 1-based → LSP: 0-based, clamped into the document. A line past the
  // end produces a range no client can render.
  const lastLine = lines && lines.length > 0 ? lines.length - 1 : Number.MAX_SAFE_INTEGER;
  const line = Math.min(Math.max(0, pd.line - 1), lastLine);
  const code = codeOf(pd);
  const range = tree && lines
    ? unusedNameRange(tree, lines, pd, taken) ?? compilerRange(tree, lines, pd, code)
    : { start: { line, character: 0 }, end: { line, character: 0 } };
  return {
    range,
    ...severityAndSource(pd),
    message: pikeMessageText(pd),
    code,
    // Editors fade the name, or strike it through.
    ...(UNUSED_CODES.has(code) ? { tags: [DiagnosticTag.Unnecessary] } : {}),
    ...(code === CODE_DEPRECATED && isOneName(range, lines) ? { tags: [DiagnosticTag.Deprecated] } : {}),
  };
}

// ---------------------------------------------------------------------------
// computeContentHash
// ---------------------------------------------------------------------------

/** Hash that tells one version of a document from another. Not for security. */
export function computeContentHash(source: string): string {
  // Native on purpose: hashing in BigInt arithmetic took ~50 ms per keystroke
  // on a 500 KB file.
  return createHash("sha1").update(source).digest("base64url");
}

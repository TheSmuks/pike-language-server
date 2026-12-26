/**
 * Diagnostic merge utilities — pure functions for combining diagnostic sources.
 *
 * Extracted from diagnosticManager.ts to keep it under 500 lines.
 * Re-exported by diagnosticManager.ts so existing imports continue to work.
 */

import { createHash } from "node:crypto";
import {
  Diagnostic,
  DiagnosticSeverity,
  DiagnosticTag,
  type Range,
} from "vscode-languageserver/node";

/**
 * Build a notice shown when a file has more diagnostics than the configured
 * cap, so the user knows results were truncated rather than clean. Placed at
 * the top of the document; one slot is reserved for it within maxProblems.
 */
export function buildTruncationNotice(total: number, maxProblems: number, what = "problems"): Diagnostic {
  const shown = maxProblems - 1;
  const hidden = total - shown;
  return {
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
    severity: DiagnosticSeverity.Information,
    source: "pike",
    code: "too-many-problems" satisfies ServerCode,
    message: `Showing first ${shown} of ${total} ${what} (${hidden} more hidden). Raise "pike.languageServer.maxNumberOfProblems" to see them all.`,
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
export function capDiagnostics(diagnostics: Diagnostic[], maxProblems: number, what?: string): Diagnostic[] {
  const isHint = (d: Diagnostic): boolean => d.severity === DiagnosticSeverity.Hint;
  const hints = diagnostics.filter(isHint).slice(0, HINTS_MAX);
  let problems = diagnostics.filter((d) => !isHint(d));
  if (problems.length > maxProblems) {
    const total = problems.length;
    const rank = (d: Diagnostic): number => d.severity ?? DiagnosticSeverity.Error;
    // Keep room for the notice so the total stays within maxProblems.
    problems = problems.sort((a, b) => rank(a) - rank(b)).slice(0, Math.max(0, maxProblems - 1));
    problems.push(buildTruncationNotice(total, maxProblems, what));
  }
  return [...problems, ...hints];
}

/** What decides how diagnostics reach the client. */
export interface PublishOptions {
  maxProblems: number;
  /** What the client said it can do with diagnostics. */
  client: Pick<ClientFeatures, "diagnosticRelatedInformation" | "diagnosticCodeDescription" | "diagnosticTags">;
  /** The severities the user has set. */
  rules: DiagnosticRules;
  /** Gets each list as it is before the cap. */
  onFound?: (uri: string, found: Finding[]) => void;
}

/** What a client gets: what the user has on, at most `maxProblems`, each with the fields the client said it knows. */
export function publishable(uri: string, findings: Finding[], { maxProblems, client, rules, onFound }: PublishOptions): Diagnostic[] {
  const isPreview = ({ source }: Finding): boolean => source === PREVIEW_SOURCE;
  const found = rules.apply(findings);
  onFound?.(uri, found);
  // The preview has a cap of its own: a long one must not push a real problem out.
  const capped = [
    ...capDiagnostics(found.filter(finding => !isPreview(finding)), maxProblems),
    ...capDiagnostics(found.filter(isPreview), maxProblems, "strict_types messages"),
  ];
  // Again after the cap, which adds a notice with a code of its own.
  return rules.apply(capped).map(finding => {
    const whole = withFollowUps(finding, uri);
    const { tags, ...diagnostic } = client.diagnosticRelatedInformation ? whole : relatedAsText(whole, uri);
    const shown = tags?.filter(tag => client.diagnosticTags.has(tag)) ?? [];
    return {
      ...(client.diagnosticCodeDescription ? withPage(diagnostic) : diagnostic),
      ...(shown.length > 0 ? { tags: shown } : {}),
    };
  });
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

/** Shown when Pike has said nothing about the text, for a reason that is no mistake in it. */
export function buildUncompiledDiagnostic(reason: string): Diagnostic {
  return {
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
    severity: DiagnosticSeverity.Warning,
    source: "pike-lsp",
    code: "file-not-compiled" satisfies ServerCode,
    message: reason,
  };
}

/** Shown when the parser has no tree of the file. `error` is what it threw. */
export function buildUnparsedDiagnostic(error: unknown): Diagnostic {
  return {
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
    severity: DiagnosticSeverity.Warning,
    source: "pike-lsp",
    code: "file-not-parsed" satisfies ServerCode,
    message: error instanceof UnreadableText ? error.message : "The parser failed on this file, so the server has no answers for it.",
  };
}

import type { PikeDiagnostic } from "./pikeWorker";
import type { ClientFeatures } from "../clientFeatures";
import { CandidateFinder } from "./diagnosticCandidates";
import { foldMessages } from "./diagnosticFolding";
import { MessagePlaces } from "./diagnosticPlacing";
import { MacroUses } from "./macroUses";
import { foldDeprecated, nameDeprecated } from "./deprecatedMessages";
import { CODE_DEPRECATED } from "./lintRules/deprecatedUses";
import { joinFollowUps, messageElsewhere, pikeMessageText, PREVIEW_SOURCE, relatedAsText, RelatedLines, withFollowUps, type Finding } from "./diagnosticFindings";
import { compilerCode, withPage, type ServerCode } from "./diagnosticCodes";
import type { DiagnosticRules } from "./diagnosticRules";
import { UnreadableText, type Tree } from "../parser";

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
  lintDiags?: Finding[],
  lines?: string[],
  /** Path of the document being compiled — lets a diagnostic raised inside an
   *  #include'd file be told apart from one raised here. */
  documentPath?: string,
  documentUri = "",
): Finding[] {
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

  const relatedLines = new RelatedLines(documentUri, lines);
  const macros = new MacroUses(lines ?? []);
  const folding = foldMessages(pikeDiags, tree, macros);
  const finder = tree && lines ? new CandidateFinder(tree, lines) : null;
  if (tree && finder) foldDeprecated(pikeDiags, folding, tree, finder, macros, lintDiags ?? []);
  const ranges = tree && lines && finder
    ? new MessagePlaces(tree, lines, pikeDiags.map(diagnostic => ({ diagnostic, code: codeOf(diagnostic) })), folding, macros, finder).ranges()
    : pikeDiags.map(({ line }) => startOfLine(line - 1, lines));
  const compilerDiags = pikeDiags.map((pd, i) => {
    const diagnostic = buildPikeDiagnostic(pd, ranges[i], lines, documentPath);
    if (diagnostic.code === CODE_DEPRECATED && folding.names.has(i)) return nameDeprecated(diagnostic, lintDiags ?? [], documentUri);
    return relatedLines.addTo(diagnostic, pd);
  });
  return [
    ...suppressedParseDiags, ...withoutCompilerFindings(lintDiags ?? [], compilerDiags),
    ...joinFollowUps(compilerDiags, folding.heads),
  ];
}

/** In the document: a line past the end gives a range that no client can show. */
function startOfLine(line: number, lines?: string[]): Range {
  const start = { line: Math.min(Math.max(0, line), lines?.length ? lines.length - 1 : Infinity), character: 0 };
  return { start, end: start };
}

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
    message: messageElsewhere({ ...pd, file: baseName(pd.file!) }),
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

/** "Compilation failed." does not say of what. The errors that Pike printed with it do. */
function nameFailedFile({ related }: PikeDiagnostic, text: string): string {
  const file = related?.find(({ path }) => path !== undefined)?.file;
  return file === undefined ? text : `${text} (${file})`;
}

const UNUSED_CODES = new Set(["unused-local", "unused-private"]);

/** Build one LSP Diagnostic from a raw Pike compiler diagnostic. */
function buildPikeDiagnostic(pd: PikeDiagnostic, range: Range, lines?: string[], documentPath?: string): Diagnostic {
  if (isForeignDiagnostic(pd, documentPath) && lines) return foreignDiagnostic(pd, lines);
  const code = codeOf(pd);
  return {
    range,
    ...severityAndSource(pd),
    message: nameFailedFile(pd, pikeMessageText(pd)),
    code,
    // Editors fade the name.
    ...(UNUSED_CODES.has(code) ? { tags: [DiagnosticTag.Unnecessary] } : {}),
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

/**
 * One mistake is one diagnostic (ADR 0053).
 *
 * Pike goes on after an error, and what it lacks then causes more messages:
 * `foo();` with an unknown `foo` is "Undefined identifier foo." and "Calling a
 * void expression." The table says which messages follow from which. They
 * become related information of the first. Lines that only continue a message
 * ("Expected: int.") are joined to it earlier, in Common.pike.
 */

import type { Diagnostic, Range } from "vscode-languageserver-types";
import type { PikeDiagnostic } from "./pikeWorkerTypes";
import { compilerCode } from "./diagnosticCodes";
import { maskLiteralsAndComments } from "../util/maskLiterals";

/** Errors after which Pike goes on with a value that has no type. */
const VALUE_IS_MISSING = [
  "undefined-identifier", "index-not-in-module", "illegal-index", "not-in-local-scope", "no-such-inherit",
  "program-not-found", "module-not-found",
];
/** What the parser says while it looks for the place to go on. */
const PARSER_RECOVERS = [
  "syntax-error", "reserved-word", "illegal-character", "else-without-if", "missing-token", "unexpected-end-of-file",
];

interface Rule { after: readonly string[]; message?: RegExp }

const FOLLOW_UPS: Readonly<Record<string, Rule>> = {
  "void-call": { after: VALUE_IS_MISSING },
  "void-assignment": { after: VALUE_IS_MISSING },
  "void-condition": { after: VALUE_IS_MISSING },
  "not-a-program": { after: VALUE_IS_MISSING },
  "void-cast": { after: ["void-assignment", ...VALUE_IS_MISSING] },
  "constant-evaluation-failed": { after: VALUE_IS_MISSING },
  "too-many-arguments": { after: VALUE_IS_MISSING, message: /^Too many arguments to `\(\) / },
  "bad-argument-type": { after: ["foreach-maybe-array"], message: / to foreach/ },
  "macro-arguments": { after: ["macro-arguments"], message: /^Wrong number of arguments/ },
  "unequal-replace": { after: ["unequal-replace"], message: /^Replace must/ },
  "deprecated": { after: ["deprecated"] },
  "syntax-error": { after: ["reserved-word", "illegal-character", "else-without-if"] },
  "missing-token": { after: PARSER_RECOVERS },
  "unexpected-end-of-file": { after: PARSER_RECOVERS },
};

/** The parser looks for the end of a statement on the next line too. */
const LINES_MAX: Readonly<Record<string, number>> = { "missing-token": 1, "unexpected-end-of-file": 1 };

/** Join each follow-up to the message it follows from. The input is in the order of its lines. */
export function foldFollowUps(diagnostics: PikeDiagnostic[]): PikeDiagnostic[] {
  const heads: { diagnostic: PikeDiagnostic; code: string; lineLast: number }[] = [];
  for (const diagnostic of diagnostics) {
    const code = diagnostic.code ?? compilerCode(diagnostic.message, diagnostic.severity);
    const rule = FOLLOW_UPS[code];
    const head = rule && (rule.message?.test(diagnostic.message) ?? true)
      ? heads.filter(({ diagnostic: { file }, code: earlier, lineLast }) => file === diagnostic.file
        && diagnostic.line - lineLast <= (LINES_MAX[code] ?? 0) && rule.after.includes(earlier)).at(-1)
      : undefined;
    if (!head) {
      heads.push({ diagnostic, code, lineLast: diagnostic.line });
      continue;
    }
    const { related = [], line, file } = diagnostic;
    const earlier = head.diagnostic.related ?? [];
    const followUp = { line, file, message: pikeMessageText(diagnostic) };
    // "Unexpected end of file." comes once for every block that is still open.
    const isNew = ![pikeMessageText(head.diagnostic), ...earlier.map(({ message }) => message)].includes(followUp.message);
    head.lineLast = line;
    head.diagnostic = { ...head.diagnostic, related: [...earlier, ...(isNew ? [followUp] : []), ...related] };
  }
  return heads.map(({ diagnostic }) => diagnostic);
}

/** A compiler message as published: Pike's text, then the types it names. */
export function pikeMessageText(pd: PikeDiagnostic): string {
  const expected = pd.expected_type ? `\nExpected: ${pd.expected_type}` : "";
  const actual = pd.actual_type ? `\nGot: ${pd.actual_type}` : "";
  return pd.message + expected + actual;
}

/** For a client that does not show related information: the same as lines of the message. */
export function relatedAsText(diagnostic: Diagnostic): Diagnostic {
  const { relatedInformation, ...rest } = diagnostic;
  if (!relatedInformation?.length) return diagnostic;
  const lines = relatedInformation.map(({ message, location: { range } }) =>
    range.start.line === diagnostic.range.start.line ? message : `${message} (line ${range.start.line + 1})`);
  const text = typeof rest.message === "string" ? rest.message : rest.message.value;
  return { ...rest, message: [text, ...lines].join("\n") };
}

/**
 * The brace that "Opening '{' was here." means: the innermost one still open
 * at the end of `line`, or the `outer`-th around it. Pike's own line is that of
 * the text it had read by then, often the last of the file.
 */
export function openingBrace(lines: string[], line: number, outer: number): Range | null {
  const open: Range["start"][] = [];
  maskLiteralsAndComments(lines.slice(0, line).join("\n")).split("\n").forEach((text, row) => {
    for (const { 0: brace, index } of text.matchAll(/[{}]/g)) {
      if (brace === "{") open.push({ line: row, character: index });
      else open.pop();
    }
  });
  const start = open.at(-1 - outer);
  return start ? { start, end: { line: start.line, character: start.character + 1 } } : null;
}

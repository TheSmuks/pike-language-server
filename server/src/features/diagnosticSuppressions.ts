/**
 * Comments that switch a code off in one place (ADR 0054):
 *
 *     // pike-lsp: ignore-next-line unused-local
 *     // pike-lsp: ignore-file unused-parameter, missing-return
 *
 * The comment stands alone on its line. Pike ignores it, and it is no autodoc
 * (`//!`). A code that switches nothing off is reported.
 */

import { DiagnosticSeverity, DiagnosticTag, type Diagnostic, type TextEdit } from "vscode-languageserver/node";
import { parse, type Tree } from "../parser";
import { DIAGNOSTIC_CODES, type ServerCode } from "./diagnosticCodes";
import { changeMessages, type Finding } from "./diagnosticFindings";

const COMMENT = /^\s*\/\/\s*pike-lsp:\s*([\w-]*)(.*)$/s;
const LINE_END = /\r?\n/;
const NEXT_LINE = "ignore-next-line";
const WHOLE_FILE = "ignore-file";
const UNUSED = "unused-suppression" satisfies ServerCode;
/** About the server's state, not about the code; and a comment about a comment. */
const NOT_SUPPRESSIBLE = new Set<string>(
  ["too-many-problems", "diagnostics-pending", "compile-timeout", "file-not-compiled", "file-not-parsed", UNUSED] satisfies ServerCode[]);

interface Suppression {
  /** What it applies to: a line, or the whole file. */
  row: number | "file";
  code: string;
  /** Where the code is written. */
  range: Diagnostic["range"];
}

/** What the lint rules find and Pike has no message for. */
const LINT_CODES: readonly string[] = ["unused-parameter", "unreachable-code", "missing-return"] satisfies ServerCode[];

/** Whose silence means that there is nothing to suppress. */
export type Answered = "nobody" | "lint" | "compiler";

/**
 * Leave out what comments switch off, and report the codes that switch nothing
 * off. After an error Pike keeps its warnings to itself, so then, as before
 * the compiler has answered, a code that finds nothing may still have a use.
 */
export function suppress(findings: Finding[], uri: string, source: string, answered: Answered): Finding[] {
  if (!source.includes("pike-lsp:")) return findings;
  const { suppressions, malformed } = readSuppressions(source.split(LINE_END), parse(source, uri));
  const used = new Set<Suppression>();
  const shown = changeMessages(findings, message => {
    const matching = suppressions.filter(({ code, row }) => code === message.code && (row === "file" || row === message.range.start.line));
    for (const one of matching) used.add(one);
    return matching.length === 0 ? message : null;
  });
  if (answered === "nobody" || findings.some(({ severity }) => severity === DiagnosticSeverity.Error)) {
    return [...shown, ...malformed];
  }
  const known: readonly string[] = answered === "compiler" ? DIAGNOSTIC_CODES : LINT_CODES;
  const unused = suppressions.filter(one => !used.has(one) && known.includes(one.code)).map(({ row, code, range }) =>
    report(range, `Nothing to suppress: there is no "${code}" ${row === "file" ? "in this file" : "on the next line"}.`));
  return [...shown, ...malformed, ...unused];
}

function report(range: Diagnostic["range"], message: string): Diagnostic {
  return { range, severity: DiagnosticSeverity.Hint, source: "pike-lsp", code: UNUSED, message, tags: [DiagnosticTag.Unnecessary] };
}

function readSuppressions(lines: string[], tree: Tree): { suppressions: Suppression[]; malformed: Diagnostic[] } {
  const suppressions: Suppression[] = [];
  const malformed: Diagnostic[] = [];
  lines.forEach((line, row) => {
    const [found, verb, rest] = suppressionAt(lines, tree, row) ?? [];
    if (found === undefined) return;
    const on = (from: number, text: string): Diagnostic["range"] =>
      ({ start: { line: row, character: from }, end: { line: row, character: from + text.length } });
    const codes = [...rest.matchAll(/[^\s,]+/g)];
    if ((verb !== NEXT_LINE && verb !== WHOLE_FILE) || codes.length === 0) {
      malformed.push(report(on(line.length - line.trimStart().length, line.trim()), `Write "${NEXT_LINE}" or "${WHOLE_FILE}", and the codes to suppress.`));
      return;
    }
    const target = verb === WHOLE_FILE ? "file" : nextLine(lines, tree, row);
    for (const { 0: code, index } of codes) {
      const range = on(line.length - rest.length + index, code);
      if (!isSuppressible(code)) malformed.push(report(range, `There is no code "${code}" to suppress.`));
      else suppressions.push({ row: target, code, range });
    }
  });
  return { suppressions, malformed };
}

/** The parts of a suppression comment, unless its text is inside a string or a block comment. */
function suppressionAt(lines: string[], tree: Tree, row: number): RegExpExecArray | null {
  const found = COMMENT.exec(lines[row] ?? "");
  if (!found) return null;
  const node = tree.rootNode.descendantForPosition({ row, column: lines[row].indexOf("//") });
  return node?.type === "line_comment" ? found : null;
}

/** Several comments one below the other are about the line after them, and so is one above the documentation of a declaration. */
function nextLine(lines: string[], tree: Tree, row: number): number {
  let next = row + 1;
  while (next < lines.length && (suppressionAt(lines, tree, next) || isAutodoc(lines, tree, next))) next++;
  return next;
}

function isAutodoc(lines: string[], tree: Tree, row: number): boolean {
  const column = lines[row]?.search(/\S/) ?? -1;
  return column >= 0 && tree.rootNode.descendantForPosition({ row, column })?.type === "autodoc_comment";
}

export function isSuppressible(code: string): boolean {
  return DIAGNOSTIC_CODES.includes(code) && !NOT_SUPPRESSIBLE.has(code);
}

// ---------------------------------------------------------------------------
// The edits that add one
// ---------------------------------------------------------------------------

/** Null where a line cannot go: inside a string, a comment or a macro. Not between a declaration and its documentation. */
export function suppressForLine(text: string, tree: Tree, target: number, codes: string[]): TextEdit | null {
  const lines = text.split(LINE_END);
  let row = target;
  while (row > 0 && isAutodoc(lines, tree, row - 1)) row--;
  const known = addTo(lines, tree, row - 1, NEXT_LINE, codes);
  if (known) return known;
  if (/\\\s*$/.test(lines[row - 1] ?? "")) return null;
  const node = tree.rootNode.descendantForPosition({ row, column: 0 });
  if (node && /string|comment/.test(node.type) && node.startPosition.row < row) return null;
  const indent = /^\s*/.exec(lines[row] ?? "")?.[0] ?? "";
  return insertLine(row, `${indent}// pike-lsp: ${NEXT_LINE} ${codes.join(", ")}`, text);
}

/** At the top, or in the comment that is there. A `#!` line stays first. */
export function suppressInFile(text: string, tree: Tree, codes: string[]): TextEdit {
  const lines = text.split(LINE_END);
  const top = lines[0]?.startsWith("#!") ? 1 : 0;
  return addTo(lines, tree, top, WHOLE_FILE, codes) ?? insertLine(top, `// pike-lsp: ${WHOLE_FILE} ${codes.join(", ")}`, text);
}

function insertLine(row: number, comment: string, text: string): TextEdit {
  const at = { line: row, character: 0 };
  return { range: { start: at, end: at }, newText: comment + (LINE_END.exec(text)?.[0] ?? "\n") };
}

function addTo(lines: string[], tree: Tree, row: number, verb: string, codes: string[]): TextEdit | null {
  const [, found, there = ""] = (row < 0 ? null : suppressionAt(lines, tree, row)) ?? [];
  if (found !== verb) return null;
  const missing = codes.filter(code => !there.split(/[\s,]+/).includes(code));
  const at = { line: row, character: lines[row].trimEnd().length };
  return { range: { start: at, end: at }, newText: missing.map(code => `, ${code}`).join("") };
}

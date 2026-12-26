/**
 * Where a compiler message belongs on its line.
 *
 * Pike reports a line and no column. The message, the code of its family and
 * the syntax tree tell which part of the line it is about.
 */

import type { Node } from "web-tree-sitter";
import type { Range } from "vscode-languageserver-types";
import type { Tree } from "../parser";
import type { PikeDiagnostic } from "./pikeWorkerTypes";

// ---------------------------------------------------------------------------
// unusedName
// ---------------------------------------------------------------------------

const UNUSED_NAME = /^(?:Unused local variable (\S+)\.|(\S+) is private but not used anywhere\.)$/;

/**
 * The name an "unused" warning is about, where it is declared, or null when
 * the message is another one or the name was written by a macro.
 *
 * Pike reports a local on the line of its name, or further down in its value
 * when that is a lambda, and a private member on the last line of its class or
 * file. `taken` holds the names already reported:
 * two blocks on one line may each declare an `x`.
 */
export function unusedNameRange(
  tree: Tree, lines: string[], diagnostic: PikeDiagnostic, taken: Set<number>,
): Range | null {
  const [, local, member] = UNUSED_NAME.exec(diagnostic.message.trim()) ?? [];
  const name = local ?? member;
  if (name === undefined) return null;

  const reported = Math.min(diagnostic.line, lines.length) - 1;
  for (let row = reported; row >= 0; row--) {
    for (const node of declaredNames(tree, lines[row], row, name)) {
      if (taken.has(node.id)) continue;
      const matches = local !== undefined
        ? lastRow(node.parent) >= reported
        : reported === (enclosingClass(node)?.endPosition.row ?? lines.length - 1);
      if (!matches) continue;
      taken.add(node.id);
      return { start: { line: row, character: node.startPosition.column }, end: { line: row, character: node.endPosition.column } };
    }
  }
  return null;
}

/** In a file with `#charset`, Pike writes a letter beyond ASCII so that it cannot be read back. */
const spellingSource = (name: string): string =>
  name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replaceAll("\uFFFD", ".");

/** Matches the name as the program spells it, and nothing around it. */
export const spelling = (name: string): RegExp => new RegExp(`^${spellingSource(name)}$`, "u");

/** The nodes on this row that declare `name`. */
function declaredNames(tree: Tree, text: string, row: number, name: string): Node[] {
  const nodes: Node[] = [];
  for (const { 0: spelled, index: column } of text.matchAll(new RegExp(spellingSource(name), "gu"))) {
    const node = tree.rootNode.descendantForPosition({ row, column });
    if (node?.text !== spelled) continue;
    if (node.parent?.childrenForFieldName("name").some(child => child?.id === node.id)) nodes.push(node);
  }
  return nodes.filter(node => /_decl(?:aration)?$/.test(node.parent?.type ?? ""));
}

function enclosingClass(node: Node): Node | null {
  let scope = node.parent;
  while (scope && scope.type !== "class_body") scope = scope.parent;
  return scope;
}

const lastRow = (node: Node | null): number => node?.endPosition.row ?? -1;

// ---------------------------------------------------------------------------
// messageAwareRange
// ---------------------------------------------------------------------------

/**
 * Common Pike error message patterns that embed identifier names.
 * Each pattern captures the identifier that the diagnostic refers to, `NAME`.
 * Ordered from most specific to least specific.
 *
 * These are verified against a live Pike 8.0 compiler (per the
 * pike-is-the-oracle rule) rather than guessed from documentation — several
 * previously-guessed shapes here ("Class not found: 'X'.", "Cannot call
 * non-function in X.", "No such index: 'X'.") never match real Pike output
 * and have been replaced with the actual wording.
 */
/** A letter beyond ASCII may come as U+FFFD, see `spelling`. */
const NAME = "[\\p{L}\\p{N}_\\uFFFD]+";
const PIKE_MSG_PATTERNS = [
  // A local that a macro declares: `DECL(int, spare);`
  /^Unused local variable (NAME)\./,
  // "Undefined identifier compute_greeting." — the common case.
  /Undefined identifier (NAME)/,
  // "Index 'NoSuchThing' not present in module Stdio."
  /Index '(NAME)' not present/,
  // "No such variable (nosuchmember) in object."
  /No such variable \((NAME)\)/,
  // "Attempt to call a non function value gvar." (no identifier is present
  // when the callee is a bare local, e.g. "...value local variable." — the
  // trailing `\.` anchor rejects that two-word case since "local" isn't
  // immediately followed by a period).
  /Attempt to call a non function value (NAME)\./,
  /(?:to|in the) macro (NAME)/,
  // "Too few arguments to bark (got 1)." / "Too many arguments to bark."
  /Too (?:few|many) arguments to (NAME)/,
  // "Bad argument 1 to bark."
  /Bad argument \d+ to (NAME)/,
  /^Unknown preprocessor directive (NAME)/,
  /^Identifier (NAME) defined twice/,
  /^Variable (NAME) lacks/,
  /(?:variable|function|function named) (NAME)(?:\.| with|:|\(\) with)/,
  /surrounding class (NAME)/,
  /^No such inherit (NAME)/,
  /^(NAME) not defined in local scope/,
  /labeled (NAME)/,
  /reserved symbol (NAME)/,
  /^(NAME) is a reserved word/,
  /^Keyword (NAME) is deprecated/,
  // The server's own note, see compilerChecks.ts.
  /^(NAME) is provided by Roxen/,
  // Generic fallback: capture the last quoted or backtick'd word.
  /'(NAME)'/,
].map(pattern => new RegExp(pattern.source.replace("NAME", NAME), "u"));

/** A half-open [start, end) column range on a single diagnostic line. */
export interface ColumnRange {
  start: number;
  end: number;
}

/**
 * Find the range of the specific token referenced in a Pike error message.
 *
 * Pike diagnostics only report line numbers. When a parse tree is available,
 * this function extracts the identifier from the message text and locates it
 * on the diagnostic line, spanning the full identifier (not a zero-width
 * point) so the client can underline the actual symbol Pike is complaining
 * about.
 *
 * The tree-sitter whole-node match is tried first: it compares a node's
 * *entire* text against the identifier, so "foo" can never match inside
 * "foobar" the way a plain substring search could. The text search is only
 * a fallback for tokens that don't correspond to a single tree-sitter leaf
 * (e.g. inside an ERROR recovery region) — and even then it is identifier
 * -boundary-aware for the same reason.
 *
 * Falls back to a zero-width range at `lineToColumn` (first meaningful token
 * on the line) when the message doesn't contain an identifiable token or the
 * token isn't found on the line at all.
 */
export function messageAwareRange(
  tree: Tree,
  line: number,
  message: string,
  lines?: string[],
): ColumnRange {
  const lspLine = Math.max(0, line);
  const identifier = extractIdentifier(message);
  if (!identifier) {
    const col = lineToColumn(tree, line, lines);
    return { start: col, end: col };
  }

  const found = findIdentifierColumn(tree, lspLine, identifier);
  if (found >= 0) {
    return { start: found, end: found + identifier.length };
  }

  const idx = lines?.[lspLine] !== undefined ? indexOfWholeIdentifier(lines[lspLine], identifier) : -1;
  if (idx >= 0) {
    return { start: idx, end: idx + identifier.length };
  }

  const col = lineToColumn(tree, line, lines);
  return { start: col, end: col };
}

function extractIdentifier(message: string): string | null {
  for (const pattern of PIKE_MSG_PATTERNS) {
    const name = pattern.exec(message)?.[1];
    if (name) return name;
  }
  return null;
}

/**
 * Find `identifier` in `text` at an identifier boundary — not preceded or
 * followed by another character of an identifier. Without
 * this, searching for "foo" on a line containing "foobar" before the real
 * "foo" would highlight the wrong (inner) substring.
 */
function indexOfWholeIdentifier(text: string, identifier: string): number {
  const match = new RegExp(`(?<![\\p{L}\\p{N}_])${spellingSource(identifier)}(?![\\p{L}\\p{N}_])`, "u").exec(text);
  return match ? match.index : -1;
}

function findIdentifierColumn(tree: Tree, lspLine: number, identifier: string): number {
  const root = tree.rootNode;
  const spelled = spelling(identifier);
  const stack: number[] = [0];
  const nodeStack: any[] = [root];

  while (nodeStack.length > 0) {
    const node = nodeStack[nodeStack.length - 1];
    const childIdx = stack[stack.length - 1] ?? 0;

    if (childIdx < node.childCount) {
      stack[stack.length - 1] = childIdx + 1;
      const child = node.children[childIdx];

      if (child.startPosition.row > lspLine) continue;
      if (child.endPosition.row < lspLine) continue;

      if (child.startPosition.row === lspLine && spelled.test(child.text)) {
        return child.startPosition.column;
      }

      nodeStack.push(child);
      stack.push(0);
    } else {
      nodeStack.pop();
      stack.pop();
    }
  }

  return -1;
}

// ---------------------------------------------------------------------------
// lineToColumn
// ---------------------------------------------------------------------------

/**
 * Find the column of the first non-whitespace meaningful token on a given line
 * using tree-sitter. Returns 0 if the line is empty or cannot be determined.
 *
 * Used to provide column-level precision for Pike diagnostics, which only
 * report line numbers (Pike compile_error provides no column data).
 */
export function lineToColumn(tree: Tree, line: number, lines?: string[]): number {
  const lspLine = Math.max(0, line);
  const first = firstMeaningfulChild(tree.rootNode, lspLine);
  if (first >= 0) return first;

  const fallback = walkToMeaningfulNode(tree, lspLine);
  if (fallback >= 0) return fallback;

  return lastResortColumn(lines, lspLine);
}

function firstMeaningfulChild(root: any, lspLine: number): number {
  for (const child of root.children) {
    if (child.startPosition.row !== lspLine) continue;
    if (child.type === "comment" || child.type === "preprocessor") continue;
    if (!child.isError && !child.isMissing) return child.startPosition.column;
  }
  return -1;
}

function walkToMeaningfulNode(tree: Tree, lspLine: number): number {
  const node = tree.rootNode.descendantForPosition({ row: lspLine, column: 0 });
  if (!node) return -1;

  let candidate: typeof node | null = node;
  while (candidate) {
    let found = false;
    for (const child of candidate.children) {
      if (child.startPosition.row === lspLine) {
        if (
          child.type !== "comment" &&
          child.type !== "preprocessor" &&
          !child.isError &&
          !child.isMissing
        ) {
          return child.startPosition.column;
        }
        candidate = child;
        found = true;
        break;
      }
      if (child.startPosition.row < lspLine && child.endPosition.row >= lspLine) {
        candidate = child;
        found = true;
        break;
      }
    }
    if (!found) break;
  }
  return -1;
}

function lastResortColumn(lines: string[] | undefined, lspLine: number): number {
  const lineText = lines?.[lspLine];
  if (lineText !== undefined) {
    const match = lineText.match(/\S/);
    if (match) return match.index ?? 0;
  }
  return 0;
}

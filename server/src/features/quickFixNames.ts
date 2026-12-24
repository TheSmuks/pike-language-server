/**
 * Quick fixes for names Pike does not know: add the import that brings the
 * name in, or spell it like the nearest name that exists.
 *
 * `Undefined identifier X.` never names a module that is installed (Pike finds
 * `Stdio` without an import), so the import fix looks for modules that have a
 * member X.
 */

import type { Diagnostic, Position, TextEdit } from "vscode-languageserver/node";
import type { Node } from "web-tree-sitter";
import { messageText } from "./codeActionUnusedVariable";
import { getStdlibEntriesByName, getStdlibTopLevel, isCompletableIdentifier } from "./completion-stdlib";
import type { QuickFixCandidate, QuickFixContext } from "./quickFixTypes";
import { getDeclarationsInScope, getSymbolsInScope } from "./symbolTable";

const UNDEFINED_RE = /^Undefined identifier (\w*::)?(\w+)\./;
const NOT_IN_MODULE_RE = /^Index '(\w+)' not present in module ([\w.]+)\./;

/** Guesses compiled for one diagnostic, of each kind. */
const GUESSES_MAX = 3;

/** `Undefined identifier write_file.` → `import Stdio;` */
export function addImportCandidates(diag: Diagnostic, ctx: QuickFixContext): QuickFixCandidate[] {
  const match = UNDEFINED_RE.exec(messageText(diag));
  if (!match || match[1]) return [];
  const paths = (getStdlibEntriesByName(ctx.stdlibIndex, match[2]) ?? [])
    .map(({ fqn }) => fqn.split(".").slice(1, -1))
    .filter(path => path.length > 0)
    .sort((a, b) => a.length - b.length);
  return [...new Set(paths.map(path => path.join(".")))].slice(0, GUESSES_MAX).map(module => ({
    title: `Add import ${module}`,
    edits: [importEdit(module, ctx.text, diag.range.start.line)],
  }));
}

/** `Undefined identifier cuont.` → `count` */
export function similarNameCandidates(diag: Diagnostic, ctx: QuickFixContext): QuickFixCandidate[] {
  const match = UNDEFINED_RE.exec(messageText(diag));
  if (!match) return [];
  const token = nameTokens(ctx, diag, match[2])
    .find(node => isAfter(node, "::") === Boolean(match[1]) && !isAfter(node, ".") && !isAfter(node, "->"));
  if (!token) return [];
  return spellings(match[2], namesInScope(ctx, tokenStart(token)), token);
}

/** `Index 'flaten' not present in module Array.` → `flatten` */
export function similarMemberCandidates(diag: Diagnostic, ctx: QuickFixContext): QuickFixCandidate[] {
  const match = NOT_IN_MODULE_RE.exec(messageText(diag));
  if (!match) return [];
  const token = nameTokens(ctx, diag, match[1]).find(node => isAfter(node, "."));
  if (!token) return [];
  return spellings(match[1], membersOf(ctx, match[2]), token);
}

// ---------------------------------------------------------------------------
// Where the name is written
// ---------------------------------------------------------------------------

/** The identifiers called `name` on the line Pike reports. */
function nameTokens(ctx: QuickFixContext, diag: Diagnostic, name: string): Node[] {
  const row = diag.range.start.line;
  return ctx.tree.rootNode
    .descendantsOfType("identifier", { row, column: 0 }, { row: row + 1, column: 0 })
    .filter(node => node.startPosition.row === row && node.text === name);
}

/** Is the token before this one `operator`? */
function isAfter(node: Node, operator: string): boolean {
  const previous = node.previousSibling;
  return previous !== null && (previous.type === operator || previous.lastChild?.type === operator);
}

function tokenStart(node: Node): Position {
  return { line: node.startPosition.row, character: node.startPosition.column };
}

// ---------------------------------------------------------------------------
// Names that exist
// ---------------------------------------------------------------------------

/** What the file can see at a position, nearest scope first. */
function namesInScope(ctx: QuickFixContext, at: Position): string[] {
  const { table } = ctx;
  const file = table?.scopes.find(scope => scope.kind === "file");
  const declared = table === null ? [] : [
    ...getSymbolsInScope(table, at.line, at.character),
    ...(file ? getDeclarationsInScope(table, file.id) : []),
  ];
  return [
    ...declared.map(decl => decl.name),
    ...Object.keys(ctx.predefBuiltins),
    ...getStdlibTopLevel(ctx.stdlibIndex).map(module => module.name),
  ];
}

/** Members of a stdlib module, its submodules included. */
function membersOf(ctx: QuickFixContext, module: string): string[] {
  const prefix = `predef.${module}.`;
  return Object.keys(ctx.stdlibIndex)
    .filter(fqn => fqn.startsWith(prefix))
    .map(fqn => fqn.slice(prefix.length).split(".")[0]);
}

// ---------------------------------------------------------------------------
// Spelling
// ---------------------------------------------------------------------------

function spellings(written: string, names: string[], token: Node): QuickFixCandidate[] {
  const start = tokenStart(token);
  const range = { start, end: { line: start.line, character: start.character + written.length } };
  return nearestNames(written, names).map(name => ({
    title: `Did you mean ${name}?`,
    edits: [{ range, newText: name }],
  }));
}

/** The names within one slip of `written` per three letters, nearest first. */
export function nearestNames(written: string, names: Iterable<string>): string[] {
  const slipsMax = Math.min(3, Math.floor(written.length / 3));
  const near: { name: string; slips: number }[] = [];
  for (const name of new Set(names)) {
    if (name === written || !isCompletableIdentifier(name)) continue;
    if (Math.abs(name.length - written.length) > slipsMax) continue;
    const slips = slipsBetween(written, name);
    if (slips <= slipsMax) near.push({ name, slips });
  }
  return near.sort((a, b) => a.slips - b.slips).slice(0, GUESSES_MAX).map(({ name }) => name);
}

/** Letters added, dropped, changed or swapped with their neighbour. */
function slipsBetween(a: string, b: string): number {
  let beforeLast: number[] = [];
  let last = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const changed = last[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1);
      row[j] = Math.min(last[j] + 1, row[j - 1] + 1, changed);
      const swapped = i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1];
      if (swapped) row[j] = Math.min(row[j], beforeLast[j - 2] + 1);
    }
    beforeLast = last;
    last = row;
  }
  return last[b.length];
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

/** An import counts only for what is written below it: stay above the use. */
function importEdit(module: string, text: string, useLine: number): TextEdit {
  const line = Math.min(importInsertionLine(text.split("\n")), useLine);
  return {
    range: { start: { line, character: 0 }, end: { line, character: 0 } },
    newText: `import ${module};\n`,
  };
}

/** The line after the last leading `#pike`, import or inherit. */
function importInsertionLine(lines: string[]): number {
  let insertion = lines[0]?.startsWith("#!") ? 1 : 0;
  for (let i = insertion; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (/^(#pike|import|inherit)\b/.test(trimmed)) insertion = i + 1;
    else if (trimmed !== "" && !/^\/[/*]/.test(trimmed)) break;
  }
  return insertion;
}

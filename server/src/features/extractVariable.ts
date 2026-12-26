/**
 * Refactoring: give the selected expression a name.
 *
 * Works on the syntax tree and declines whenever the program could stop
 * compiling or do something else: `extractVariablePlace.ts` finds the statement
 * to declare in front of, `extractVariableOrder.ts` checks that moving the
 * expression there keeps its value, `extractVariableType.ts` reads its type.
 */

import type { Range, TextEdit } from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import type { Node, Tree } from "web-tree-sitter";
import { parse } from "../parser";
import type { ReadText } from "./expressionSources";
import { keepsItsValue, writesVariable } from "./extractVariableOrder";
import { extractionPlace, isMemberName, pathUp, type ExtractionPlace } from "./extractVariablePlace";
import { declaredTypeOf } from "./extractVariableType";
import { bindName, scopeAt, type Place } from "./nameBinding";
import { PIKE_KEYWORDS } from "./pikeKeywords";
import type { SymbolTable } from "./symbolTable";
import type { ResolutionContext } from "./workspaceResolution";

export interface ExtractionContext {
  resolution: ResolutionContext;
  readText: ReadText;
}

const EXPRESSION_RE = /(?:_expr|_literal|^string_concat|^hash_string)$/;
const PREPROCESSOR_LINE_RE = /^[ \t]*#[ \t]*[a-z]/m;
const IDENTIFIER_RE = /^[A-Za-z_]\w*$/;

/** The edits that extract the selection, or null when that is not safe. */
export async function extractVariable(
  range: Range, document: TextDocument, table: SymbolTable | null, ctx: ExtractionContext,
): Promise<TextEdit[] | null> {
  const span = trimmedSpan(range, document);
  if (!span || !table) return null;
  // A copy: the parser frees a cached tree it evicts, and this function waits.
  const tree = parse(document.getText(), document.uri).copy();
  try {
    const selected = selectedExpression(tree, span);
    const where = selected && extractionPlace(selected);
    if (!where || !canMove(selected, where, document)) return null;
    const { row: line, column: character } = selected.startPosition;
    const at = { line, character };
    const place: Place = { table, uri: document.uri, scopeId: scopeAt(table, at), at };
    if (await isInMacroCall(selected, where.statement, place, ctx.resolution)) return null;
    if (!await keepsItsValue(selected, where.statement, ctx.resolution, place)) return null;
    const type = await declaredTypeOf(selected, place, ctx.resolution, ctx.readText);
    if (type === null) return null;
    const edits = extractionEdits(selected, where, document, type, unusedName(selected, tree));
    return stillParses(tree, TextDocument.applyEdits(document, edits)) ? edits : null;
  } finally {
    tree.delete();
  }
}

interface Span { start: number; end: number }

function trimmedSpan(range: Range, document: TextDocument): Span | null {
  const start = document.offsetAt(range.start);
  const text = document.getText().slice(start, document.offsetAt(range.end));
  const trimmed = text.trim();
  if (trimmed === "") return null;
  const trimmedStart = start + text.indexOf(trimmed);
  return { start: trimmedStart, end: trimmedStart + trimmed.length };
}

/** The outermost expression covering exactly the span. A plain name is not worth naming. */
function selectedExpression(tree: Tree, { start, end }: Span): Node | null {
  const covers = (at: Node) => at.startIndex === start && at.endIndex === end;
  let node = tree.rootNode.descendantForIndex(start, end - 1);
  // Bounded by the depth of the tree.
  while (node && !covers(node) && node.startIndex >= start && node.endIndex <= end) node = node.parent;
  if (!node || !covers(node) || node.type === "identifier") return null;
  // Bounded by the depth of the tree.
  while (node.parent && covers(node.parent) && EXPRESSION_RE.test(node.parent.type)) node = node.parent;
  // A precedence level around one name is still a plain name.
  return EXPRESSION_RE.test(node.type) && !IDENTIFIER_RE.test(node.text) ? node : null;
}

function canMove(selected: Node, { statement, openAfter }: ExtractionPlace, document: TextDocument): boolean {
  // `a, b` is a list of arguments or elements, seldom one value.
  if (selected.type === "comma_expr" && selected.childCount > 1) return false;
  if (selected.hasError || writesVariable(selected)) return false;
  // `f(@list)` means something only inside the call.
  if (selected.text.startsWith("@")) return false;
  // Pike works out `f("x", LIST[*])` while compiling, but only from constants.
  const whole = pathUp(selected, statement).at(-2) ?? selected;
  if (whole.descendantsOfType("*").some(star => star.previousSibling?.type === "[")) return false;
  // No `#if` may stand between the edits: it would take one and leave the other.
  const start = openAfter?.startIndex ?? statement.startIndex;
  const end = openAfter ? statement.endIndex : selected.endIndex;
  return !PREPROCESSOR_LINE_RE.test(document.getText().slice(start, end));
}

/** A macro can use its argument twice, or never. */
async function isInMacroCall(
  selected: Node, statement: Node, place: Place, resolution: ResolutionContext,
): Promise<boolean> {
  // Bounded by the depth of the tree.
  for (let at: Node | null = selected; at && at.id !== statement.id; at = at.parent) {
    const call = at.parent;
    if (call?.type !== "postfix_expr" || call.child(1)?.type !== "(") continue;
    const callee = call.child(0)?.text ?? "";
    if (call.child(0)?.id === at.id || !IDENTIFIER_RE.test(callee)) continue;
    const entity = await bindName(resolution, place, callee);
    if (entity?.kind === "declaration" && entity.decl.kind === "macro") return true;
  }
  return false;
}

/** A name after the expression that nothing in the file uses yet. */
function unusedName(selected: Node, tree: Tree): string {
  const used = new Set(tree.rootNode.descendantsOfType("identifier")
    .filter(identifier => !isMemberName(identifier)).map(identifier => identifier.text));
  const base = nameFor(selected);
  const name = IDENTIFIER_RE.test(base) && !PIKE_KEYWORDS.has(base) ? base : "extracted";
  let free = name;
  // Bounded by the names in use.
  for (let suffix = 2; used.has(free); suffix++) free = `${name}${suffix}`;
  return free;
}

/** `size` for `list->size`, `sizeResult` for `list->size()`. */
function nameFor(selected: Node): string {
  let node = selected;
  // Bounded by the depth of the tree.
  for (let only = node.child(0); only?.isNamed && node.childCount === 1; only = node.child(0)) node = only;
  if (node.type !== "postfix_expr") return "extracted";
  const isCall = node.child(1)?.type === "(";
  const last = /(?<!\w)[A-Za-z_]\w*$/.exec((isCall ? node.child(0) : node)?.text ?? "")?.[0];
  if (!last) return "extracted";
  return isCall ? `${last}Result` : last;
}

function extractionEdits(
  selected: Node, { statement, openAfter }: ExtractionPlace, document: TextDocument, type: string, name: string,
): TextEdit[] {
  const text = document.getText();
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const indent = indentBefore(statement, text);
  const separator = indent === null ? " " : newline + indent;
  const declaration = `${type} ${name} = ${selected.text};${separator}`;
  const replace = (start: number, end: number, newText: string): TextEdit =>
    ({ range: { start: document.positionAt(start), end: document.positionAt(end) }, newText });
  const edits: TextEdit[] = [];
  let before = declaration;
  if (openAfter) {
    const touches = openAfter.endIndex === statement.startIndex;
    if (touches) before = ` { ${declaration}`;
    else edits.push(replace(openAfter.endIndex, openAfter.endIndex, " {"));
  }
  // Two edits at one position would leave their order to the client.
  if (selected.startIndex === statement.startIndex) {
    edits.push(replace(selected.startIndex, selected.endIndex, before + name));
  } else {
    edits.push(replace(statement.startIndex, statement.startIndex, before));
    edits.push(replace(selected.startIndex, selected.endIndex, name));
  }
  if (openAfter) {
    const line = document.positionAt(openAfter.startIndex).line;
    const outer = /^[ \t]*/.exec(text.slice(document.offsetAt({ line, character: 0 })))?.[0] ?? "";
    edits.push(replace(statement.endIndex, statement.endIndex, indent === null ? " }" : `${newline}${outer}}`));
  }
  return edits;
}

/** The white space a statement's line begins with; null when it is not first there. */
function indentBefore(statement: Node, text: string): string | null {
  const lineStart = text.lastIndexOf("\n", statement.startIndex - 1) + 1;
  const before = text.slice(lineStart, statement.startIndex);
  return before.trim() === "" ? before : null;
}

/** The last word on whether the result is Pike: it has no error the file did not have. */
function stillParses(before: Tree, text: string): boolean {
  // No URI: the result is not a document, and must not enter the tree cache.
  const after = parse(text);
  try {
    if (!after.rootNode.hasError) return true;
    if (!before.rootNode.hasError) return false;
    const errors = (tree: Tree) => tree.rootNode.descendantsOfType("ERROR").length;
    return errors(after) <= errors(before);
  } finally {
    after.delete();
  }
}

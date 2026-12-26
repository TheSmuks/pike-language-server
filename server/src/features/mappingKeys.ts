/**
 * The keys of a mapping that a function uses: `args->title`, `args["title"]`,
 * and those of `args = ([ "title": … ])` (ADR 0067). A mapping declares none,
 * so this says what is used here, not what there is.
 */

import type { Node } from "web-tree-sitter";
import { resolveAccessTarget } from "./accessTarget";
import type { ReadText } from "./expressionSources";
import { ExpressionTyper } from "./expressionType";
import type { Value } from "./expressionValue";
import type { FlowOptions } from "./flowValues";
import { isNameCharacter, NAME_CHARACTER } from "./identifierText";
import { scopeAt } from "./nameBinding";
import { codeOf } from "./receiverText";
import type { Location, Reference, SymbolTable } from "./symbolTable";
import { declarationsNamed, referencesAt } from "./tableLookup";
import { keyedType, mappedType, typeAlternatives } from "./typeText";
import type { ResolutionContext } from "./workspaceResolution";
import { firstIndexAtOrAfter } from "../util/sortedSearch";

/** Characters of the function that are read. In a longer one no key is found. */
const FUNCTION_CHARS_MAX = 200_000;
/** Places that name the receiver. Those after them are not read. */
const PLACES_MAX = 400;
/** Characters of a `([ … ])` read for its keys. */
const LITERAL_CHARS_MAX = 20_000;
/** Levels of the tree between a place and its function. */
const LEVELS_MAX = 400;

const FUNCTIONS: ReadonlySet<string> = new Set(["function_decl", "local_function_decl", "lambda_expr"]);
const NAME = `(?!\\d)${NAME_CHARACTER}+`;
const ARROW = String.raw`\s*(?:->\??|\?->)\s*`;
/** A variable, or a chain of names that starts with one: `id->misc`. */
const WHOLE_CHAIN = new RegExp(`^${NAME}(?:${ARROW}${NAME})*$`, "u");
/** What a member's name stands behind; `..` is a range. */
const MEMBER_OPERATOR = /(?:->\??|\?->|::|(?:^|[^.])\.)$/;
const ARROW_AT_END = /(?:->\??|\?->)$/;
const STRING = String.raw`"([^"\\\n]*)"`;
/** Key types that a string can be. */
const STRING_KEYS = /^(?:string|mixed|any|auto|zero)\b/;

/** A receiver, and where it starts. */
export interface KeyReceiver { text: string; start: Location }

/** The code around it, at its own lines and columns. */
export interface KeyFile { root: Node; table: SymbolTable }

export interface KeyUse { key: string; start: Location }

/** The receiver that a text ends with, or null when more than names and arrows is before it: `f()->args`. */
export function chainAtEnd(text: string): string | null {
  let end = text.length;
  for (let link = 0; link < LEVELS_MAX; link++) {
    let start = end;
    while (start > 0 && isNameCharacter(text[start - 1])) start--;
    if (start === end || /\d/.test(text[start])) return null;
    const before = text.slice(0, start).trimEnd();
    const arrow = ARROW_AT_END.exec(before.slice(-3));
    if (!arrow) return text.slice(start);
    end = before.slice(0, -arrow[0].length).trimEnd().length;
  }
  return null;
}

/** The uses in the function around the receiver, in the order of the text. */
export function keyUses({ root, table }: KeyFile, receiver: KeyReceiver): KeyUse[] {
  const body = functionAround(root, receiver.start);
  if (!body || !WHOLE_CHAIN.test(receiver.text) || body.endIndex - body.startIndex > FUNCTION_CHARS_MAX) return [];
  const { text } = body;
  const code = codeOf(text);
  const names = receiver.text.split(/->\??|\?->/).map(name => name.trim());
  const uses: KeyUse[] = [];
  const locate = locator(text, body);
  const isSame = sameVariable(table, names[0], receiver.start, body);
  for (const { start, end } of placesOf(code, names).slice(0, PLACES_MAX)) {
    if (!isSame(locate(start))) continue;
    uses.push(...keysAt(text, code, end).map(({ key, at }) => ({ key, start: locate(at) })));
  }
  return uses;
}

/** The outermost function in the class around a place: a lambda uses the variables of the function it is in. */
function functionAround(root: Node, { line, character }: Location): Node | null {
  let found: Node | null = null;
  let at = root.descendantForPosition({ row: line, column: character });
  for (let level = 0; at && at.type !== "class_body" && level < LEVELS_MAX; level++) {
    if (FUNCTIONS.has(at.type)) found = at;
    at = at.parent;
  }
  return found;
}

/** Where the chain stands on its own: not the `args` of `x->args`, or of `..args`. */
function placesOf(code: string, names: string[]): { start: number; end: number }[] {
  return [...code.matchAll(new RegExp(`${names.join(ARROW)}(?!${NAME_CHARACTER})`, "gu"))]
    .map(({ index, 0: { length } }) => ({ start: index, end: index + length }))
    // Not in the pattern: Bun tries what must not stand before from each blank of a long indentation.
    .filter(({ start }) => !isNameCharacter(code[start - 1] ?? " ") && !MEMBER_OPERATOR.test(code.slice(0, start).trimEnd().slice(-3)));
}

function locator(text: string, { startPosition: { row, column } }: Node): (offset: number) => Location {
  const starts = [0, ...[...text.matchAll(/\n/g)].map(({ index }) => index + 1)];
  return offset => {
    const line = firstIndexAtOrAfter(starts, offset + 1) - 1;
    return { line: row + line, character: offset - starts[line] + (line === 0 ? column : 0) };
  };
}

/** Whether a place names the same variable as the receiver: in a block inside, another one can have its name. */
function sameVariable(table: SymbolTable, name: string, own: Location, body: Node): (at: Location) => boolean {
  const others = declarationsNamed(table, name).filter(({ nameRange: { start } }) =>
    start.line >= body.startPosition.row && start.line <= body.endPosition.row);
  if (others.length <= 1) return () => true;
  const boundAt = ({ line, character }: Location): number | null | undefined =>
    others.find(({ nameRange: { start } }) => start.line === line && start.character === character)?.id ??
    referencesAt(table, line, character).find(ref => ref.name === name)?.resolvesTo;
  const bound = boundAt(own);
  return at => bound !== undefined && boundAt(at) === bound;
}

/** The key read or written right after the receiver, or those of the mapping it is given. */
function keysAt(text: string, code: string, end: number): { key: string; at: number }[] {
  const member = sticky(`${ARROW}(${NAME})`, code, end);
  if (member) return [{ key: member[1], at: end + member[0].length - member[1].length }];
  const index = sticky(String.raw`\s*\[\s*${STRING}\s*\]`, text, end);
  if (index) return [{ key: index[1], at: end + index[0].indexOf('"') + 1 }];
  const literal = sticky(String.raw`\s*=\s*\(\[`, code, end);
  return literal ? keysOfLiteral(text, code, end + literal[0].length) : [];
}

function sticky(pattern: string, text: string, at: number): RegExpExecArray | null {
  const expression = new RegExp(pattern, "uy");
  expression.lastIndex = at;
  return expression.exec(text);
}

/** The keys of `([ "a": 1, "b": ([ "c": 2 ]) ])`: a and b. */
function keysOfLiteral(text: string, code: string, start: number): { key: string; at: number }[] {
  const keys: { key: string; at: number }[] = [];
  let depth = 0;
  let isNext = true;
  for (let at = start; at < Math.min(code.length, start + LITERAL_CHARS_MAX) && depth >= 0; at++) {
    const character = code[at];
    if (/\s/.test(character)) continue;
    const key = isNext && depth === 0 ? sticky(String.raw`${STRING}\s*:`, text, at) : null;
    if (key) keys.push({ key: key[1], at: at + 1 });
    isNext = character === ",";
    if ("([{".includes(character)) depth++;
    else if (")]}".includes(character)) depth--;
  }
  return keys;
}

/** The type of the values when one of them is a mapping that can have string keys, "mixed" where it says none; null for no such mapping. */
export async function mappingValueType(typer: ExpressionTyper, values: Value[]): Promise<string | null> {
  for (const value of values) {
    for (const { text } of value.kind === "type" ? await typer.alternativesOf(value) : []) {
      const keys = keyedType(text);
      const isMapping = /^mapping\b/.test(text) && (keys === null || typeAlternatives(keys).some(key => STRING_KEYS.test(key)));
      if (isMapping) return mappedType(text) ?? "mixed";
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// The key under the cursor
// ---------------------------------------------------------------------------

export interface UsedKey { key: string; start: Location; receiver: string; valueType: string; uses: Location[] }

/**
 * The key of a mapping that the position names, or null when it names none or a
 * member the receiver can also have. Of a key used once nothing is known.
 */
export async function keyAt(
  ctx: ResolutionContext, file: KeyFile, uri: string, position: Location, readText: ReadText,
): Promise<UsedKey | null> {
  const named = keyNamedAt(file.root, position);
  if (!named) return null;
  const { key, start, receiver } = named;
  const flow: FlowOptions = {};
  const typer = new ExpressionTyper(ctx, readText, { flow });
  try {
    // The parser has this file; without this the function would be parsed again.
    await typer.sources.treeOf(uri);
    const place = { table: file.table, uri, scopeId: scopeAt(file.table, start), at: start };
    const values = await typer.written(receiver.text, place);
    const valueType = await mappingValueType(typer, values);
    if (valueType === null) return null;
    const uses = keyUses(file, receiver).filter(use => use.key === key).map(use => use.start);
    if (uses.length < 2) return null;
    const ref: Reference | undefined = referencesAt(file.table, start.line, start.character).find(({ kind }) => kind === "arrow_access");
    if (ref && (await resolveAccessTarget(ctx, file.table, uri, ref, readText)).found) return null;
    return { key, start, receiver: receiver.text, valueType, uses };
  } finally {
    typer.dispose();
  }
}

/** The `title` of `args->title` or `args["title"]`. */
function keyNamedAt(root: Node, { line, character }: Location): { key: string; start: Location; receiver: KeyReceiver } | null {
  let node = root.descendantForPosition({ row: line, column: character });
  // Each level of precedence wraps a string once.
  for (let level = 0; node?.parent?.childCount === 1 && level < LEVELS_MAX; level++) node = node.parent;
  const operator = node?.previousSibling;
  const receiver = operator?.previousSibling;
  if (!node || !operator || !receiver || node.parent?.type !== "postfix_expr") return null;
  const string = operator.type === "[" ? new RegExp(`^${STRING}$`).exec(node.text) : null;
  if (!string && !(new RegExp(`^${ARROW}$`).test(operator.type) && node.type === "identifier")) return null;
  const { row, column } = node.startPosition;
  return {
    key: string ? string[1] : node.text,
    start: { line: row, character: column + (string ? 1 : 0) },
    receiver: { text: receiver.text, start: { line: receiver.startPosition.row, character: receiver.startPosition.column } },
  };
}

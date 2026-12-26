/**
 * The places on a line that a compiler message can be about (#230).
 *
 * The rules of diagnosticPlaces.ts find them, and the names, numbers and types
 * in the message leave out those it cannot be about. One finder serves all
 * messages of a compile. A program can have a warning for every line, or
 * hundreds on one line, and the server answers nothing meanwhile. So what is
 * read is kept: the nodes of a line, the places for equal messages, and the
 * types of the declared names. What is still read has a limit for the compile.
 */

import type { Node } from "web-tree-sitter";
import type { Tree } from "../parser";
import type { PikeDiagnostic } from "./pikeWorkerTypes";
import { before, namesNoToken, RULES, VARIABLES, type Rule, type Span } from "./diagnosticPlaces";

/** Bound on the nodes read for one line; a line of 500 characters has about 3,000. */
const LINE_NODES_MAX = 20_000;
/** Bound on the way up from a line: the first line of a list of 1,000 is 1,000 deep. */
const AROUND_MAX = 30;
/**
 * Bound on the nodes read in one compile, each time a line or a rule reads
 * one: 0.3 to 0.5 seconds. Past it a message has no candidates, and stands at
 * the name in it or at the start of its line.
 */
export const COMPILE_NODES_MAX = 250_000;
/**
 * Only hold statements and declarations. No message is about one, and a rule
 * that reads its children would read them all. What is around one has no other
 * part on a line that lies in it.
 */
const LISTS: ReadonlySet<string> = new Set(["program", "class_body", "block"]);

/** What the syntax tree has on a line. */
interface Line {
  nodes: Node[];
  /** What the line is only a part of, up to one of `LISTS`. */
  around: Node[];
  /** The first error of tree-sitter. */
  error: Node | null;
  /** How many nodes were read to find these. */
  read: number;
}

export class CandidateFinder {
  private readonly lineOf = new Map<number, Line>();
  /** By the id of a node. tree-sitter finds a parent from the root down, and the lines of a list have the same ones. */
  private readonly parents = new Map<number, Node | null>();
  private readonly found = new Map<string, readonly Span[]>();
  private types: Map<string, string | undefined> | undefined;
  private nodesLeft = COMPILE_NODES_MAX;

  constructor(private readonly tree: Tree, private readonly lines: string[]) {}

  /** The places on `row` this message can be about, from left to right. None when its code has no rule. */
  candidates(row: number, code: string, diagnostic: PikeDiagnostic): readonly Span[] {
    const rule = RULES[code];
    if (!rule) return [];
    const { message, expected_type, actual_type, related } = diagnostic;
    const key = JSON.stringify([row, code, message, expected_type, actual_type, related]);
    const known = this.found.get(key);
    if (known) return known;
    if (this.nodesLeft <= 0) {
      // Nothing is read from here on, and nothing more is kept.
      this.lineOf.clear();
      this.parents.clear();
      return [];
    }
    const places = this.find(rule, row, code, diagnostic);
    this.found.set(key, places);
    return places;
  }

  private find(rule: Rule, row: number, code: string, diagnostic: PikeDiagnostic): Span[] {
    const line = this.line(row);
    this.nodesLeft -= line.nodes.length + line.around.length;
    const found = [...line.around, ...line.nodes].flatMap(node => rule(node, diagnostic, row) ?? []);
    // Pike gives the last line of a value that has several.
    const starting = found.filter(({ start }) => start.row === row);
    const spans = (starting.length > 0 ? starting : found.filter(({ start, end }) => start.row < row && end.row === row))
      .sort((a, b) => before(a.start, b.start) ? -1 : before(b.start, a.start) ? 1 : 0);
    if (code === "syntax-error") {
      return namesNoToken(diagnostic.message) ? stoppedAt(spans, line.error, row) : firstAfter(spans, line.error);
    }
    const better = spans.filter(place => place.better);
    return this.fitting(better.length > 0 ? better : spans, diagnostic);
  }

  private line(row: number): Line {
    const known = this.lineOf.get(row);
    if (known) return known;
    const line = readLine(this.tree, row, this.lines[row] ?? "", node => this.parentOf(node));
    this.nodesLeft -= line.read;
    this.lineOf.set(row, line);
    return line;
  }

  private parentOf(node: Node): Node | null {
    let parent = this.parents.get(node.id);
    if (parent === undefined) this.parents.set(node.id, parent = node.parent);
    return parent;
  }

  /** Of several places, those that agree with the types in the message. */
  private fitting(spans: Span[], { message, expected_type, actual_type }: PikeDiagnostic): Span[] {
    if (spans.length < 2) return spans;
    const [, strictActual, strictExpected] = /^An expression of type (.+) cannot be assigned to a variable of type (.+)$/s.exec(message.replace(/\.$/, "")) ?? [];
    const expected = expected_type ?? strictExpected;
    const ofType = spans.filter(({ type }) => type !== undefined && type === expected);
    const candidates = ofType.length > 0 ? ofType : spans;
    const actual = actual_type ?? strictActual;
    if (actual === undefined) return candidates;
    const possible = candidates.map(place => ({ place, fits: this.valueFits(place.value, actual) })).filter(({ fits }) => fits !== false);
    const certain = possible.filter(({ fits }) => fits);
    const ofValue = (certain.length > 0 ? certain : possible).map(({ place }) => place);
    return ofValue.length > 0 ? ofValue : candidates;
  }

  /** Whether the value can have the type that Pike got; undefined when only Pike knows. */
  private valueFits(value: Node | undefined, actual: string): boolean | undefined {
    const text = value?.text ?? "";
    const kind = /^\w+/.exec(actual)?.[0];
    const literal = LITERALS.find(([start]) => start.test(text))?.[1];
    if (literal === undefined) return /^\w+$/.test(text) && this.declaredTypeOf(text) === kind ? true : undefined;
    if (literal !== kind) return false;
    // `string(97..99)` is a string from "a" to "c", `int(2..2)` a 2.
    const [, low, high] = /^\w+\((\d+)\.\.(\d+)\)$/.exec(actual) ?? [];
    if (low === undefined || text.includes("\\")) return true;
    const values = literal === "int" ? [Number(text)] : [...text.slice(1, -1)].map(character => character.codePointAt(0)!);
    return Math.min(...values) === Number(low) && Math.max(...values) === Number(high);
  }

  /** The first word of the type of the one variable with this name; undefined when there are more. */
  private declaredTypeOf(name: string): string | undefined {
    this.types ??= declaredTypes(this.tree);
    return this.types.get(name);
  }
}

const LITERALS: [RegExp, string][] = [
  [/^"/, "string"], [/^\d+\.\d/, "float"], [/^\d+$/, "int"], [/^\(\{/, "array"], [/^\(\[/, "mapping"], [/^\(</, "multiset"],
];

function readLine(tree: Tree, row: number, text: string, parentOf: (node: Node) => Node | null): Line {
  const start = { row, column: Math.max(0, text.search(/\S/)) };
  // The smallest node with everything on the row in it. Going down from the root would read each of the file's declarations.
  const whole = tree.rootNode.descendantForPosition(start, { row, column: text.trimEnd().length }) ?? tree.rootNode;
  const line: Line = { nodes: [], around: [], error: null, read: 0 };
  let around: Node | null = whole;
  for (let climbed = 0; climbed < AROUND_MAX && !LISTS.has(around.type); climbed++) {
    around = parentOf(around);
    line.read++;
    if (!around || LISTS.has(around.type)) break;
    line.around.push(around);
  }
  const unread: Node[] = [whole];
  // A whole on this row has nothing on another one.
  const isWithin = whole.startPosition.row === row && whole.endPosition.row === row;
  for (let read = 0; read < LINE_NODES_MAX; read++) {
    const node = unread.pop();
    if (!node) break;
    line.read++;
    if (!isWithin && (node.startPosition.row > row || node.endPosition.row < row)) continue;
    line.nodes.push(node);
    if ((node.isError || node.isMissing) && !(line.error && line.error.startIndex <= node.startIndex)) line.error = node;
    for (const child of node.children) if (child) unread.push(child);
  }
  return line;
}

/** The first word of the type of each variable and parameter; undefined for a name with two declarations. */
function declaredTypes(tree: Tree): Map<string, string | undefined> {
  const types = new Map<string, string | undefined>();
  for (const node of tree.rootNode.descendantsOfType([...VARIABLES, "parameter"])) {
    if (!node) continue;
    const type = /^\w+/.exec(node.childForFieldName("type")?.text ?? "")?.[0];
    for (const name of new Set(node.childrenForFieldName("name").map(declared => declared?.text))) {
      if (name !== undefined) types.set(name, types.has(name) ? undefined : type);
    }
  }
  return types;
}

/** Of several `;`, the one where the other parser, tree-sitter, met the same error. */
function firstAfter(spans: Span[], error: Node | null): Span[] {
  if (!error) return spans;
  const after = spans.filter(({ start }) => !before(start, error.startPosition));
  return after.length === 0 ? spans : [after.reduce((first, one) => before(one.start, first.start) ? one : first)];
}

/**
 * The token of a "syntax error" that names none, from the first error of
 * tree-sitter on the line. That error starts with a token Pike still takes, as
 * the `1` of `int a = 1 return a;`, so Pike stops at the next one, or after
 * the error when a bracket in it is open, as in `f(1;`. None when the error is
 * not on this line. In damaged corpus files, three of four syntax errors get
 * the token that Pike 8.0.1116 names.
 */
function stoppedAt(tokens: Span[], error: Node | null, row: number): Span[] {
  if (!error || error.startPosition.row !== row) return [];
  const inside = tokens.filter(({ node }) => node.startIndex >= error.startIndex && node.endIndex <= error.endIndex);
  const count = (bracket: RegExp): number => inside.filter(({ node }) => bracket.test(node.text)).length;
  const isOpen = count(/^[([{]$/) > count(/^[)\]}]$/);
  const at = isOpen ? undefined : inside[1] ?? inside[0];
  const token = at ?? tokens.find(({ node }) => node.startIndex >= error.endIndex) ?? tokens.at(-1);
  return token ? [token] : [];
}

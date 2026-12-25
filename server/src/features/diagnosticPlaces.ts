/**
 * The part of a line that a compiler message without a name is about (#230).
 *
 * "Bad type in assignment." is about an assignment, "Bad argument 2 to f." about
 * the second argument of a call of `f`. Each code has a rule that finds such
 * nodes on the reported line. If the line has several, and neither the names
 * nor the types in the message tell them apart, the range covers them all: Pike
 * did not say which one.
 */

import type { Node, Point } from "web-tree-sitter";
import type { Tree } from "../parser";
import type { PikeDiagnostic } from "./pikeWorkerTypes";

interface Span {
  start: Point;
  end: Point;
  /** The declared type of what is assigned to. */
  type?: string;
  /** What is assigned or returned. */
  value?: Node;
  /** Only when nothing else fits. */
  unlikely?: true;
}
type Rule = (node: Node, diagnostic: PikeDiagnostic, row: number) => Span | Span[] | null;

const span = (from: Node, to: Node = from): Span => ({ start: from.startPosition, end: to.endPosition });
const spanOf = (node: Node | null | undefined): Span | null => node ? span(node) : null;

/** A node of one of these types, or its child in this field. */
function nodeOf(types: string, field?: string): Rule {
  const wanted = new Set(types.split(" "));
  return node => {
    if (!wanted.has(node.type)) return null;
    return spanOf(field === undefined ? node : node.childForFieldName(field));
  };
}
const anyOf = (...rules: Rule[]): Rule => (node, diagnostic, row) => {
  for (const rule of rules) {
    const found = rule(node, diagnostic, row);
    if (found) return found;
  }
  return null;
};

// ---------------------------------------------------------------------------
// Calls
// ---------------------------------------------------------------------------

/** The last name before the `(` of a call: `map` in `Array.map(a)`. */
function calleeName(node: Node): Node | null {
  if (node.type !== "postfix_expr" || !node.children.some(child => child?.type === "(")) return null;
  let callee = node.child(0);
  while (callee && callee.childCount > 0) callee = callee.lastChild;
  return callee;
}

/** `a, b` is a comma_expr of a comma_expr and an expression, so a list is read from its end. */
function listItems(list: Node | null | undefined): Node[] {
  const items: Node[] = [];
  let rest = list;
  while (rest) {
    const last = rest.type === "comma_expr" ? rest.child(2) : null;
    if (last) {
      items.unshift(last);
      rest = rest.child(0);
    } else if (/^(?:argument_list|comma_expr)$/.test(rest.type) && rest.childCount === 1) {
      rest = rest.child(0);
    } else {
      items.unshift(rest);
      break;
    }
  }
  return items;
}

/** The argument that "argument 2 to f" names, or an operand when `f` is an operator such as `` `+ ``. */
const argument: Rule = (node, { message }) => {
  const [, number, name] = /argument (\d+) to (\S+?)(?:\(\))?(?: \(function call\))?[.:]?$/.exec(message.split("\n")[0]) ?? [];
  if (name === undefined) return null;
  const at = Number(number) - 1;
  const operator = /^`([^\w\s]+)$/.exec(name)?.[1];
  if (operator !== undefined && node.childCount === 3 && node.child(1)?.text === operator) {
    return spanOf(at < 2 ? node.child(at * 2) : node);
  }
  if (calleeName(node)?.text !== name) return null;
  return spanOf(listItems(node.children.find(child => child?.type === "argument_list"))[at] ?? node);
};

const callee: Rule = node => spanOf(calleeName(node));

/**
 * What "Calling a deprecated value." and "Using deprecated int value." are
 * about when the lint rule deprecatedUses.ts does not find it: a member of
 * another file. A name without a receiver is the class of a deprecated
 * `create()`, or a deprecated variable that has a value where it is declared.
 */
const deprecatedUse: Rule = (node, { message }) => {
  if (message.startsWith("Calling")) {
    const name = calleeName(node);
    return name && { ...span(name), ...(node.child(0)?.childCount ? {} : { unlikely: true }) };
  }
  if (node.type === "postfix_expr" && /^(?:->|\.)$/.test(node.child(1)?.type ?? "")) {
    // Neither the module of `SSL.Context` nor the called `Context` is the value used.
    const isReceiver = node.parent?.type === "postfix_expr" && /^[(.]$/.test(node.parent.child(1)?.type ?? "");
    return isReceiver ? null : spanOf(node.lastChild);
  }
  const isMarked = node.parent?.children.some(child => child?.type === "modifier" && child.text === "__deprecated__");
  const name = isMarked ? node.childForFieldName("name") : null;
  return name && { ...span(name), unlikely: true };
};

// ---------------------------------------------------------------------------
// Assignments
// ---------------------------------------------------------------------------

const DECLARATIONS = new Set(["local_declaration", "variable_decl", "constant_decl", "cond_decl", "for_init_decl"]);
const ASSIGNS = /^(?:[-+*/%&|^]|<<|>>|\*\*)?=$/;

/** `x = value`. Pike reports the line of the value, which may be below that of the name. */
const assignment: Rule = (node, _diagnostic, row) => {
  const operator = node.children.findIndex(child => child !== null && ASSIGNS.test(child.type));
  if (operator < 0) return null;
  if (DECLARATIONS.has(node.type)) return declaredAssignments(node, row);
  const [target, value] = [node.child(operator - 1), node.child(operator + 1)];
  if (!target || !value) return null;
  return { ...(target.startPosition.row === row ? span(target, value) : span(value)), value };
};

/** One declaration can hold several: `int a = 1, b = "x";`. */
function declaredAssignments(node: Node, row: number): Span[] {
  const type = node.childForFieldName("type")?.text;
  return node.childrenForFieldName("value").flatMap(value => {
    if (value?.startPosition.row !== row) return [];
    const name = value.previousSibling?.previousSibling;
    return [{ ...(name?.startPosition.row === row ? span(name, value) : span(value)), type, value }];
  });
}

const assignedValue: Rule = (node, diagnostic, row) =>
  [assignment(node, diagnostic, row) ?? []].flat().flatMap(({ value }) => value ? [span(value)] : []);

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

const SYMBOLS: Readonly<Record<string, string>> = {
  ARROW: "->", SAFE_INDEX: "->?", SAFE_START_INDEX: "[?", COLON_COLON: "::", DOT_DOT: "..", DOT_DOT_DOT: "...",
  INC: "++", DEC: "--", EQ: "==", NE: "!=", GE: ">=", LE: "<=", NOT: "!", LAND: "&&", LOR: "||", LSH: "<<", RSH: ">>",
  ADD_EQ: "+=", SUB_EQ: "-=", MULT_EQ: "*=", DIV_EQ: "/=", MOD_EQ: "%=", AND_EQ: "&=", OR_EQ: "|=", XOR_EQ: "^=",
  LSH_EQ: "<<=", RSH_EQ: ">>=", MULTISET_START: "(<", MULTISET_END: ">)",
};
const TOKEN_NODES: Readonly<Record<string, string>> = {
  TOK_IDENTIFIER: "identifier", TOK_NUMBER: "integer_literal", TOK_FLOAT: "float_literal", TOK_STRING: "string_literal",
};

/** The token that "syntax error, unexpected TOK_INT_ID" names. */
const unexpected: Rule = (node, { message }) => {
  const [, quoted, token] = /unexpected (?:'(.+?)'|(TOK_\w+))/.exec(message) ?? [];
  const type = TOKEN_NODES[token];
  if (type !== undefined) return node.type === type ? span(node) : null;
  const word = token?.replace(/^TOK_|_ID$/g, "");
  const text = quoted ?? SYMBOLS[word] ?? word?.toLowerCase();
  return node.childCount === 0 && !node.isMissing && node.text === text ? span(node) : null;
};

/** The character that "Illegal character '$'" names. */
const quotedText: Rule = (node, { message }) => {
  const text = /'(.+)'/.exec(message)?.[1];
  return node.childCount === 0 && node.text === text ? span(node) : null;
};

const operatorIs = (...operators: string[]): Rule => node =>
  node.childCount === 3 && operators.includes(node.child(1)?.type ?? "") ? span(node) : null;

const operand = (operator: string): Rule => node => node.child(0)?.type === operator ? span(node) : null;

// ---------------------------------------------------------------------------
// The rules
// ---------------------------------------------------------------------------

const index: Rule = node =>
  node.type === "postfix_expr" && /^(?:\[|->|\.)$/.test(node.child(1)?.type ?? "") ? span(node) : null;
/** `Module.Class` where a type is expected. */
const dottedType: Rule = node => node.type === "id_type" && node.text.includes(".") ? span(node) : null;
const returned: Rule = node => {
  if (node.type !== "return_statement") return null;
  const value = node.childForFieldName("value");
  return value ? { ...span(value), value } : span(node);
};
const inherited = nodeOf("inherit_decl import_decl", "path");
const looped = nodeOf("foreach_statement", "iterator");
const caseLabel = nodeOf("case_clause", "value");
const constantValue = nodeOf("constant_decl", "value");

const RULES: Readonly<Record<string, Rule>> = {
  "bad-argument-type": argument,
  "strict-argument-type": argument,
  "bad-assignment-type": assignment,
  "strict-assignment-type": assignment,
  "void-assignment": assignedValue,
  "multi-assignment-count": assignment,
  "illegal-lvalue": node => node.type === "assign_expr" && node.childCount === 3 ? spanOf(node.child(0)) : null,
  "void-call": callee,
  "not-a-function": callee,
  "deprecated": deprecatedUse,
  "wrong-return-type": returned,
  "return-without-value": returned,
  "void-return": returned,
  "syntax-error": unexpected,
  "illegal-character": quotedText,
  "invalid-digits": nodeOf("integer_literal"),
  "illegal-index": anyOf(index, dottedType),
  "indexing-mixed": index,
  "void-index": index,
  "invalid-range": index,
  "suspicious-range": index,
  "automap-non-array": index,
  "invalid-soft-cast": nodeOf("soft_cast_expr"),
  "redundant-soft-cast": nodeOf("soft_cast_expr"),
  "void-cast": nodeOf("cast_expr"),
  "bad-splice": operand("@"),
  "division-by-zero": operatorIs("/", "%"),
  "void-condition": nodeOf("if_statement while_statement do_while_statement for_statement cond_expr", "condition"),
  "void-loop": looped,
  "foreach-maybe-array": looped,
  "foreach-type-mismatch": (node, { message }) =>
    node.type === "foreach_lvalues" ? spanOf(node.childForFieldName(message.includes(" index ") ? "key" : "value")) : null,
  "case-not-constant": caseLabel,
  "case-type-mismatch": caseLabel,
  "duplicate-case": caseLabel,
  "unequal-replace": node => calleeName(node)?.text === "replace" ? spanOf(calleeName(node)) : null,
  "outside-loop-or-switch": nodeOf("break_statement continue_statement"),
  "constant-evaluation-failed": anyOf(constantValue, nodeOf("id_type this_program")),
  "not-constant": constantValue,
  "not-a-program": anyOf(inherited, nodeOf("id_type")),
  "object-as-type": nodeOf("id_type"),
  "cyclic-dependency": inherited,
  "module-not-found": inherited,
  "program-not-found": inherited,
  "bad-format-string": nodeOf("string_literal"),
  "argument-after-rest": nodeOf("parameters"),
  "missing-argument-name": (node, { message }) => node.type === "parameters"
    ? spanOf(node.children.filter(child => child?.type === "parameter")[Number(/argument (\d+)/.exec(message)?.[1])]) : null,
};

/** Bound on the nodes read for one message; a line of 500 characters has about 3,000. */
const NODES_MAX = 20_000;

/** The place on `row` this message is about, or null when no rule finds one. */
export function placeOf(tree: Tree, row: number, code: string, diagnostic: PikeDiagnostic): Span | null {
  const rule = RULES[code];
  if (!rule) return null;
  const found: Span[] = [];
  const broken: Point[] = [];
  const nodes: Node[] = [tree.rootNode];
  for (let read = 0; read < NODES_MAX; read++) {
    const node = nodes.pop();
    if (!node) break;
    if (node.startPosition.row > row || node.endPosition.row < row) continue;
    if (node.isError || node.isMissing) broken.push(node.startPosition);
    const place = rule(node, diagnostic, row);
    if (place) found.push(...[place].flat().filter(({ start }) => start.row === row));
    for (const child of node.children) if (child) nodes.push(child);
  }
  return cover(code === "syntax-error" ? firstAfter(found, broken) : fitting(found, diagnostic));
}

/** Of several places, those that agree with the types in the message. */
function fitting(all: Span[], { message, expected_type, actual_type }: PikeDiagnostic): Span[] {
  const likely = all.filter(({ unlikely }) => !unlikely);
  const spans = likely.length > 0 ? likely : all;
  const expected = expected_type ?? /a variable of type (.+)\.$/.exec(message)?.[1];
  const ofType = spans.filter(({ type }) => type !== undefined && type === expected);
  const candidates = ofType.length > 0 ? ofType : spans;
  const actual = actual_type?.match(/^\w+/)?.[0];
  const ofValue = candidates.filter(({ value }) => actual === undefined || [undefined, actual].includes(literalType(value)));
  return ofValue.length > 0 ? ofValue : candidates;
}

const LITERALS: [RegExp, string][] = [
  [/^"/, "string"], [/^\d+\.\d/, "float"], [/^\d+$/, "int"], [/^\(\{/, "array"], [/^\(\[/, "mapping"], [/^\(</, "multiset"],
];
const literalType = (value: Node | undefined): string | undefined =>
  value && LITERALS.find(([start]) => start.test(value.text))?.[1];

const before = (a: Point, b: Point): boolean => a.row < b.row || (a.row === b.row && a.column < b.column);

/** Of several `;`, the one where the other parser, tree-sitter, met the same error. */
function firstAfter(spans: Span[], broken: Point[]): Span[] {
  if (broken.length === 0) return spans;
  const error = broken.reduce((first, point) => before(point, first) ? point : first);
  const after = spans.filter(({ start }) => !before(start, error));
  return after.length === 0 ? spans : [after.reduce((first, one) => before(one.start, first.start) ? one : first)];
}

function cover(spans: Span[]): Span | null {
  if (spans.length === 0) return null;
  return spans.reduce((all, { start, end }) => ({
    start: before(start, all.start) ? start : all.start,
    end: before(all.end, end) ? end : all.end,
  }));
}

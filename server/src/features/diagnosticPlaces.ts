/**
 * The part of a line that a compiler message without a name is about (#230).
 *
 * "Bad type in assignment." is about an assignment, "Bad argument 2 to f." about
 * the second argument of a call of `f`. Each code has a rule that finds such
 * nodes on the reported line: the candidates. The names, numbers and types in
 * the message leave out those it cannot be about. diagnosticPlacing.ts then
 * chooses among the rest.
 */

import type { Node, Point } from "web-tree-sitter";
import type { Tree } from "../parser";
import type { PikeDiagnostic } from "./pikeWorkerTypes";
import { spelling } from "./diagnosticRanges";

export interface Span {
  start: Point;
  end: Point;
  /** What the rule matched. */
  node: Node;
  /** The declared type of what is assigned to. */
  type?: string;
  /** What is assigned, returned or passed. */
  value?: Node;
  /** The message fits this place better than one without the mark. */
  better?: boolean;
}
type Rule = (node: Node, diagnostic: PikeDiagnostic, row: number) => Span | Span[] | null;

const span = (from: Node, to: Node = from): Span => ({ start: from.startPosition, end: to.endPosition, node: from });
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

const isCall = (node: Node | null): boolean => node?.type === "postfix_expr" && node.child(1)?.type === "(";

/** The last name before the `(` of a call: `map` in `Array.map(a)`. */
function calleeName(node: Node): Node | null {
  if (!isCall(node)) return null;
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
  const value = argumentsOf(node)[at];
  return value ? { ...span(value), value } : span(node);
};

const argumentsOf = (call: Node): Node[] => listItems(call.children.find(child => child?.type === "argument_list"));

/** "Too few arguments to f (got 1)." is about a call of `f` with one, "(expected 2 arguments)" about one with more than two. */
const argumentCount: Rule = (node, { message }) => {
  const [, name, got, expected] = /^Too (?:few|many) arguments to (\S+)(?: \((?:got (\d+)|expected (\d+) arguments?)\))?/.exec(message) ?? [];
  const called = calleeName(node);
  if (name === undefined || called?.text !== name) return null;
  const count = argumentsOf(node).length;
  return { ...span(called), better: got !== undefined ? count === Number(got) : count > Number(expected) };
};

/** What is called. The result of another call has no name of its own. */
const callee: Rule = (node, { message }) => {
  const called = calleeName(node);
  if (!called) return null;
  const result = node.child(0);
  if (result && isCall(result)) return { ...span(result), better: message.startsWith("Calling a void") };
  return { ...span(called), better: message.endsWith("value local variable.") && isLocal(called) };
};

/** Whether the function around the name declares a variable of that name. */
function isLocal(name: Node): boolean {
  let scope: Node | null = name;
  // Bounded: each step moves to the parent in a finite syntax tree.
  while (scope && scope.type !== "function_decl") scope = scope.parent;
  return scope?.descendantsOfType(["local_declaration", "for_init_decl", "typed_lvalue", "parameter"])
    .some(declaration => declaration?.childrenForFieldName("name").some(declared => declared?.text === name.text)) ?? false;
}

/**
 * What "Calling a deprecated value." and "Using deprecated int value." can be
 * about. deprecatedMessages.ts leaves out the names that the lint rule knows.
 */
const deprecatedUse: Rule = (node, { message }) => {
  if (message.startsWith("Calling")) return spanOf(calleeName(node));
  if (node.type === "postfix_expr" && /^(?:->|\.)$/.test(node.child(1)?.type ?? "")) {
    // Neither the module of `SSL.Context` nor the called `Context` is the value used.
    const isReceiver = node.parent?.type === "postfix_expr" && /^[(.]$/.test(node.parent.child(1)?.type ?? "");
    return isReceiver ? null : spanOf(node.lastChild);
  }
  // A deprecated variable that has a value where it is declared.
  const isMarked = node.parent?.children.some(child => child?.type === "modifier" && child.text === "__deprecated__");
  return isMarked ? spanOf(node.childForFieldName("name")) : null;
};

// ---------------------------------------------------------------------------
// Assignments
// ---------------------------------------------------------------------------

const VARIABLES = ["local_declaration", "variable_decl", "for_init_decl"];
const DECLARATIONS = new Set([...VARIABLES, "constant_decl", "cond_decl"]);
const ASSIGNS = /^(?:[-+*/%&|^]|<<|>>|\*\*)?=$/;

/** `x = value`. Pike reports the line of the value, which may be below that of the name. */
const assignment: Rule = (node, _diagnostic, row) => {
  const operator = node.children.findIndex(child => child !== null && ASSIGNS.test(child.type));
  if (operator < 0) return null;
  if (DECLARATIONS.has(node.type)) return declaredAssignments(node, row);
  const [target, value] = [node.child(operator - 1), node.child(operator + 1)];
  if (!target || !value) return null;
  // The value of a statement is all of it below the name.
  return { ...(target.startPosition.row === row ? span(target, value) : span(value)), node, value };
};

/** One declaration can hold several: `int a = 1, b = "x";`. */
function declaredAssignments(node: Node, row: number): Span[] {
  const type = node.childForFieldName("type")?.text;
  return node.childrenForFieldName("value").flatMap(value => {
    if (!value || value.startPosition.row > row || value.endPosition.row < row) return [];
    const name = value.previousSibling?.previousSibling;
    return [{ ...(name?.startPosition.row === row ? span(name, value) : span(value)), type, value }];
  });
}

const assignedValue: Rule = (node, diagnostic, row) =>
  [assignment(node, diagnostic, row) ?? []].flat().flatMap(({ value }) => value ? [{ ...span(value), value }] : []);
const compoundAssignment: Rule = (node, diagnostic, row) =>
  node.children.some(child => child && child.type !== "=" && ASSIGNS.test(child.type)) ? assignment(node, diagnostic, row) : null;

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

const TOKEN_TYPES: ReadonlySet<string> = new Set(Object.values(TOKEN_NODES));
const namesNoToken = (message: string): boolean => message.trim() === "syntax error";
const isToken = (node: Node): boolean =>
  TOKEN_TYPES.has(node.type) || (node.childCount === 0 && node.endIndex > node.startIndex && !node.type.endsWith("comment"));

/**
 * The token that "syntax error, unexpected TOK_INT_ID" names. Pike 8.0.1956 says
 * "syntax error" only: any token may be meant, and stoppedAt chooses.
 */
const unexpected: Rule = (node, { message }) => {
  if (namesNoToken(message)) return isToken(node) ? span(node) : null;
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

/** The keyword that "Case outside switch." starts with. */
const firstWord: Rule = (node, { message }) =>
  node.childCount === 0 && node.text === /^\w+/.exec(message)?.[0].toLowerCase() ? span(node) : null;

/** The number with the digit of "Illegal octal digit '9'." */
const octalNumber: Rule = (node, { message }) => {
  const digit = /'(\d)'/.exec(message)?.[1];
  if (node.type !== "integer_literal" || message.includes("escape")) return null;
  return digit === undefined || new RegExp(`^0[0-7]*${digit}`).test(node.text) ? span(node) : null;
};

/** The string with the format that "z is not a format" names, or any with a format. */
const formatString: Rule = (node, { message }) => {
  if (node.type !== "string_literal") return null;
  const letter = /, (\w) is not a format/.exec(message)?.[1];
  return { ...span(node), better: letter ? new RegExp(`%[^a-zA-Z%]*${letter}`).test(node.text) : node.text.includes("%") };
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
/** A label that another one before it in the same `switch` has too. */
const secondLabel: Rule = (node, { message }) => {
  if (node.type !== (message.includes("default") ? "default_clause" : "case_clause")) return null;
  const label = node.childForFieldName("value") ?? node.child(0);
  const isSecond = node.parent?.children.some(other =>
    other?.type === node.type && other.startIndex < node.startIndex && (other.childForFieldName("value") ?? other.child(0))?.text === label?.text);
  return label ? { ...span(label), better: isSecond } : null;
};
/** The second declaration of the name in the message. */
const secondDeclaration: Rule = (node, { message, line }) => {
  const [, name, previous] = /^(?:Duplicate local variable |Variable |Identifier )(\S+?)(?:,| appears| defined)(?:.* on line (\d+))?/s.exec(message) ?? [];
  if (node.type !== "identifier" || !spelling(name ?? "").test(node.text)) return null;
  const isName = node.parent?.childrenForFieldName("name").some(child => child?.id === node.id);
  if (!isName || !/_decl(?:aration)?$|^parameter$/.test(node.parent?.type ?? "")) return null;
  const isOnFirstLine = previous !== undefined && Number(previous) !== line;
  return { ...span(node), better: isOnFirstLine || message.startsWith("Identifier") || hasEarlierOnLine(node) };
};
const hasEarlierOnLine = (name: Node): boolean =>
  scopeOf(name).descendantsOfType("identifier", { row: name.startPosition.row, column: 0 }, name.startPosition)
    .some(other => other !== null && other.id !== name.id && other.text === name.text && other.startIndex < name.startIndex);
/** The parameters, or the block, with the declaration. */
const scopeOf = (name: Node): Node => name.parent?.parent ?? name;
/** The path of an `inherit`; that of the file, when the message names one. */
const failedFile: Rule = (node, { related, message }, row) => {
  const place = inherited(node, { line: row + 1, message, severity: "error" }, row);
  const file = related?.find(({ path }) => path !== undefined)?.file ?? /^Cast "([^"]*)"/.exec(message)?.[1];
  return place && !Array.isArray(place) ? { ...place, better: file !== undefined && place.node.text.includes(file) } : null;
};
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
  "too-few-arguments": argumentCount,
  "too-many-arguments": argumentCount,
  "wrong-return-type": returned,
  "return-without-value": returned,
  "void-return": returned,
  "syntax-error": unexpected,
  "illegal-character": quotedText,
  "invalid-digits": octalNumber,
  "illegal-index": anyOf(index, dottedType),
  "indexing-mixed": index,
  "void-index": index,
  "invalid-range": index,
  "suspicious-range": index,
  "automap-non-array": index,
  "invalid-soft-cast": anyOf(nodeOf("soft_cast_expr"), compoundAssignment),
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
  "duplicate-case": secondLabel,
  "duplicate-definition": secondDeclaration,
  "unequal-replace": node => calleeName(node)?.text === "replace" ? spanOf(calleeName(node)) : null,
  "outside-loop-or-switch": firstWord,
  "constant-evaluation-failed": anyOf(constantValue, nodeOf("id_type this_program")),
  "not-constant": anyOf(constantValue, nodeOf("enum_member", "value")),
  "not-a-program": anyOf(inherited, nodeOf("id_type")),
  "object-as-type": nodeOf("id_type"),
  "cyclic-dependency": inherited,
  "module-not-found": inherited,
  "program-not-found": inherited,
  "compilation-failed": failedFile,
  "bad-format-string": formatString,
  "argument-after-rest": nodeOf("parameters"),
  "missing-argument-name": (node, { message }) => node.type === "parameters"
    ? spanOf(node.children.filter(child => child?.type === "parameter")[Number(/argument (\d+)/.exec(message)?.[1])]) : null,
};

/** Bound on the nodes read for one message; a line of 500 characters has about 3,000. */
const NODES_MAX = 20_000;
/** Only hold statements and declarations. No message is about one, and a rule that reads its children would read them all. */
const LISTS: ReadonlySet<string> = new Set(["program", "class_body", "block"]);

/** The places on `row`, with the text `line`, this message can be about, from left to right. None when its code has no rule. */
export function candidatesFor(tree: Tree, row: number, line: string, code: string, diagnostic: PikeDiagnostic): Span[] {
  const rule = RULES[code];
  if (!rule) return [];
  const found: Span[] = [];
  const broken: Node[] = [];
  const whole = nodeOfRow(tree, row, line);
  const nodes: Node[] = [whole];
  // What the row is only a part of. Going down from the root would read each of the file's declarations.
  // Bounded: each step moves to the parent in a finite syntax tree.
  for (let around = whole.parent; around; around = around.parent) {
    if (!LISTS.has(around.type)) found.push(...[rule(around, diagnostic, row) ?? []].flat());
  }
  for (let read = 0; read < NODES_MAX; read++) {
    const node = nodes.pop();
    if (!node) break;
    if (node.startPosition.row > row || node.endPosition.row < row) continue;
    if (node.isError || node.isMissing) broken.push(node);
    found.push(...[rule(node, diagnostic, row) ?? []].flat());
    for (const child of node.children) if (child) nodes.push(child);
  }
  // Pike gives the last line of a value that has several.
  const starting = found.filter(({ start }) => start.row === row);
  const spans = (starting.length > 0 ? starting : found.filter(({ start, end }) => start.row < row && end.row === row))
    .sort((a, b) => before(a.start, b.start) ? -1 : before(b.start, a.start) ? 1 : 0);
  if (code === "syntax-error") {
    const error = broken.reduce<Node | null>((first, one) => first && first.startIndex <= one.startIndex ? first : one, null);
    return namesNoToken(diagnostic.message) ? stoppedAt(spans, error, row) : firstAfter(spans, error);
  }
  const better = spans.filter(place => place.better);
  return fitting(better.length > 0 ? better : spans, diagnostic, tree);
}

/** The smallest node with everything on the row in it. */
function nodeOfRow(tree: Tree, row: number, line: string): Node {
  const start = { row, column: Math.max(0, line.search(/\S/)) };
  return tree.rootNode.descendantForPosition(start, { row, column: line.trimEnd().length }) ?? tree.rootNode;
}

/** Of several places, those that agree with the types in the message. */
function fitting(spans: Span[], { message, expected_type, actual_type }: PikeDiagnostic, tree: Tree): Span[] {
  if (spans.length < 2) return spans;
  const [, strictActual, strictExpected] = /^An expression of type (.+) cannot be assigned to a variable of type (.+)\.$/s.exec(message) ?? [];
  const expected = expected_type ?? strictExpected;
  const ofType = spans.filter(({ type }) => type !== undefined && type === expected);
  const candidates = ofType.length > 0 ? ofType : spans;
  const actual = actual_type ?? strictActual;
  if (actual === undefined) return candidates;
  const possible = candidates.map(place => ({ place, fits: valueFits(place.value, actual, tree) })).filter(({ fits }) => fits !== false);
  const certain = possible.filter(({ fits }) => fits);
  const ofValue = (certain.length > 0 ? certain : possible).map(({ place }) => place);
  return ofValue.length > 0 ? ofValue : candidates;
}

const LITERALS: [RegExp, string][] = [
  [/^"/, "string"], [/^\d+\.\d/, "float"], [/^\d+$/, "int"], [/^\(\{/, "array"], [/^\(\[/, "mapping"], [/^\(</, "multiset"],
];

/** Whether the value can have the type that Pike got; undefined when only Pike knows. */
function valueFits(value: Node | undefined, actual: string, tree: Tree): boolean | undefined {
  const text = value?.text ?? "";
  const kind = /^\w+/.exec(actual)?.[0];
  const literal = LITERALS.find(([start]) => start.test(text))?.[1];
  if (literal === undefined) return /^\w+$/.test(text) && declaredTypeOf(text, tree) === kind ? true : undefined;
  if (literal !== kind) return false;
  // `string(97..99)` is a string from "a" to "c", `int(2..2)` a 2.
  const [, low, high] = /^\w+\((\d+)\.\.(\d+)\)$/.exec(actual) ?? [];
  if (low === undefined || text.includes("\\")) return true;
  const values = literal === "int" ? [Number(text)] : [...text.slice(1, -1)].map(character => character.codePointAt(0)!);
  return Math.min(...values) === Number(low) && Math.max(...values) === Number(high);
}

/** The first word of the type of the one variable with this name; undefined when there are more. */
function declaredTypeOf(name: string, tree: Tree): string | undefined {
  const declarations = tree.rootNode.descendantsOfType([...VARIABLES, "parameter"])
    .filter(node => node?.childrenForFieldName("name").some(declared => declared?.text === name));
  return declarations.length === 1 ? /^\w+/.exec(declarations[0]?.childForFieldName("type")?.text ?? "")?.[0] : undefined;
}

export const before = (a: Point, b: Point): boolean => a.row < b.row || (a.row === b.row && a.column < b.column);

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

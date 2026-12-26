/** What one place in the code does to the variable it names. Reads the tree alone. */

import type { Node } from "web-tree-sitter";

/** `x = expression`, or an `x` that `foreach` gives the elements of the expression, one after the other. */
export interface Assignment { expression: Node; isIterated: boolean }

/** Parents looked at from a name up. */
const LEVELS_MAX = 400;
/** Levels from a function down to a name. An arm of an `else if` chain takes two, a function in a function twenty. */
const DEPTH_MAX = 10_000;
/** Parents remembered: 50 levels above each of 400 names, for the few variables of a function that an expression names. */
const PARENTS_MAX = 100_000;

/**
 * The parents of some nodes of a function. The parser looks for a parent from
 * the root of the file each time, which is slow for each level of each name;
 * this goes down to a node once and remembers the way.
 */
export class Parents {
  private readonly found = new Map<number, Node>();
  private readonly way: Node[];

  constructor(scope: Node) {
    this.way = [scope];
  }

  /** Quickest in the order of the text, where two nodes share the most of the way. False when the node is too deep. */
  add(node: Node): boolean {
    const last = (): Node => this.way[this.way.length - 1];
    while (this.way.length > 1 && (node.startIndex < last().startIndex || node.endIndex > last().endIndex)) this.way.pop();
    while (this.way.length <= DEPTH_MAX) {
      if (last().id === node.id) return true;
      const child = last().childWithDescendant(node);
      if (!child) return false;
      // What is forgotten is asked of the parser again.
      if (this.found.size >= PARENTS_MAX) this.found.clear();
      this.found.set(child.id, last());
      this.way.push(child);
    }
    return false;
  }

  of(node: Node): Node | null {
    return this.found.get(node.id) ?? node.parent;
  }
}

/** Functions and classes inside a function. What they do runs when they are called. */
export function isClosure(node: Node, parents: Parents): boolean {
  if (node.type === "lambda_expr" || node.type === "local_function_decl" || node.type === "class_decl" || node.type === "anon_class") return true;
  // `call(x) { … }` passes a function.
  return node.type === "block" && parents.of(node)?.type === "postfix_expr";
}

/**
 * What the name does to its variable: nothing (null), give it a value, something
 * else that changes it ("unknown"), or declare another variable ("declared").
 */
export function assignmentAt(name: Node, declaration: Node, parents: Parents): Assignment | "unknown" | "declared" | null {
  const whole = unwrapped(name, parents);
  const parent = parents.of(whole);
  if (!parent) return "unknown";
  if (DECLARATIONS.has(parent.type) && whole.id === name.id) {
    const previous = name.previousSibling;
    const isDeclaring = previous !== null && previous.type !== "=" && previous.type !== "..";
    if (isDeclaring) return name.id === declaration.id ? declared(name, parent, parents) : "declared";
  }
  if (NAMING.has(parent.type) && name.id !== declaration.id) return "declared";
  switch (parent.type) {
    case "assign_expr": {
      if (parent.child(0)?.id !== whole.id) return null;
      const expression = parent.child(2);
      return parent.child(1)?.type === "=" && expression ? { expression, isIterated: false } : "unknown";
    }
    case "postfix_expr": case "unary_expr":
      return parent.children.some(({ type }) => type === "++" || type === "--") ? "unknown" : null;
    // The first is read from, the second the format.
    case "sscanf_expr": return parent.children.filter(({ isNamed }) => isNamed).findIndex(({ id }) => id === whole.id) > 1 ? "unknown" : null;
    case "foreach_lvalues": return iteratedOver(whole, parent);
    default: return isInTargets(parent) ? "unknown" : null;
  }
}

/** The expression that is this name alone: each level of precedence wraps it once. */
function unwrapped(name: Node, parents: Parents): Node {
  let node = name;
  for (let level = 0; level < LEVELS_MAX; level++) {
    const parent = parents.of(node);
    if (parent?.childCount !== 1) break;
    node = parent;
  }
  return node;
}

const DECLARATIONS: ReadonlySet<string> = new Set(["local_declaration", "for_init_decl", "cond_decl", "typed_lvalue", "parameter"]);
/** They name a function, a class or a constant, each by its first name. */
const NAMING: ReadonlySet<string> = new Set(["local_function_decl", "class_decl", "constant_decl", "typedef_decl", "enum_member"]);

/** The value the variable is declared with. Without one there is nothing to read from it yet. */
function declared(name: Node, parent: Node, parents: Parents): Assignment | "unknown" {
  // A default is what it has only when the caller gives nothing.
  if (parent.type === "parameter") return "unknown";
  if (parent.type === "typed_lvalue") {
    const lvalues = parents.of(parent);
    return lvalues?.type === "foreach_lvalues" ? iteratedOver(parent, lvalues) : "unknown";
  }
  const expression = name.nextSibling?.type === "=" ? name.nextSibling.nextSibling : null;
  return expression ? { expression, isIterated: false } : "unknown";
}

/** `foreach (list, x)`, and `foreach (list; index; x)`. */
function iteratedOver(lvalue: Node, lvalues: Node): Assignment | "unknown" {
  const expression = lvalues.previousSibling;
  const separators = lvalues.children.filter(({ type, startIndex }) => (type === ";" || type === ",") && startIndex < lvalue.startIndex);
  const isValue = separators.length === 1 ? separators[0].type === "," : separators.length === 2;
  return expression && isValue ? { expression, isIterated: true } : "unknown";
}

/** Whether the parent of a name is `[x, y] = …`, or a `foreach` over lists. */
function isInTargets(parent: Node): boolean {
  let at: Node | null = parent;
  // In an index or a call it is read.
  for (let level = 0; at?.type === "comma_expr" && level < LEVELS_MAX; level++) at = at.parent;
  return at?.type === "array_destructure";
}

/** Statements that end the block they are in. A function called `error` need not. */
const LEAVING: ReadonlySet<string> = new Set(["return_statement", "break_statement", "continue_statement"]);

/** Does no path go from the end of the statement to the one after it? */
export function leavesBlock(statement: Node): boolean {
  if (LEAVING.has(statement.type)) return true;
  if (statement.type !== "block") return false;
  // Before the `}`. Behind it nothing runs, so what else is in the block does not matter.
  const last = statement.child(statement.childCount - 2);
  return last !== null && LEAVING.has(last.type);
}

/**
 * Does `node` run whenever `within` does? `isTrue` says that `within` is a
 * condition known to have been true (or false): then what it takes for that ran.
 */
export function isAlwaysRun(node: Node, within: Node, isTrue: boolean | null, parents: Parents): boolean {
  let isKnown = true;
  for (let at = node, level = 0; at.id !== within.id && level < LEVELS_MAX; level++) {
    const parent = parents.of(at);
    if (!parent) return false;
    const isFirst = parent.child(0)?.id === at.id;
    if (parent.type === "land_expr" && !isFirst && !(isTrue === true && isOutermost(parent, within, "land_expr", parents))) isKnown = false;
    if (parent.type === "lor_expr" && !isFirst && !(isTrue === false && isOutermost(parent, within, "lor_expr", parents))) isKnown = false;
    if (parent.type === "cond_expr" && !isFirst) isKnown = false;
    if (SOMETIMES.has(parent.type) && !isUnconditionalPart(at, parent)) isKnown = false;
    if (isClosure(parent, parents)) isKnown = false;
    at = parent;
  }
  return isKnown;
}

/** Is it `a && b && c` up to the whole condition? */
function isOutermost(node: Node, within: Node, type: string, parents: Parents): boolean {
  let at: Node | null = node;
  for (let level = 0; at && level < LEVELS_MAX; level++) {
    if (at.childCount > 1 && at.type !== type && at.type !== "primary_expr") return false;
    if (at.id === within.id) return true;
    at = parents.of(at);
  }
  return false;
}

const SOMETIMES: ReadonlySet<string> = new Set([
  "if_statement", "while_statement", "do_while_statement", "for_statement", "foreach_statement", "switch_statement",
  "catch_expr", "gauge_expr", "typeof_expr", "macro_invocation", "macro_invocation_stmt", "macro_argument_list",
]);

/** The condition of an `if`, `while` or `switch`, and what a `for` begins with or a `foreach` iterates over. */
function isUnconditionalPart(part: Node, statement: Node): boolean {
  return statement.type !== "do_while_statement" && part.previousSibling?.type === "(" && statement.type.endsWith("_statement");
}

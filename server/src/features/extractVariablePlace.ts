/**
 * Where a selected expression can be declared as a variable.
 *
 * The declaration goes in front of the statement around the expression, so the
 * expression must be evaluated exactly once, unconditionally, whenever that
 * statement runs. The shapes that guarantee it are listed; any other declines.
 */

import type { Node } from "web-tree-sitter";
import { isAccessOperator } from "./expressionType";

export interface ExtractionPlace {
  statement: Node;
  /** The token a `{` goes behind when the statement is a body without braces. */
  openAfter: Node | null;
}

/** Expressions that evaluate every operand, once. */
const STRICT_EXPRESSIONS: ReadonlySet<string> = new Set([
  "comma_expr", "assign_expr", "bitor_expr", "bitxor_expr", "bitand_expr", "eq_expr", "rel_expr",
  "shift_expr", "add_expr", "mul_expr", "unary_expr", "postfix_expr", "primary_expr", "cast_expr",
  "soft_cast_expr", "array_literal", "mapping_literal", "mapping_pair", "multiset_literal",
  "argument_list",
]);

/** Expressions that may skip every operand but the first. */
const LAZY_EXPRESSIONS: ReadonlySet<string> = new Set(["lor_expr", "land_expr", "cond_expr"]);

const DECLARING: ReadonlySet<string> = new Set(["local_declaration", "cond_decl", "for_init_decl"]);

/** Statements whose own expression runs once; the loops are checked apart. */
const STATEMENTS: ReadonlySet<string> = new Set([
  "expression_statement", "return_statement", "local_declaration", "if_statement",
  "switch_statement", "for_statement", "foreach_statement",
]);

const LOOPS_AND_BRANCHES: ReadonlySet<string> = new Set([
  "if_statement", "for_statement", "foreach_statement", "while_statement", "do_while_statement",
]);

const FUNCTIONS: ReadonlySet<string> = new Set(["function_decl", "local_function_decl", "lambda_expr"]);

/** Pike runs these calls while it compiles, so their arguments must be constant. */
const COMPILE_TIME_CALLS: ReadonlySet<string> = new Set(["static_assert", "_Static_assert"]);

/** The nodes from `node` up to and including `last`. */
export function pathUp(node: Node, last: Node): Node[] {
  const path = [node];
  // Bounded by the depth of the tree.
  for (let at: Node | null = node; at && at.id !== last.id; at = at.parent) {
    if (at.parent) path.push(at.parent);
  }
  return path;
}

/** The function whose local variables a statement can use, lambdas included. */
export function outermostFunction(statement: Node): Node | null {
  let outermost: Node | null = null;
  // Bounded by the depth of the tree.
  for (let at: Node | null = statement; at && at.type !== "class_body"; at = at.parent) {
    if (FUNCTIONS.has(at.type)) outermost = at;
  }
  return outermost;
}

/** An identifier that names a member, as `size` in `list->size`. */
export function isMemberName(identifier: Node): boolean {
  return isAccessOperator(identifier.previousSibling);
}

/** The place for a declaration of `selected`, or null when there is none. */
export function extractionPlace(selected: Node): ExtractionPlace | null {
  const statement = enclosingStatement(selected);
  if (!statement?.parent || statement.hasError || !outermostFunction(statement)) return null;
  if (isWrittenTo(selected) || isDiscarded(selected)) return null;
  if (isReturnedFromVoid(selected, statement)) return null;
  if (usesNameItDeclares(selected, statement)) return null;
  if (statement.parent.type === "block") return { statement, openAfter: null };
  if (!LOOPS_AND_BRANCHES.has(statement.parent.type)) return null;
  const openAfter = tokenBefore(statement);
  return openAfter ? { statement, openAfter } : null;
}

function enclosingStatement(selected: Node): Node | null {
  let child = selected;
  // Bounded by the depth of the tree.
  for (let parent = child.parent; parent; parent = child.parent) {
    if (!runsOnceFirst(parent, child)) return null;
    if (STATEMENTS.has(parent.type)) return parent;
    child = parent;
  }
  return null;
}

/** Does `parent` evaluate `child` once, whatever its other parts are? */
function runsOnceFirst(parent: Node, child: Node): boolean {
  const isFirst = parent.child(0)?.id === child.id;
  if (LAZY_EXPRESSIONS.has(parent.type)) return isFirst;
  if (parent.type === "postfix_expr") return isFirst || !COMPILE_TIME_CALLS.has(parent.child(0)?.text ?? "");
  if (STRICT_EXPRESSIONS.has(parent.type) || DECLARING.has(parent.type)) return true;
  // The initializer; the condition and the increment run once a round.
  if (parent.type === "for_statement") return child.previousSibling?.type === "(";
  if (parent.type === "foreach_statement") return child.previousSibling?.type === "(";
  return STATEMENTS.has(parent.type);
}

/**
 * Is the expression, or a part of it, the target of an assignment? Writing to a
 * copy is not enough: a string indexed through another variable stays as it was.
 */
function isWrittenTo(selected: Node): boolean {
  let child = selected;
  // Bounded by the depth of the tree.
  for (let parent = child.parent; parent; parent = child.parent) {
    if (parent.childCount > 1) {
      const isFirst = parent.child(0)?.id === child.id;
      const operator = parent.child(isFirst ? 1 : 0)?.type ?? "";
      if (operator === "++" || operator === "--") return true;
      if (parent.type === "assign_expr") return isFirst;
      const isBase = parent.type === "postfix_expr" && isFirst && operator !== "(";
      if (!isBase && parent.type !== "primary_expr") return false;
    }
    child = parent;
  }
  return false;
}

/** Is the value thrown away? Then it may be void, and naming it says nothing. */
function isDiscarded(selected: Node): boolean {
  let child = selected;
  let isOperand = false;
  // Bounded by the depth of the tree.
  for (let parent = child.parent; parent; parent = child.parent) {
    if (parent.type === "comma_expr") isOperand ||= parent.childCount > 1;
    else if (parent.type === "primary_expr" && isOperand) return true;
    else if (parent.type === "expression_statement" || parent.type === "for_statement") return true;
    else if (parent.childCount > 1 && parent.type !== "primary_expr") return false;
    else if (parent.type === "argument_list") return false;
    child = parent;
  }
  return false;
}

/** A `void` function may `return 0;`, and nothing else. */
function isReturnedFromVoid(selected: Node, statement: Node): boolean {
  if (statement.type !== "return_statement" || statement.child(1)?.id !== outermostSpan(selected).id) return false;
  let at: Node | null = statement;
  // Bounded by the depth of the tree.
  while (at && !FUNCTIONS.has(at.type)) at = at.parent;
  return at?.children.find(child => child.type === "type")?.text === "void";
}

/** The highest node with the same text: precedence levels wrap one child. */
function outermostSpan(node: Node): Node {
  let at = node;
  // Bounded by the depth of the tree.
  while (at.parent?.childCount === 1) at = at.parent;
  return at;
}

/** `int x = 1, y = x + 1;` — in front of the statement there is no `x`. */
function usesNameItDeclares(selected: Node, statement: Node): boolean {
  const declaring = pathUp(selected, statement).filter(node => DECLARING.has(node.type));
  const names = new Set(declaring.flatMap(node =>
    node.children.filter(child => child.type === "identifier").map(child => child.text)));
  if (names.size === 0) return false;
  return selected.descendantsOfType("identifier").some(use => names.has(use.text) && !isMemberName(use));
}

/** The `)`, `else` or `do` in front of a body, skipping comments. */
function tokenBefore(body: Node): Node | null {
  let before = body.previousSibling;
  // Bounded by the children of one statement.
  while (before && /_comment$/.test(before.type)) before = before.previousSibling;
  return before && [")", "else", "do"].includes(before.type) ? before : null;
}

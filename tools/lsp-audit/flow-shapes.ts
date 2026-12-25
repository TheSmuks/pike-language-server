/**
 * Member accesses about whose receiver a statement of the same function says
 * something (#313), found by rules of their own: nothing here is shared with
 * the server's `variableFlow.ts` and `mappingKeys.ts`, which it checks.
 *
 * - `assignment`: `x = E;` or `T x = E;` stands above the access, in the same
 *   block or an enclosing one, and no other statement in between spells a
 *   change of `x`.
 * - `check`: the access is in the block of `if (stringp(x))`, of a type that
 *   has no members at all.
 * - `key`: the receiver is declared as a mapping, or is in the block of
 *   `if (mappingp(x))`, and the function uses the same key elsewhere.
 *
 * It knows fewer forms than the server does, and only plain ones.
 */

import type { Node } from "web-tree-sitter";
import { parse } from "../../server/src/parser";

export type Said =
  | { by: "assignment"; expression: string; isVague: boolean }
  | { by: "check" }
  | { by: "key" };

export interface FlowAccess {
  path: string;
  name: string;
  /** Where the member's name starts. */
  line: number;
  character: number;
  /** The receiver: a variable, or for a key a chain of names. */
  receiver: { text: string; character: number; line: number };
  /** `x["name"]`, not `x->name`. */
  isIndex: boolean;
  said: Said;
}

const FUNCTIONS: ReadonlySet<string> = new Set(["function_decl", "local_function_decl", "lambda_expr"]);
const LOOPS: ReadonlySet<string> = new Set(["while_statement", "do_while_statement", "for_statement", "foreach_statement"]);
const CHAIN = /^[A-Za-z_]\w*(?:->[A-Za-z_]\w*)*$/;
const VAGUE = /^(?:object|mixed)$/;

export function flowAccessesOf(path: string, text: string): FlowAccess[] {
  const accesses: FlowAccess[] = [];
  for (const node of parse(text).rootNode.descendantsOfType("postfix_expr")) {
    const access = accessIn(path, node);
    if (!access) continue;
    const said = whatIsSaid(node, access);
    if (said) accesses.push({ ...access, said });
  }
  return accesses;
}

function accessIn(path: string, node: Node): Omit<FlowAccess, "said"> | null {
  const [receiver, operator, member] = [0, 1, 2].map(index => node.child(index));
  if (!receiver || !operator || !member || !CHAIN.test(receiver.text)) return null;
  const isIndex = operator.type === "[" && /^"\w+"$/.test(member.text) && node.child(3)?.type === "]";
  if (!isIndex && (operator.type !== "->" || member.type !== "identifier")) return null;
  const { row: line, column } = member.startPosition;
  return {
    path, line, character: column + (isIndex ? 1 : 0), isIndex, name: isIndex ? member.text.slice(1, -1) : member.text,
    receiver: { text: receiver.text, line: receiver.startPosition.row, character: receiver.startPosition.column },
  };
}

function whatIsSaid(node: Node, access: Omit<FlowAccess, "said">): Said | null {
  const body = functionAround(node);
  if (!body || body.hasError || /^[ \t]*#/m.test(body.text)) return null;
  const { text: receiver } = access.receiver;
  const checked = checkAround(node, body, receiver);
  if (checked !== null && checked !== "mapping") return access.isIndex ? null : { by: "check" };
  const declared = receiver.includes("->") ? null : declaredType(body, receiver);
  // Of `mapping|object x`, a check that is not looked for here can leave the object.
  const isMapping = checked === "mapping" || /^mapping\b[^|]*(?:\([^|]*\))?(?:\s*\|\s*(?:void|zero))*$/.test(declared ?? "") || /^(?:void|zero)\s*\|\s*mapping\b[^|]*$/.test(declared ?? "");
  if (isMapping && usesOf(textWhileTyped(node, body), receiver, access.name) > 0) return { by: "key" };
  if (access.isIndex || declared === null || checked !== null) return null;
  const expression = assignedAbove(node, body, receiver);
  return expression === null ? null : { by: "assignment", expression, isVague: VAGUE.test(declared) };
}

/** The function without the access and what follows it on its line: neither is there while the member is typed. */
function textWhileTyped(node: Node, body: Node): string {
  const lines = body.text.split("\n");
  const line = node.startPosition.row - body.startPosition.row;
  const column = node.startPosition.column - (line === 0 ? body.startPosition.column : 0);
  const text = lines.map((each, index) => index === line ? each.slice(0, column) : each).join("\n");
  return text.replace(/\/\/.*|\/\*[^]*?\*\//g, "");
}

/** The outermost function around a node. */
function functionAround(node: Node): Node | null {
  let found: Node | null = null;
  for (let at = node.parent; at; at = at.parent) {
    if (FUNCTIONS.has(at.type)) found = at;
    if (at.type === "class_body") break;
  }
  return found;
}

/** The type the function declares the name with, null when it does so never or more than once. */
function declaredType(body: Node, name: string): string | null {
  const types = body.descendantsOfType(["parameter", "local_declaration", "for_init_decl", "typed_lvalue"]).flatMap(({ children }) =>
    children.flatMap((child, index) => child.type === "identifier" && child.text === name && children[0].id !== child.id &&
      children[index - 1]?.type !== "=" ? [children[0].text] : []));
  return types.length === 1 ? types[0] : null;
}

const change = (name: string): RegExp => new RegExp(
  String.raw`(?<![\w>.:])${name}\s*(?:(?:[-+*/%&|^]|<<|>>)?=(?!=)|\+\+|--)|(?:\+\+|--)\s*${name}\b|` +
  String.raw`\b(?:foreach|sscanf)\s*\([^{;]*[,;][^{]*\b${name}\b|\[[^\]"]*\b${name}\b[^\]"]*\]\s*=(?!=)`);

/** What the nearest statement above assigns, when nothing else changes the variable on the way. */
function assignedAbove(node: Node, body: Node, name: string): string | null {
  const changes = change(name);
  for (let at: Node = node; at.id !== body.id && at.parent; at = at.parent) {
    // The statement of the access itself, a loop that changes it, or a function inside that may run at any time.
    if (at.type.endsWith("_statement") && changes.test(at.text)) return null;
    if (LOOPS.has(at.type) || FUNCTIONS.has(at.type)) return null;
    if (at.parent.type !== "block") continue;
    for (let above = at.previousSibling; above; above = above.previousSibling) {
      if (/^(?:case|default)_clause$/.test(above.type)) return null;
      const [, expression] = new RegExp(String.raw`^(?:[\w.()|]+\s+)?${name}\s*=(?!=)\s*([^;]+);$`).exec(above.text) ?? [];
      if (expression) return isPlain(expression, name) && !isChangedInside(body, changes) ? expression : null;
      if (changes.test(above.text)) return null;
    }
  }
  return null;
}

/** One expression that does not read the variable, and no `T x = 1, y = 2`. */
function isPlain(expression: string, name: string): boolean {
  return !new RegExp(String.raw`\b${name}\b`).test(expression) && !/,[^()]*=|\{/.test(expression) && !expression.includes("\n");
}

function isChangedInside(body: Node, changes: RegExp): boolean {
  return body.descendantsOfType(["lambda_expr", "local_function_decl", "class_decl"])
    .some(inner => inner.id !== body.id && changes.test(inner.text));
}

/** The type that `if (stringp(x)) {` checks around the node, when nothing in that block changes the variable. */
function checkAround(node: Node, body: Node, name: string): string | null {
  for (let at = node; at.id !== body.id && at.parent; at = at.parent) {
    if (at.parent.type !== "if_statement" || at.previousSibling?.type !== ")") continue;
    const [, type] = /^if\s*\(\s*(string|int|float|mapping)p\s*\(\s*(?:[^()]*)\)\s*\)/.exec(at.parent.text) ?? [];
    const isIt = type !== undefined && new RegExp(String.raw`^if\s*\(\s*${type}p\s*\(\s*${name}\s*\)`).test(at.parent.text);
    if (isIt) return change(name).test(at.text) || !/^\w+$/.test(name) ? null : type;
  }
  return null;
}

/** How often the text uses the key of the receiver, in either form. */
function usesOf(text: string, receiver: string, key: string): number {
  return [...text.matchAll(new RegExp(String.raw`(?<![\w>.])${receiver}(?:->${key}\b|\["${key}"\])`, "g"))].length;
}

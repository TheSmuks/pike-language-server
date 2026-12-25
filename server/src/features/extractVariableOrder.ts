/**
 * Does an expression give the same value in front of its statement?
 *
 * Pike evaluates a statement from left to right. Extracting an expression moves
 * it ahead of what stands to its left: `total + next()` must not become
 * `next()` first when `next` changes `total`.
 */

import type { Node } from "web-tree-sitter";
import { bindName, type Entity, type Place } from "./nameBinding";
import type { ResolutionContext } from "./workspaceResolution";
import { isAccessOperator } from "./expressionType";
import { isMemberName, outermostFunction, pathUp } from "./extractVariablePlace";

const WRITES = [
  "=", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "<<=", ">>=", "**=", "++", "--", "sscanf",
];
const MODULE_PATH_RE = /^\.?[A-Za-z_]\w*(\s*\.\s*[A-Za-z_]\w*)+$/;

/** Something evaluated before the expression. */
interface Earlier {
  node: Node;
  /** A function to call or a place to assign to: its value is not used yet. */
  isTarget: boolean;
}

export function writesVariable(node: Node): boolean {
  return node.descendantsOfType(WRITES).some(token =>
    token.type !== "=" || token.parent?.type === "assign_expr");
}

function callsFunction(node: Node): boolean {
  return node.descendantsOfType("(").some(token => token.parent?.type === "postfix_expr");
}

function hasEffect(node: Node): boolean {
  return callsFunction(node) || writesVariable(node);
}

/** True when moving `selected` in front of `statement` changes no value. */
export async function keepsItsValue(
  selected: Node, statement: Node, resolution: ResolutionContext, place: Place,
): Promise<boolean> {
  const earlier = evaluatedBefore(selected, statement);
  const movesEffect = callsFunction(selected);
  const passesEffect = earlier.some(({ node }) => hasEffect(node));
  if (!movesEffect && !passesEffect) return true;
  if (movesEffect && passesEffect) return false;
  const localsChange = earlier.some(({ node }) => writesVariable(node)) || sharesLocals(statement);
  const reads = new StateReads(resolution, place, localsChange);
  if (passesEffect) return !await reads.in(selected);
  for (const { node, isTarget } of earlier) {
    if (await (isTarget ? reads.inTarget(node) : reads.in(node))) return false;
  }
  return true;
}

function evaluatedBefore(selected: Node, statement: Node): Earlier[] {
  const earlier: Earlier[] = [];
  const path = pathUp(selected, statement);
  for (let i = 1; i < path.length; i++) {
    const parent = path[i];
    const siblings = parent.children;
    const at = siblings.findIndex(sibling => sibling.id === path[i - 1].id);
    const operator = siblings[1]?.type;
    const isTarget = (parent.type === "postfix_expr" && operator === "(") ||
      (parent.type === "assign_expr" && operator === "=");
    for (const node of siblings.slice(0, at)) {
      if (node.isNamed) earlier.push({ node, isTarget });
    }
  }
  return earlier;
}

/** A lambda or local function can write to the variables around it. */
function sharesLocals(statement: Node): boolean {
  const body = outermostFunction(statement);
  if (!body) return true;
  return body.descendantsOfType(["lambda_expr", "local_function_decl"]).some(inner => inner.id !== body.id) ||
    // `map(list) { … }` passes its block as a lambda.
    body.descendantsOfType("block").some(block => block.parent?.type === "postfix_expr");
}

/** Finds reads of what a function call could change. */
class StateReads {
  constructor(
    private readonly resolution: ResolutionContext,
    private readonly place: Place,
    private readonly localsChange: boolean,
  ) {}

  async in(node: Node): Promise<boolean> {
    if (callsFunction(node)) return true;
    const modules = node.descendantsOfType("postfix_expr").filter(n => n.childCount > 1);
    if (modules.some(access => !MODULE_PATH_RE.test(access.text))) return true;
    for (const identifier of node.descendantsOfType("identifier")) {
      if (isMemberName(identifier)) continue;
      // Where it stands: in `int x = f();` the `x` is the new one, and `f()` could not name it.
      const { row: line, column: character } = identifier.startPosition;
      const entity = await bindName(this.resolution, { ...this.place, at: { line, character } }, identifier.text);
      if (this.isState(entity, identifier)) return true;
    }
    return false;
  }

  /** What `list[index]->add` reads before the call: the indices. */
  async inTarget(node: Node): Promise<boolean> {
    let at: Node | null = node;
    // Bounded by the depth of the tree.
    while (at && (at.childCount === 1 || at.type === "postfix_expr")) {
      const isIndex = at.childCount > 1 && !isAccessOperator(at.child(1));
      const indices = isIndex ? at.namedChildren.slice(1) : [];
      for (const index of indices) {
        if (index && await this.in(index)) return true;
      }
      at = at.child(0);
    }
    return false;
  }

  private isState(entity: Entity | null, identifier: Node): boolean {
    const startsPath = MODULE_PATH_RE.test(topOfChain(identifier).text);
    // Unknown: fine for the head of a module path, else perhaps a variable.
    if (!entity) return !startsPath;
    if (entity.kind === "file") return false;
    const { decl, table, uri } = entity;
    // `object.name` reads a member.
    if (startsPath && (decl.kind === "parameter" || decl.kind === "variable")) return true;
    if (decl.kind === "parameter") return this.localsChange;
    if (decl.kind !== "variable") return decl.kind === "macro" || decl.kind === "inherit";
    const scope = table.scopes.find(s => s.id === decl.scopeId);
    const isLocal = uri === this.place.uri && scope?.kind !== "file" && scope?.kind !== "class";
    return !isLocal || this.localsChange;
  }
}

/** The whole `A.B.C` an identifier `A` begins. */
function topOfChain(identifier: Node): Node {
  let at = identifier;
  // Bounded by the depth of the tree.
  while (at.parent && at.parent.startIndex === identifier.startIndex &&
    (at.parent.childCount === 1 || at.parent.child(1)?.type === ".")) at = at.parent;
  return at;
}

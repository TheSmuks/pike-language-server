/**
 * The declaration a member access points at: the `name` in `expr->name`,
 * `Module.name` and `Module.Type x`.
 */

import type { Node } from "web-tree-sitter";
import type { Reference, SymbolTable } from "./symbolTable";
import type { AccessResult } from "./accessResolver";
import type { ResolutionContext } from "./workspaceResolution";
import { ExpressionTyper, isAccessOperator } from "./expressionType";
import type { Value } from "./expressionValue";
import type { ReadText } from "./expressionSources";
import { beforeName, macroReceiverExpression } from "./preprocMacros";
import { codeOf } from "./receiverText";
import { bindPath, memberOf, placeOfReference, targetOf, type Entity, type Place } from "./nameBinding";

export async function resolveAccessTarget(
  ctx: ResolutionContext,
  table: SymbolTable,
  uri: string,
  ref: Reference,
  readText: ReadText,
): Promise<AccessResult | null> {
  const place = placeOfReference(table, uri, ref);
  const typer = new ExpressionTyper(ctx, readText);
  try {
    const tree = await typer.sources.treeOf(uri);
    const node = tree?.rootNode.descendantForPosition({ row: ref.loc.line, column: ref.loc.character });
    if (!node) return null;
    const entity = await accessedEntity(ctx, typer, node, place);
    return entity ? targetOf(entity, ref.name) : null;
  } finally {
    typer.dispose();
  }
}

/** What the member a reference spells can be. */
interface AccessedMembers {
  /** The declarations of the programs that have it. */
  found: Entity[];
  /** The programs the receiver is declared as that do not have it. */
  lacking: Entity[];
  /** False when the receiver can also be something its declaration does not say. */
  isComplete: boolean;
}

/**
 * Every member an access can reach, where `resolveAccessTarget` answers the
 * first: with `Dog|Cat pet`, `pet->speak()` calls either class's. The typer
 * stays with the caller, who asks about many references of the same files.
 */
export async function accessedMembers(
  ctx: ResolutionContext, typer: ExpressionTyper, table: SymbolTable, uri: string, ref: Reference,
): Promise<AccessedMembers> {
  const place = placeOfReference(table, uri, ref);
  typer.restart();
  const { programs, isComplete } = await typer.receivers(await typer.receiver({ ...place, at: ref.loc }));
  const members: AccessedMembers = { found: [], lacking: [], isComplete };
  for (const program of programs) {
    const member = await memberOf(ctx, program, ref.name);
    if (member) members.found.push(member);
    else members.lacking.push(program);
  }
  return members;
}

/** The values of what stands before the operator in front of `node`. */
async function receiverValues(typer: ExpressionTyper, node: Node, place: Place): Promise<Value[]> {
  const parent = node.parent;
  if (parent?.type === "preproc_body") {
    const receiver = macroReceiverExpression(beforeName(codeOf(parent.text), node.startIndex - parent.startIndex));
    return receiver === null ? [] : await typer.written(receiver, place);
  }
  if (parent?.type !== "postfix_expr" || !isAccessOperator(node.previousSibling)) return [];
  const receiver = node.previousSibling?.previousSibling;
  return receiver ? await typer.values(receiver, place) : [];
}

async function accessedEntity(
  ctx: ResolutionContext, typer: ExpressionTyper, node: Node, place: Place,
): Promise<Entity | null> {
  const parent = node.parent;
  if (parent?.type === "id_type") return await bindPath(ctx, place, typePathUpTo(parent, node));
  return await typer.member(await receiverValues(typer, node, place), node.text);
}

/** `RXML.Type` for a click on `Type`, with the dot of a relative path kept. */
function typePathUpTo(idType: Node, last: Node): string {
  let path = "";
  for (const child of idType.children) {
    path += child.text;
    if (child.id === last.id) break;
  }
  return path;
}

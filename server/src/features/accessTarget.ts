/**
 * The declaration a member access points at: the `name` in `expr->name`,
 * `Module.name` and `Module.Type x`.
 */

import type { Node } from "web-tree-sitter";
import type { Reference, SymbolTable } from "./symbolTable";
import type { AccessResult } from "./accessResolver";
import type { ResolutionContext } from "./workspaceResolution";
import { ExpressionTyper, isAccessOperator, type ReadText } from "./expressionType";
import { macroReceiverExpression } from "./preprocMacros";
import { detachedTypeHead } from "./scope-helpers";
import { bindPath, scopeAt, targetOf, type Entity, type Place } from "./nameBinding";

export async function resolveAccessTarget(
  ctx: ResolutionContext,
  table: SymbolTable,
  uri: string,
  ref: Reference,
  readText: ReadText,
): Promise<AccessResult | null> {
  const place: Place = { table, uri, scopeId: scopeAt(table, ref.loc), at: ref.loc };
  const typer = new ExpressionTyper(ctx, readText);
  try {
    const tree = await typer.treeOf(uri);
    const node = tree?.rootNode.descendantForPosition({ row: ref.loc.line, column: ref.loc.character });
    if (!node) return null;
    const entity = await accessedEntity(ctx, typer, node, place);
    return entity ? targetOf(entity, ref.name) : null;
  } finally {
    typer.dispose();
  }
}

async function accessedEntity(
  ctx: ResolutionContext, typer: ExpressionTyper, node: Node, place: Place,
): Promise<Entity | null> {
  const parent = node.parent;
  if (parent?.type === "preproc_body") {
    const receiver = macroReceiverExpression(parent.text.slice(0, node.startIndex - parent.startIndex));
    return receiver === null ? null : await typer.member(await typer.written(receiver, place), node.text);
  }
  if (parent?.type === "id_type") return await bindPath(ctx, place, typePathUpTo(parent, node));
  if (parent?.type !== "postfix_expr" || !isAccessOperator(node.previousSibling)) return null;
  const receiver = node.previousSibling?.previousSibling;
  if (!receiver) return null;
  return await typer.member(await typer.values(receiver, place), node.text);
}

/** `RXML.Type` for a click on `Type`, with the dot of a relative path kept. */
function typePathUpTo(idType: Node, last: Node): string {
  let path = detachedTypeHead(idType)?.text ?? "";
  for (const child of idType.children) {
    path += child.text;
    if (child.id === last.id) break;
  }
  return path;
}

/**
 * The declaration a `Qualifier::name` expression names, for typing a receiver
 * such as `::query()->value`.
 */

import type { Node } from "web-tree-sitter";
import { resolveUnresolvedReference, type ResolutionContext } from "./workspaceResolution";
import { entityOf, type Entity, type Place } from "./nameBinding";

export async function resolveScopedName(ctx: ResolutionContext, place: Place, node: Node): Promise<Entity | null> {
  const name = node.childForFieldName("name") ?? node.child(node.childCount - 1);
  if (!name) return null;
  const { row, column } = name.startPosition;
  const { table, uri } = place;
  const ref = table.references.find(r => r.loc.line === row && r.loc.character === column);
  if (!ref) return null;
  if (ref.resolvesTo !== null) {
    const decl = table.declById.get(ref.resolvesTo);
    return decl ? await entityOf(ctx, uri, decl) : null;
  }
  const found = await resolveUnresolvedReference(ctx, ref, table, uri, new Map());
  return found ? await entityOf(ctx, found.uri, found.decl) : null;
}

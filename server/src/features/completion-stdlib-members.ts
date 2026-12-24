/**
 * Stdlib and module member completion for Pike LSP.
 *
 * Collects the members the bundled index and the running Pike know for a
 * library path. completion-members.ts decides which paths to ask for.
 */

import {
  CompletionItem,
  CompletionItemKind,
  InsertTextFormat,
} from "vscode-languageserver/node";
import { getStdlibChildrenMap, isCompletableIdentifier } from "./completion-stdlib";
import { padSortKey, extractParamsFromStdlibSignature } from "./completion-items";
import type { CompletionContext } from "./completionTrigger";

/** Build a completion item for a stdlib member with optional snippet. */
export function buildStdlibMemberItem(
  member: { name: string; kind: CompletionItemKind; signature?: string; fqn: string },
): CompletionItem {
  const item: CompletionItem = {
    label: member.name,
    kind: member.kind,
    detail: member.signature || undefined,
    sortText: padSortKey(10) + member.name,
    filterText: member.name,
    data: { source: "stdlib", fqn: member.fqn },
  };
  if (member.signature && (member.kind === CompletionItemKind.Method || member.kind === CompletionItemKind.Function)) {
    const params = extractParamsFromStdlibSignature(member.signature);
    if (params !== null) {
      item.insertTextFormat = InsertTextFormat.Snippet;
      item.insertText = member.name + "(" + params + ")";
    }
  }
  return item;
}

/**
 * Members of a library path from the bundled index.
 *
 * When a variable has declared type `Stdio.File`, the stdlib index
 * can provide members under `predef.Stdio.File`.
 */
export function addStdlibMembersByType(
  typeName: string,
  ctx: CompletionContext,
  items: CompletionItem[],
  seenNames: Set<string>,
): void {
  // Exact FQN only. Falling back to the parent module's children
  // (predef.String for String.Buffer) is wrong: a module's functions are
  // not members of an object of that type (`buf->implode_nicely` does not
  // exist). When the static index has nothing for the exact type, the
  // caller's runtime-resolve fallback enumerates the true members.
  const childrenMap = getStdlibChildrenMap(ctx.stdlibIndex);
  const stdlibMembers = childrenMap.get("predef." + typeName);
  if (!stdlibMembers) return;

  // The entries of a reconciled module were checked against its indices().
  const isChecked = ctx.stdlibIndex[`reconciled.${typeName}`] !== undefined;
  for (const member of stdlibMembers) {
    // A class's `inherit Fd` is documented, but `Fd` is no member of a Stdio.File.
    if (!isChecked && member.signature?.startsWith("inherit ")) continue;
    if (seenNames.has(member.name)) continue;
    seenNames.add(member.name);
    items.push(buildStdlibMemberItem(member));
  }
}

/**
 * Members of a library path from the running Pike, via PikeWorker.resolve().
 *
 * Fallback for types the static stdlib index doesn't cover (e.g. `Image.Image`,
 * `Protocols.HTTP.Session`) and for the fuller inherited member set introspect
 * enumerates. It supplements the static index so C-module inherits are not
 * lost; members are enriched with static-index docs when a matching FQN entry
 * exists.
 */
export async function addResolvedMembers(
  typeName: string,
  ctx: CompletionContext,
  items: CompletionItem[],
  seenNames: Set<string>,
): Promise<void> {
  if (!ctx.memberResolver) return;
  const result = await ctx.memberResolver(typeName);
  if (!result || !result.resolved) return;

  const fqnPrefix = "predef." + typeName + ".";
  addResolvedGroup(result.methods, CompletionItemKind.Method, fqnPrefix, ctx, items, seenNames);
  addResolvedGroup(result.constants, CompletionItemKind.Constant, fqnPrefix, ctx, items, seenNames);
}

/** Convert one group (methods or constants) of resolved members to items. */
function addResolvedGroup(
  members: Array<{ name: string }> | undefined,
  kind: CompletionItemKind,
  fqnPrefix: string,
  ctx: CompletionContext,
  items: CompletionItem[],
  seenNames: Set<string>,
): void {
  if (!members) return;
  for (const member of members) {
    const name = member.name;
    if (seenNames.has(name)) continue;
    // Skip operator overloads (`<<, `%, …) — not meaningful `->` members.
    if (!isCompletableIdentifier(name)) continue;
    seenNames.add(name);
    const fqn = fqnPrefix + name;
    const entry = ctx.stdlibIndex[fqn];
    items.push({
      label: name,
      kind,
      detail: entry?.signature || undefined,
      sortText: padSortKey(10) + name,
      filterText: name,
      // Only tag a resolve-data source when the static index can supply
      // markdown for completionItem/resolve; otherwise leave it undocumented.
      data: entry ? { source: "stdlib", fqn } : undefined,
    });
  }
}

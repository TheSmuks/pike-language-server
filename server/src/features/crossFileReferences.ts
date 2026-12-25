/**
 * Find References: which of the places `occurrences.ts` finds are listed.
 */

import type { CancellationToken } from "vscode-jsonrpc";
import type { Reference } from "./symbolTable";
import type { WorkspaceIndex } from "./workspaceIndex";
import { occurrencesAt, type Occurrences, type Use } from "./occurrences";
import { getReferencesTo } from "./query";

/**
 * The uses, and the places that may be one. Listing a doubtful `x->name` costs
 * a glance, so those near the declaration are shown: in its own file and in
 * those that depend on it. Rename refuses instead, and otherwise edits exactly
 * the uses.
 */
export function listedUses(index: WorkspaceIndex, { declarations, uses, doubts }: Occurrences): Use[] {
  const near = new Set(declarations.flatMap(({ uri }) => [uri, ...index.getDependents(uri)]));
  const shown = doubts.filter(({ uri, doubt }) => (doubt === "receiver" || doubt === "macro") && near.has(uri));
  return [...uses, ...shown.map(({ uri, ref }) => ({ uri, ref }))];
}

/** All references to what a position names, without its declarations. */
export async function getCrossFileReferences(
  index: WorkspaceIndex, uri: string, line: number, character: number, token?: CancellationToken,
): Promise<Array<{ uri: string; ref: Reference }>> {
  const found = await occurrencesAt(index, uri, { line, character }, { token });
  if (found) return listedUses(index, found);
  // Nothing declares it that the server can read: `write`, or a member of an
  // unknown receiver. The uses in this file are known all the same.
  const table = index.getSymbolTable(uri);
  return table ? getReferencesTo(table, line, character).map(ref => ({ uri, ref })) : [];
}

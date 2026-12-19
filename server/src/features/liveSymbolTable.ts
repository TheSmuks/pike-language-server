/**
 * A file's symbol table, indexing the file on demand when the index has none.
 *
 * Indexing a file that another one depends on empties the other's entry until
 * something rebuilds it, and a first click lands before any of the opened
 * file's dependencies are indexed. A resolver that reads the index directly
 * answers nothing in both windows; everything that follows a name into
 * another file goes through here instead.
 */

import type { SymbolTable } from "./symbolTable";
import type { FileEntry } from "./workspaceTypes";
import type { ResolutionContext } from "./workspaceResolution";
import { normalizeUri } from "../util/uri";

export async function liveSymbolTable(ctx: ResolutionContext, uri: string): Promise<SymbolTable | null> {
  const entry = ctx.files.get(normalizeUri(uri));
  if (entry?.symbolTable) return entry.symbolTable;
  return (await indexOnDemand(ctx, uri))?.symbolTable ?? null;
}

/** Index a file now. Undefined when there is no indexer or it failed. */
export async function indexOnDemand(ctx: ResolutionContext, uri: string): Promise<FileEntry | undefined> {
  if (!ctx.onDemandIndex) return undefined;
  try {
    return (await ctx.onDemandIndex(uri)) ?? undefined;
  } catch (err) {
    console.debug(`[liveSymbolTable] on-demand indexing failed for ${uri}:`, err);
    return undefined;
  }
}

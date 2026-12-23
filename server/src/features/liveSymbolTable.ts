/**
 * A file's symbol table, read on demand when the index has none.
 *
 * Indexing a file that another one depends on empties the other's entry until
 * something rebuilds it, and a first click lands before any of the opened
 * file's dependencies are indexed. A resolver that reads the index directly
 * answers nothing in both windows; everything that follows a name into
 * another file goes through here instead.
 */

import type { SymbolTable } from "./symbolTable";
import type { ResolutionContext } from "./workspaceResolution";
import { normalizeUri } from "../util/uri";

/**
 * The declarations of a file a name leads into. From an outline when the index
 * has no table: then it holds nothing from inside a function, and no name of
 * another file. Null too when a file that is not indexed cannot declare `name`.
 */
export async function liveSymbolTable(ctx: ResolutionContext, uri: string, name?: string): Promise<SymbolTable | null> {
  // A directory module without a module.pmod: a place, with no text to read.
  if (uri.endsWith("/")) return null;
  const indexed = ctx.files.get(normalizeUri(uri))?.symbolTable;
  if (indexed) return indexed;
  return ctx.outline ? await ctx.outline(uri, name) : await indexedSymbolTable(ctx, uri);
}

/** The whole table, references included: for the file a name is written in. */
export async function indexedSymbolTable(ctx: ResolutionContext, uri: string): Promise<SymbolTable | null> {
  const indexed = ctx.files.get(normalizeUri(uri))?.symbolTable;
  if (indexed || !ctx.onDemandIndex) return indexed ?? null;
  try {
    return (await ctx.onDemandIndex(uri))?.symbolTable ?? null;
  } catch (err) {
    console.debug(`[liveSymbolTable] on-demand indexing failed for ${uri}:`, err);
    return null;
  }
}

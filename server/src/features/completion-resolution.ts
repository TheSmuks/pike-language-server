/** The index and the files as completion reads them, which works on its own copy of the open file. */

import type { CompletionContext } from "./completionTrigger";
import type { SymbolTable } from "./symbolTable";
import type { ResolutionContext } from "./workspaceResolution";
import { normalizeUri, uriToPath } from "../util/uri";
import { readSource } from "../util/sourceDecoder";

/** The index, with the file of the caret answered by the table completion works on. */
export function resolutionFor(table: SymbolTable, ctx: CompletionContext): ResolutionContext {
  const resolution = ctx.index.resolutionCtx();
  const own = normalizeUri(ctx.uri);
  const files = new Map(resolution.files);
  files.delete(own);
  return {
    ...resolution,
    files,
    outline: async (uri, name) => {
      if (normalizeUri(uri) === own) return table;
      if (resolution.outline) return await resolution.outline(uri, name);
      return (await resolution.onDemandIndex?.(uri))?.symbolTable ?? null;
    },
  };
}

/** The text of another file as the editor shows it, else from disk; null when unreadable. */
export async function readText(ctx: CompletionContext, uri: string): Promise<string | null> {
  if (ctx.readText) return await ctx.readText(uri);
  try {
    return await readSource(uriToPath(uri));
  } catch (err) {
    console.debug(`[completion] cannot read ${uri}:`, err);
    return null;
  }
}

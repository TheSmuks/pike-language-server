/**
 * Names a file gets from the headers it `#include`s.
 *
 * The symbol table merges them in once the headers are indexed
 * (`includeWiring.ts`); before that, the first click has to read the headers
 * itself.
 */

import type { Declaration, SymbolTable } from "./symbolTable";
import type { ResolutionContext } from "./workspaceResolution";
import { liveSymbolTable } from "./liveSymbolTable";
import { pathDeclarations, scopeDeclarationsNamed } from "./tableLookup";

/** Nested `#include` depth followed when looking for a name. */
const INCLUDE_DEPTH_MAX = 8;

/** Declarations that are named by the path they pull in. */
export const PATH_KINDS: ReadonlySet<string> = new Set(["inherit", "import", "include"]);

/** A top-level name of a header the file includes, directly or not. */
export async function findInIncludes(
  ctx: ResolutionContext, table: SymbolTable, uri: string, name: string,
): Promise<{ uri: string; decl: Declaration } | null> {
  const visited = new Set([uri]);
  let frontier = [{ table, uri }];
  for (let depth = 0; depth < INCLUDE_DEPTH_MAX && frontier.length > 0; depth++) {
    const next: typeof frontier = [];
    for (const file of frontier) {
      for (const include of pathDeclarations(file.table)) {
        if (include.kind !== "include" || include.sourceUri !== undefined) continue;
        const headerUri = await ctx.resolveInclude(include.name, include.name.startsWith("<"), file.uri);
        if (!headerUri || visited.has(headerUri)) continue;
        visited.add(headerUri);
        const header = await liveSymbolTable(ctx, headerUri);
        if (!header) continue;
        const decl = topLevelName(header, name);
        if (decl) return { uri: decl.sourceUri ?? headerUri, decl };
        next.push({ table: header, uri: headerUri });
      }
    }
    frontier = next;
  }
  return null;
}

function topLevelName(table: SymbolTable, name: string): Declaration | null {
  const scope = table.scopes.find(s => s.kind === "file");
  if (!scope) return null;
  return scopeDeclarationsNamed(table, scope, name).find(d => !PATH_KINDS.has(d.kind)) ?? null;
}

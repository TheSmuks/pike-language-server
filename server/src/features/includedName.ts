/**
 * Names a file gets from the headers it `#include`s.
 *
 * The symbol table merges them in once the headers are indexed
 * (`includeWiring.ts`); before that, the first click has to read the headers
 * itself.
 */

import type { Declaration, Scope, SymbolTable } from "./symbolTable";
import type { SourceFile } from "./programPaths";
import type { ResolutionContext } from "./workspaceResolution";
import { liveSymbolTable } from "./liveSymbolTable";
import { writtenPaths, scopeDeclarationsNamed } from "./tableLookup";

/** Nested `#include` depth followed when looking for a name. */
const INCLUDE_DEPTH_MAX = 8;

/** Declarations that are named by the path they pull in. */
export const PATH_KINDS: ReadonlySet<string> = new Set(["inherit", "import", "include"]);

/** A header, and the scope of the including file whose text it is: `class One {\n#include "val.h"\n}`. */
export interface IncludedHeader extends SourceFile { scopeId: number }

/**
 * A top-level name of a header that the file includes, directly or not, in one
 * of the scopes `around` the place. Pike 8.0.1116 makes the names of a header
 * included in a class body members of that class.
 */
export async function findInIncludes(
  ctx: ResolutionContext, table: SymbolTable, uri: string, name: string, around: readonly Pick<Scope, "id">[],
): Promise<{ uri: string; decl: Declaration } | null> {
  for (const header of await includedHeaders(ctx, table, uri)) {
    if (!around.some(({ id }) => id === header.scopeId)) continue;
    const decl = topLevelName(header.table, name);
    if (decl) return { uri: decl.sourceUri ?? header.uri, decl };
  }
  return null;
}

/** Collected once per request: every name that a file does not declare itself is looked for in them. */
const collected = new WeakMap<ResolutionContext, Map<SymbolTable, Promise<readonly IncludedHeader[]>>>();

/** The headers a file includes, then the ones they include. One that two scopes include is there for each. */
export function includedHeaders(ctx: ResolutionContext, table: SymbolTable, uri: string): Promise<readonly IncludedHeader[]> {
  let byTable = collected.get(ctx);
  if (!byTable) collected.set(ctx, byTable = new Map());
  let headers = byTable.get(table);
  if (!headers) byTable.set(table, headers = collectHeaders(ctx, { table, uri }));
  return headers;
}

async function collectHeaders(ctx: ResolutionContext, file: SourceFile): Promise<readonly IncludedHeader[]> {
  const visited = new Set<string>();
  const headers: IncludedHeader[] = [];
  let frontier: Array<SourceFile & { scopeId?: number }> = [file];
  for (let depth = 0; depth < INCLUDE_DEPTH_MAX && frontier.length > 0; depth++) {
    const next: IncludedHeader[] = [];
    for (const { table, uri, scopeId: outerId } of frontier) {
      for (const include of writtenPaths(table)) {
        if (include.kind !== "include") continue;
        const headerUri = await ctx.resolveInclude(include.name, include.name.startsWith("<"), uri);
        const scopeId = outerId ?? include.scopeId;
        if (!headerUri || headerUri === file.uri || visited.has(`${scopeId}#${headerUri}`)) continue;
        visited.add(`${scopeId}#${headerUri}`);
        const header = await liveSymbolTable(ctx, headerUri);
        if (header) next.push({ table: header, uri: headerUri, scopeId });
      }
    }
    headers.push(...next);
    frontier = next;
  }
  return headers;
}

function topLevelName(table: SymbolTable, name: string): Declaration | null {
  const scope = table.scopes.find(s => s.kind === "file");
  if (!scope) return null;
  return scopeDeclarationsNamed(table, scope, name).find(d => !PATH_KINDS.has(d.kind)) ?? null;
}

/**
 * Names a file gets from the headers it `#include`s.
 *
 * The symbol table merges them in once the headers are indexed
 * (`includeWiring.ts`); before that, the first click has to read the headers
 * itself.
 */

import type { Declaration, SymbolTable } from "./symbolTable";
import type { SourceFile } from "./programPaths";
import type { ResolutionContext } from "./workspaceResolution";
import { liveSymbolTable } from "./liveSymbolTable";
import { writtenPaths, scopeDeclarationsNamed } from "./tableLookup";

/** Nested `#include` depth followed when looking for a name. */
const INCLUDE_DEPTH_MAX = 8;

/** Declarations that are named by the path they pull in. */
export const PATH_KINDS: ReadonlySet<string> = new Set(["inherit", "import", "include"]);

/** A top-level name of a header the file includes, directly or not. */
export async function findInIncludes(
  ctx: ResolutionContext, table: SymbolTable, uri: string, name: string,
): Promise<{ uri: string; decl: Declaration } | null> {
  for (const header of await includedHeaders(ctx, table, uri)) {
    const decl = topLevelName(header.table, name);
    if (decl) return { uri: decl.sourceUri ?? header.uri, decl };
  }
  return null;
}

/** Collected once per request: every name that a file does not declare itself is looked for in them. */
const collected = new WeakMap<ResolutionContext, Map<SymbolTable, Promise<readonly SourceFile[]>>>();

/** The headers a file includes, then the ones they include. */
export function includedHeaders(ctx: ResolutionContext, table: SymbolTable, uri: string): Promise<readonly SourceFile[]> {
  let byTable = collected.get(ctx);
  if (!byTable) collected.set(ctx, byTable = new Map());
  let headers = byTable.get(table);
  if (!headers) byTable.set(table, headers = collectHeaders(ctx, { table, uri }));
  return headers;
}

async function collectHeaders(ctx: ResolutionContext, file: SourceFile): Promise<readonly SourceFile[]> {
  const visited = new Set([file.uri]);
  const headers: SourceFile[] = [];
  let frontier = [file];
  for (let depth = 0; depth < INCLUDE_DEPTH_MAX && frontier.length > 0; depth++) {
    const next: SourceFile[] = [];
    for (const { table, uri } of frontier) {
      for (const include of writtenPaths(table)) {
        if (include.kind !== "include") continue;
        const headerUri = await ctx.resolveInclude(include.name, include.name.startsWith("<"), uri);
        if (!headerUri || visited.has(headerUri)) continue;
        visited.add(headerUri);
        const header = await liveSymbolTable(ctx, headerUri);
        if (header) next.push({ table: header, uri: headerUri });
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

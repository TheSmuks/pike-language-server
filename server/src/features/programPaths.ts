/**
 * The inherits and imports of a file, as Pike's compiler meets them.
 *
 * `#include` is textual, so a path written in a header belongs to the program
 * that includes it, at the line of the `#include`; the path itself is still
 * resolved from the header. Checked against Pike 8.0.1116: with
 * `inherit "../frames.pike";` in hdr/x.h, `#include "hdr/x.h"` makes the
 * classes of frames.pike visible, and an `import` in a header hides or is
 * hidden by the file's own imports depending on which comes last.
 *
 * Read when a name is asked for, not merged into the symbol table: a table is
 * built once, and everything that reads one resolves paths from its own file.
 */

import type { Declaration, Reference, Scope, SymbolTable } from "./symbolTable";
import type { ResolutionContext, ResolvedPrograms } from "./workspaceResolution";
import { isWrittenInFile } from "./query";
import { liveSymbolTable } from "./liveSymbolTable";
import { inheritMatchesQualifier, inheritSearchScope } from "./scopeQualifier";
import { pathDeclarations } from "./tableLookup";

/** A file, with the table its names are read from. */
export interface SourceFile { table: SymbolTable; uri: string }

/** An inherit or import, as the program that contains or includes it sees it. */
export interface ProgramPath {
  decl: Declaration;
  /** The file it is written in, which its path is relative to. */
  uri: string;
  /** The scope of the including file it takes effect in. */
  scopeId: number;
  /** Its place in the text, headers expanded. */
  order: number;
}

/** Nested `#include` depth followed when collecting paths. */
const INCLUDE_DEPTH_MAX = 8;

/** Collected once per query: every name of a query asks for the same few files. */
const collected = new WeakMap<ResolvedPrograms, Map<SymbolTable, Promise<ProgramPath[]>>>();

/** The inherits and imports of `file` and of the headers it includes, in textual order. */
export function programPaths(
  ctx: ResolutionContext, file: SourceFile, programs: ResolvedPrograms,
): Promise<ProgramPath[]> {
  let byTable = collected.get(programs);
  if (!byTable) collected.set(programs, byTable = new Map());
  let paths = byTable.get(file.table);
  if (!paths) byTable.set(file.table, paths = collectPaths(ctx, file));
  return paths;
}

async function collectPaths(ctx: ResolutionContext, file: SourceFile): Promise<ProgramPath[]> {
  const out: ProgramPath[] = [];
  await collectInto(ctx, file, null, new Set([file.uri]), out, 0);
  return out;
}

/** `includedIn` is the scope the `#include` stands in, or null for the file itself. */
async function collectInto(
  ctx: ResolutionContext, file: SourceFile, includedIn: number | null,
  visited: Set<string>, out: ProgramPath[], depth: number,
): Promise<void> {
  const { table, uri } = file;
  const written = pathDeclarations(table).filter(decl => isWrittenInFile(table, decl));
  for (const decl of [...written].sort(byPosition)) {
    // A path inside a class of the header takes effect only in that class.
    const isTopLevel = table.scopeById.get(decl.scopeId)?.kind === "file";
    if (includedIn !== null && !isTopLevel) continue;
    const scopeId = includedIn ?? decl.scopeId;
    if (decl.kind !== "include") {
      out.push({ decl, uri, scopeId, order: out.length });
      continue;
    }
    if (depth >= INCLUDE_DEPTH_MAX) continue;
    const headerUri = await ctx.resolveInclude(decl.name, decl.name.startsWith("<"), uri);
    if (!headerUri || visited.has(headerUri)) continue;
    visited.add(headerUri);
    const header = await liveSymbolTable(ctx, headerUri);
    if (header) await collectInto(ctx, { table: header, uri: headerUri }, scopeId, visited, out, depth + 1);
  }
}

function byPosition(a: Declaration, b: Declaration): number {
  const from = a.range.start;
  const to = b.range.start;
  return from.line - to.line || from.character - to.character;
}

/** A scope and the ones around it, from the inside out. */
export function scopeChain(table: SymbolTable, from: number | null): Scope[] {
  const chain: Scope[] = [];
  let scope = from === null ? undefined : table.scopeById.get(from);
  // Bounded: each step moves to the parent in a finite scope tree.
  while (scope && chain.length <= table.scopes.length) {
    chain.push(scope);
    scope = scope.parentId === null ? undefined : table.scopeById.get(scope.parentId);
  }
  return chain;
}

/**
 * One scope's paths in the order Pike searches them: inherits before imports,
 * and the LAST one written first. With `class K { inherit A; inherit B; }` and
 * `f` in both, Pike 8.0.1116 answers B's.
 */
export function pathsInScope(paths: readonly ProgramPath[], scopeId: number): ProgramPath[] {
  const isImport = (path: ProgramPath): number => path.decl.kind === "import" ? 1 : 0;
  return paths
    .filter(path => path.scopeId === scopeId)
    .sort((a, b) => isImport(a) - isImport(b) || b.order - a.order);
}

/**
 * The paths a reference may be found through, innermost program first.
 *
 * A bare name reaches only the paths of the scopes around it: with
 * `class Y { inherit "mfile"; } class X { … pub … }` Pike 8.0.1116 reports
 * `Undefined identifier pub.` A nested class does see its outer class's.
 *
 * A qualifier is binding: Pike answers `A::shared()` and `B::shared()` with
 * different functions and rejects `A::only_b`. An import has no qualifier:
 * with K only imported, `::K` is `Undefined identifier ::K.`
 */
export function pathsReachableBy(
  ref: Reference, table: SymbolTable, scopeId: number | null, paths: readonly ProgramPath[],
): ProgramPath[] {
  const search = inheritSearchScope(ref);
  if (search === "none") return [];
  const reachable = scopeChain(table, scopeId).flatMap(scope => pathsInScope(paths, scope.id));
  if (ref.kind !== "scope_access") return reachable;
  const inherits = reachable.filter(path => path.decl.kind === "inherit");
  if (search === "all") return inherits;
  return inherits.filter(path => inheritMatchesQualifier(path.decl, ref.scopeQualifier!));
}

/** An inherit or import written in `file` itself, with its place among the others. */
export async function programPathOf(
  ctx: ResolutionContext, file: SourceFile, decl: Declaration, programs: ResolvedPrograms,
): Promise<ProgramPath> {
  const paths = await programPaths(ctx, file, programs);
  const known = paths.find(path => path.decl.id === decl.id && path.uri === file.uri);
  return known ?? { decl, uri: file.uri, scopeId: decl.scopeId, order: paths.length };
}

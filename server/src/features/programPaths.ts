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

import type { Declaration, Location, Reference, Scope, SymbolTable } from "./symbolTable";
import type { ResolutionContext } from "./workspaceResolution";
import { liveSymbolTable } from "./liveSymbolTable";
import { inheritMatchesQualifier, inheritSearchScope } from "./scopeQualifier";
import { writtenPaths } from "./tableLookup";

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
  /** Where the including file has it: at the `#include` for a path of a header. */
  at: Location;
}

/** Nested `#include` depth followed when collecting paths. */
const INCLUDE_DEPTH_MAX = 8;

/** Collected once per request: every name of a query asks for the same few files. */
const collected = new WeakMap<ResolutionContext, Map<SymbolTable, Promise<ProgramPath[]>>>();

/** The inherits and imports of `file` and of the headers it includes, in textual order. */
export function programPaths(ctx: ResolutionContext, file: SourceFile): Promise<ProgramPath[]> {
  let byTable = collected.get(ctx);
  if (!byTable) collected.set(ctx, byTable = new Map());
  let paths = byTable.get(file.table);
  if (!paths) byTable.set(file.table, paths = collectPaths(ctx, file));
  return paths;
}

async function collectPaths(ctx: ResolutionContext, file: SourceFile): Promise<ProgramPath[]> {
  const out: ProgramPath[] = [];
  await collectInto(ctx, file, null, new Set([file.uri]), out, 0);
  return out;
}

/** `includedIn` is where the `#include` stands, or null for the file itself. */
async function collectInto(
  ctx: ResolutionContext, file: SourceFile, includedIn: Pick<ProgramPath, "scopeId" | "at"> | null,
  visited: Set<string>, out: ProgramPath[], depth: number,
): Promise<void> {
  const { table, uri } = file;
  for (const decl of writtenPaths(table)) {
    // A path inside a class of the header takes effect only in that class.
    const isTopLevel = table.scopeById.get(decl.scopeId)?.kind === "file";
    if (includedIn !== null && !isTopLevel) continue;
    const { scopeId, at } = includedIn ?? { scopeId: decl.scopeId, at: decl.range.start };
    if (decl.kind !== "include") {
      out.push({ decl, uri, scopeId, order: out.length, at });
      continue;
    }
    if (depth >= INCLUDE_DEPTH_MAX) continue;
    const headerUri = await ctx.resolveInclude(decl.name, decl.name.startsWith("<"), uri);
    if (!headerUri || visited.has(headerUri)) continue;
    visited.add(headerUri);
    const header = await liveSymbolTable(ctx, headerUri);
    if (header) await collectInto(ctx, { table: header, uri: headerUri }, { scopeId, at }, visited, out, depth + 1);
  }
}

/** Is it the scope of a program, whose names are members? */
export function isProgram(scope: Scope | undefined): boolean {
  return scope?.kind === "class" || scope?.kind === "file";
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

/** The scopes around a place, program by program: the blocks in one, then the program itself. */
export function programsAround(table: SymbolTable, from: number | null): Scope[][] {
  const programs: Scope[][] = [[]];
  for (const scope of scopeChain(table, from)) {
    programs[programs.length - 1].push(scope);
    if (isProgram(scope)) programs.push([]);
  }
  return programs.filter(scopes => scopes.length > 0);
}

/**
 * The paths of a program and of the blocks in it around a place, in the order
 * Pike searches them. An import in a block counts after what the program
 * inherits, and before its own imports: with a `tool()` in Kit.pmod and one in
 * the file or in what that inherits, `{ import .Kit; return tool(); }` calls
 * the file's under Pike 8.0.1116.
 */
export function pathsInProgram(paths: readonly ProgramPath[], scopes: readonly Scope[]): ProgramPath[] {
  const found = scopes.flatMap(({ id }) => pathsInScope(paths, id));
  const isImport = ({ decl }: ProgramPath): boolean => decl.kind === "import";
  return [...found.filter(path => !isImport(path)), ...found.filter(isImport)];
}

/**
 * Whether a name written at `at` can come through a path. An inherit gives its
 * names to the whole program, an import only to what follows it: with `Y` in X
 * and Z, `import X; string f() { return Y()->hello(); } import Z;` calls X's
 * under Pike 8.0.1116, and without `import X;` `Y` is undefined.
 */
export function countsAt(path: ProgramPath, at: Location): boolean {
  if (path.decl.kind !== "import") return true;
  return path.at.line < at.line || (path.at.line === at.line && path.at.character <= at.character);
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
  const reachable = programsAround(table, scopeId).flatMap(scopes => pathsInProgram(paths, scopes));
  if (ref.kind !== "scope_access") return reachable;
  const inherits = reachable.filter(path => path.decl.kind === "inherit");
  if (search === "all") return inherits;
  return inherits.filter(path => inheritMatchesQualifier(path.decl, ref.scopeQualifier!));
}

/** An inherit or import written in `file` itself, with its place among the others. */
export async function programPathOf(
  ctx: ResolutionContext, file: SourceFile, decl: Declaration,
): Promise<ProgramPath> {
  const paths = await programPaths(ctx, file);
  const known = paths.find(path => path.decl.id === decl.id && path.uri === file.uri);
  return known ?? { decl, uri: file.uri, scopeId: decl.scopeId, order: paths.length, at: decl.range.start };
}

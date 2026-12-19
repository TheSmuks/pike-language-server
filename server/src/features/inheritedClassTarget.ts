/**
 * Inherit targets that do not resolve by their own name, only through what the
 * file makes visible:
 * - a class declared in the file, or merged in from an `#include`d header
 *   (`#include "cls.h"` then `inherit Base;`);
 * - a class in a file reached by another inherit or import
 *   (`inherit "lib.pike"; ... inherit Decoy;`);
 * - a program file in an imported module (`import DirLib; inherit Base;`
 *   → DirLib.pmod/Base.pike).
 * Imports and inherits written in an `#include`d header count as the
 * includer's own: `#include` is textual, so the compiler sees them there.
 *
 * Split out of workspaceResolution.ts to keep both files under 500 lines.
 */

import type { Declaration, SymbolTable } from "./symbolTable";
import type { ResolutionContext } from "./workspaceResolution";
import { isWrittenInFile } from "./query";
import { liveSymbolTable } from "./liveSymbolTable";
import { normalizeUri } from "../util/uri";

export type Target = { uri: string; decl: Declaration };

/** An inherit or import, and the file its path resolves relative to. */
interface Dependency { decl: Declaration; baseUri: string }

/** Nested `#include` depth followed when collecting dependencies. */
const INCLUDE_DEPTH_MAX = 8;

/** Find the target of an inherit `decl` through the file's and its headers' dependencies. */
export async function resolveInheritedClassTarget(
  ctx: ResolutionContext,
  table: SymbolTable,
  decl: Declaration,
  uri: string,
): Promise<Target | null> {
  const dependencies: Dependency[] = [];
  const visible = enclosingScopes(table, decl.scopeId);
  await collectDependencies(ctx, table, uri, new Set([normalizeUri(uri)]), dependencies, 0);
  for (const dependency of dependencies) {
    // What another class of the file inherits gives this one no names.
    if (dependency.baseUri === uri && (dependency.decl.id === decl.id || !visible.has(dependency.decl.scopeId))) continue;
    const target = await resolveThroughDependency(ctx, dependency, decl.name);
    if (target) return target;
  }
  return null;
}

/** A scope and the ones around it. */
function enclosingScopes(table: SymbolTable, from: number): Set<number> {
  const scopes = new Set<number>();
  // Bounded: a scope is added once, and the walk ends at one already added.
  for (let id: number | null = from; id !== null && !scopes.has(id); id = table.scopeById.get(id)?.parentId ?? null) {
    scopes.add(id);
  }
  return scopes;
}

/**
 * A class named like the inherit, declared in the inherit's scope or one
 * enclosing it. Include-merged classes sit in the file scope with their
 * header's coordinates and `sourceUri`.
 */
export function findVisibleClass(table: SymbolTable, decl: Declaration): Declaration | null {
  let scopeId: number | null = decl.scopeId;
  for (let depth = 0; scopeId !== null && depth < table.scopes.length; depth++) {
    const scope = table.scopes.find(s => s.id === scopeId);
    if (!scope) return null;
    for (const id of scope.declarations) {
      const candidate = table.declById.get(id);
      if (candidate?.kind === "class" && candidate.name === decl.name) return candidate;
    }
    scopeId = scope.parentId;
  }
  return null;
}

/**
 * Collect the inherits and imports written in `table`'s file, then those of
 * each header it `#include`s (recursively, up to INCLUDE_DEPTH_MAX), each
 * with the file its path resolves against.
 */
async function collectDependencies(
  ctx: ResolutionContext,
  table: SymbolTable,
  uri: string,
  visited: Set<string>,
  out: Dependency[],
  depth: number,
): Promise<void> {
  const written = table.declarations.filter(d => isWrittenInFile(table, d));
  for (const decl of written) {
    if (decl.kind === "inherit" || decl.kind === "import") out.push({ decl, baseUri: uri });
  }
  if (depth >= INCLUDE_DEPTH_MAX) return;
  for (const include of written.filter(d => d.kind === "include")) {
    const headerUri = await ctx.resolveInclude(include.name, include.name.startsWith("<"), uri);
    if (!headerUri) continue;
    if (visited.has(normalizeUri(headerUri))) continue;
    visited.add(normalizeUri(headerUri));
    const header = await liveSymbolTable(ctx, headerUri);
    if (header) await collectDependencies(ctx, header, headerUri, visited, out, depth + 1);
  }
}

/** Look for `name` as a class in the dependency's file, or a program file below an import. */
async function resolveThroughDependency(
  ctx: ResolutionContext,
  dependency: Dependency,
  name: string,
): Promise<Target | null> {
  const path = dependency.decl.name;
  const isString = path.startsWith('"') && path.endsWith('"');
  const dependencyUri = await ctx.resolveInherit(path, isString, dependency.baseUri);
  if (!dependencyUri) return null;
  const dependencyTable = await liveSymbolTable(ctx, dependencyUri);
  const target = dependencyTable?.declarations.find(
    candidate => candidate.kind === "class" && candidate.name === name,
  );
  if (target) return { uri: target.sourceUri ?? dependencyUri, decl: target };
  if (dependency.decl.kind !== "import" || isString) return null;
  // `import DirLib; inherit Base;` — Base is a program FILE in the imported
  // directory module (DirLib.pmod/Base.pike), not a class inside it.
  const submoduleUri = await resolveImportedSubmodule(ctx, path, dependencyUri, name, dependency.baseUri);
  return submoduleUri ? synthesizeFileClassDecl(name, submoduleUri) : null;
}

/**
 * Resolve `name` as a submodule file of an imported module path. The resolver
 * returns the deepest file it reached, so a tail that names no file comes back
 * as the module itself (or its directory) — neither of which is the answer.
 */
async function resolveImportedSubmodule(
  ctx: ResolutionContext,
  importPath: string,
  importUri: string,
  name: string,
  fromUri: string,
): Promise<string | null> {
  const resolved = await ctx.resolveInherit(`${importPath}.${name}`, false, fromUri);
  if (!resolved) return null;
  if (resolved === importUri) return null;
  if (resolved.endsWith("/")) return null;
  return resolved;
}

/** Synthesize a top-of-file class declaration for files with no explicit class. */
export function synthesizeFileClassDecl(name: string, uri: string): Target {
  return {
    uri,
    decl: {
      id: -1,
      name,
      kind: "class",
      nameRange: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
      range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
      scopeId: -1,
    },
  };
}

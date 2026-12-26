/**
 * Cross-file resolution functions for WorkspaceIndex.
 *
 * Extracted from workspaceIndex.ts to keep file sizes manageable.
 * These functions operate on a resolution context provided by WorkspaceIndex.
 */

import { type ModuleResolver } from "./moduleResolver";
import { type SymbolTable, type Declaration, type Reference, type Scope } from "./symbolTable";
import { containsRange } from "./scope-helpers";
import { isWrittenInFile } from "./query";
import type { FileEntry } from "./workspaceIndex";
import type { OutlineFn } from "./workspaceTypes";
import { normalizeUri, uriToPath } from "../util/uri";
import { synthesizeFileClassDecl, type Target } from "./inheritedClassTarget";
import { resolveGlobalName } from "./globalNames";
import { liveSymbolTable } from "./liveSymbolTable";
import { findInIncludes, PATH_KINDS } from "./includedName";
import { declarationsNamed, scopeDeclarationsNamed } from "./tableLookup";
import { inheritMatchesQualifier, inheritSearchScope } from "./scopeQualifier";
import { bindPathHead } from "./inheritPathBinding";
import { bindModulePath, entityOf, memberOf, scopeAt, targetOf, writtenAt } from "./nameBinding";
import { countsAt, pathsInProgram, pathsInScope, pathsReachableBy, programPaths, scopeChain, type ProgramPath, type SourceFile } from "./programPaths";

// ---------------------------------------------------------------------------
// Context interface
// ---------------------------------------------------------------------------

/**
 * Context provided by WorkspaceIndex for cross-file resolution.
 * All methods/properties are bound to the index instance.
 */
export interface ResolutionContext {
  readonly files: Map<string, FileEntry>;
  readonly getGeneration: () => number;
  readonly getDependents: (uri: string) => Set<string>;
  readonly resolveInherit: (pathText: string, isStringLiteral: boolean, fromUri: string) => Promise<string | null>;
  readonly resolveInclude: (pathText: string, isSystem: boolean, fromUri: string) => Promise<string | null>;
  readonly onDemandIndex: ((uri: string) => Promise<FileEntry | null>) | null;
  /** Null when there is only `onDemandIndex` to ask. */
  readonly outline: OutlineFn | null;
  readonly resolver: ModuleResolver;
  /** The detected Roxen installation's root, or null. */
  readonly roxenHome: string | null;
}

/** Normalize and look up a file entry from the raw files map. */
export function getFile(ctx: ResolutionContext, uri: string): FileEntry | undefined {
  return ctx.files.get(normalizeUri(uri));
}


// Global query preparation lives in globalQueryPrep.ts; re-exported here so
// existing import sites stay unchanged.
export {
  prepareGlobalQuery,
  type GlobalQueryPrepOptions,
} from "./globalQueryPrep";

// ---------------------------------------------------------------------------
// Internal: cross-file resolution helpers
// ---------------------------------------------------------------------------

/**
 * Pair a declaration with the file it is actually written in.
 *
 * A file's symbol table holds clones merged from the files it `#include`s and
 * inherits (see includeWiring.ts / scopeBuilder.ts). A clone's ranges are
 * coordinates in that *other* file, and `sourceUri` names it. Returning the
 * searched file's URI alongside a clone's ranges points the editor at the wrong
 * file and at a line that file may not even have — which is how CTRL+CLICK on a
 * method reached through a directory `module.pmod` opened `module.pmod` itself
 * at a line belonging to a header it includes.
 */
function locate(uri: string, decl: Declaration): { uri: string; decl: Declaration } {
  return { uri: decl.sourceUri ?? uri, decl };
}

/**
 * Programs already resolved during one query, by inherit. An inherit still
 * being resolved maps to null, which ends a cycle of inherits that name each
 * other, and no inherit is resolved twice however many paths reach it.
 */
export type ResolvedPrograms = Map<string, Target | null>;

/** Constants followed that are each another name of the next. */
const ALIASES_MAX = 16;

/**
 * The program an inherit brings in, or the module of an import. Every walk of
 * an inherit chain goes through here. With `constant Alias = Second;` and
 * `inherit Alias;` that is Second, though the name leads to the constant; the
 * constant itself is the answer when its value does not say which program it is.
 */
export async function resolveInheritedProgram(
  ctx: ResolutionContext, file: SourceFile, path: ProgramPath, programs: ResolvedPrograms,
): Promise<Target | null> {
  let target = await pathDeclaration(ctx, file, path, programs);
  for (let hop = 0; target && hop < ALIASES_MAX; hop++) {
    const name: string | undefined = target.decl.programPath ?? (target.decl.kind === "typedef" ? target.decl.declaredType : undefined);
    const entity = name === undefined ? null : await entityOf(ctx, target.uri, target.decl);
    if (name === undefined || entity?.kind !== "declaration") break;
    const { table, uri, decl } = entity;
    const alias: ProgramPath = { decl: { ...decl, kind: "inherit", name }, uri, scopeId: decl.scopeId, order: Infinity, at: decl.range.start };
    const next = await pathDeclaration(ctx, { table, uri }, alias, programs);
    if (!next) break;
    target = next;
  }
  return target;
}

/**
 * What the path of an inherit or import names: a class, a constant, a file or a
 * module, whose URI ends in "/" for a directory without a module.pmod.
 *
 * `file` is the one that is compiled. The path may be written in a header it
 * includes, and then sees the names of `file` too.
 */
export async function pathDeclaration(
  ctx: ResolutionContext, file: SourceFile, path: ProgramPath, programs: ResolvedPrograms,
): Promise<Target | null> {
  const key = `${normalizeUri(file.uri)}#${normalizeUri(path.uri)}#${path.decl.id}`;
  const known = programs.get(key);
  if (known !== undefined) return known;
  programs.set(key, null);
  const target = await findInheritedProgram(ctx, file, path, programs);
  programs.set(key, target);
  return target;
}

async function findInheritedProgram(
  ctx: ResolutionContext, file: SourceFile, path: ProgramPath, programs: ResolvedPrograms,
): Promise<Target | null> {
  const { decl, uri } = path;
  // What the program declares, inherits or imports wins over a module file of
  // the same name: with Thing.pike on the module path, `import Some.Path;
  // inherit Thing;` inherits Some.pmod/Path.pmod/Thing.pike.
  const bound = await bindPathHead(ctx, file, path, programs);
  if (bound) return bound;
  if (decl.kind === "import") {
    const module = await ctx.resolver.resolveImport(decl.name, uriToPath(uri));
    if (module) return synthesizeFileClassDecl(decl.name, module.uri);
    if (decl.name.startsWith('"')) return null;
  }
  return await resolveInheritTarget(ctx, decl, uri, programs)
    ?? await findGlobalClass(ctx, file.table, decl, file.uri);
}

/** A class added to every program's globals with add_constant(). */
async function findGlobalClass(
  ctx: ResolutionContext, table: SymbolTable, decl: Declaration, uri: string,
): Promise<Target | null> {
  if (decl.kind !== "inherit" || !/^\w+$/.test(decl.name)) return null;
  const target = await resolveGlobalName(ctx, table, uri, decl.name);
  return target?.decl.kind === "class" && !target.isObject ? target : null;
}

/**
 * The program a path names by files and module path alone.
 *
 * A string or a name whose every part is a file inherits that whole file, never
 * a class in it: with `class X` in X.pmod, Pike 8.0.1116 inherits the module
 * for `inherit X;` and the class for `inherit X.X;`.
 */
async function resolveInheritTarget(
  ctx: ResolutionContext, decl: Declaration, fromUri: string, programs: ResolvedPrograms,
): Promise<Target | null> {
  if (decl.name.startsWith('"')) {
    const fileUri = await ctx.resolveInherit(decl.name, true, fromUri);
    return fileUri ? synthesizeFileClassDecl(decl.name, fileUri) : null;
  }
  const entity = await bindModulePath(ctx, decl.name, fromUri, programs);
  return entity && targetOf(entity, decl.name);
}

/**
 * The first of `paths` that has the name, except that a prototype only wins
 * when no inherit defines the function: smtprelay.pike's `mixed query(…);` is
 * there for roxen.pike to mix in the real one, and Pike calls the real one.
 *
 * A directory an import holds comes back as a target whose URI ends in "/".
 */
export async function searchPaths(
  ctx: ResolutionContext, ref: Reference, file: SourceFile, paths: readonly ProgramPath[],
  programs: ResolvedPrograms, seen: Set<string>, depth: number,
): Promise<Target | null> {
  let prototype: Target | null = null;
  let prototypeScopeId: number | null = null;
  for (const path of paths) {
    const isImport = path.decl.kind === "import";
    // Only the same program's other inherits can define it, not an outer class's.
    if (prototype && (path.scopeId !== prototypeScopeId || isImport)) return prototype;
    const program = await resolveInheritedProgram(ctx, file, path, programs);
    if (!program) continue;
    const found = isImport
      ? await importedName(ctx, program, ref.name, programs)
      : await memberThroughInherit(ctx, ref, program, seen, depth, programs);
    if (!found) continue;
    if (!found.decl.isPrototype) return found;
    prototype ??= found;
    prototypeScopeId ??= path.scopeId;
  }
  return prototype;
}

/** A member of an imported module: of its module file, or a file beside that. */
async function importedName(
  ctx: ResolutionContext, module: Target, name: string, programs: ResolvedPrograms,
): Promise<Target | null> {
  const imported = await entityOf(ctx, module.uri, module.decl);
  const member = imported && await memberOf(ctx, imported, name, programs);
  if (!member) return null;
  return member.kind === "file" ? synthesizeFileClassDecl(name, member.uri) : { uri: member.uri, decl: member.decl };
}

/** `ref`'s name as a member of the program an inherit names. */
async function memberThroughInherit(
  ctx: ResolutionContext, ref: Reference, program: Target,
  seen: Set<string>, depth: number, programs: ResolvedPrograms,
): Promise<Target | null> {
  const table = await liveSymbolTable(ctx, program.uri);
  const scope = table && inheritedProgramScope(table, program.decl);
  if (!table || !scope) return null;
  return findInheritableDeclaration(table, scope, program.uri, ref.name)
    ?? await findInheritableInclude(ctx, table, scope, program.uri, ref.name)
    ?? await resolveUnresolvedReference(ctx, ref, table, program.uri, programs, { scope, seen, depth: depth + 1 });
}

/**
 * The scope whose members an inherit brings in.
 *
 * Inheriting a class brings in that class's members, not the file around it:
 * with `class T { inherit .M.Tag; … Roxen … }` Pike 8.0.1116 reports
 * `Undefined identifier Roxen.` although M's module.pmod declares `Roxen` at
 * top level. Inheriting a file (or a target this table cannot place as one of
 * its own classes) brings in the file's top level.
 */
export function inheritedProgramScope(table: SymbolTable, target: Declaration): Scope | undefined {
  // A constant or typedef: the file around it is not what it names.
  if (target.kind !== "class") return undefined;
  // By position, not id: a class of an included header carries the id it has
  // in the including file's table.
  const { start } = target.nameRange;
  const own = declarationsNamed(table, target.name).find(d =>
    d.kind === "class" && isWrittenInFile(table, d) &&
    d.nameRange.start.line === start.line && d.nameRange.start.character === start.character);
  if (own) {
    const body = table.scopes.find(scope =>
      scope.kind === "class" && scope.parentId === own.scopeId && containsRange(own.range, scope.range));
    if (body) return body;
  }
  return table.scopes.find(scope => scope.kind === "file");
}

/**
 * A member of `scope` that an inheriting program can see by name.
 *
 * `private` members are not inherited: with `inherit "mfile";` Pike 8.0.1116
 * prints mfile's `protected` variable but reports `Undefined identifier
 * hidden.` for its `private` one. Locals of the inherited file's functions are
 * not members at all.
 */
function findInheritableDeclaration(
  table: SymbolTable,
  scope: Scope,
  uri: string,
  name: string,
): { uri: string; decl: Declaration } | null {
  const decl = scopeDeclarationsNamed(table, scope, name).find(isInheritable);
  return decl ? locate(uri, decl) : null;
}

/**
 * A member the inherited file gets from a header that is not merged into its
 * table yet: `constant MODULE_TAG` reaches every Roxen module this way.
 */
export async function findInheritableInclude(
  ctx: ResolutionContext, table: SymbolTable, scope: Scope, uri: string, name: string,
): Promise<{ uri: string; decl: Declaration } | null> {
  const found = await findInIncludes(ctx, table, uri, name, [scope]);
  return found && isInheritable(found.decl) ? found : null;
}

/**
 * Not a private member; not a macro, which is text of its own file only; not
 * an inherit, whose name is no identifier: after `inherit Stdio.File;` Pike
 * 8.0.1116 reports `Undefined identifier File.` for `File.x`.
 */
export function isInheritable(decl: Declaration): boolean {
  return decl.kind !== "macro" && !PATH_KINDS.has(decl.kind) && !decl.modifiers?.includes("private");
}

/**
 * The inherit that `name::` means, and the file it takes effect in. Pike
 * 8.0.1116 looks in what the program inherits too, before the class around it:
 * the one with the fewest hops, and of several the last. With
 * `inherit "mid.pike";`, where mid.pike says `inherit "base.pike" : low;`,
 * `low::rate()` is base.pike's.
 */
export async function qualifiedPath(
  ctx: ResolutionContext, file: SourceFile, scopeId: number | null, name: string, programs: ResolvedPrograms,
): Promise<{ file: SourceFile; path: ProgramPath } | null> {
  for (const { id } of scopeChain(file.table, scopeId)) {
    const seen = new Set<string>();
    let level = [{ file, scopeId: id, depth: 0 }];
    while (level.length > 0) {
      const above: typeof level = [];
      for (const program of level) {
        const paths = pathsInScope(await programPaths(ctx, program.file), program.scopeId)
          .filter(({ decl }) => decl.kind === "inherit");
        const path = paths.find(({ decl }) => inheritMatchesQualifier(decl, name));
        if (path) return { file: program.file, path };
        if (program.depth < INHERIT_DEPTH_MAX) above.push(...await programsAbove(ctx, program, paths, programs, seen));
      }
      level = above;
    }
  }
  return null;
}

/** The programs that `paths` of one inherit, those apart that were `seen` before. */
async function programsAbove(
  ctx: ResolutionContext, { file, depth }: { file: SourceFile; depth: number }, paths: readonly ProgramPath[],
  programs: ResolvedPrograms, seen: Set<string>,
): Promise<Array<{ file: SourceFile; scopeId: number; depth: number }>> {
  const above: Array<{ file: SourceFile; scopeId: number; depth: number }> = [];
  for (const path of paths) {
    const target = await resolveInheritedProgram(ctx, file, path, programs);
    const table = target && await liveSymbolTable(ctx, target.uri);
    const scope = table && inheritedProgramScope(table, target.decl);
    if (!scope || seen.has(`${target.uri}#${scope.id}`)) continue;
    seen.add(`${target.uri}#${scope.id}`);
    above.push({ file: { table, uri: target.uri }, scopeId: scope.id, depth: depth + 1 });
  }
  return above;
}

/** One program whose inherits are searched, instead of all around a reference. */
export interface ProgramSearch {
  scope: Scope;
  /** The blocks in it around the name, from the inside out: they can have imports. */
  blocks?: readonly Scope[];
  /**
   * The name is written in this program, so its imports count. They are
   * lexical: after `inherit "a.pike";`, where a.pike says `import M;`, Pike
   * 8.0.1116 reports `Undefined identifier` for a name of M.
   */
  isLexical?: true;
  /** The programs already on the way here, and how many hops that was. */
  seen?: Set<string>;
  depth?: number;
}

/**
 * Inherits followed above each other. Pike has no limit, and a chain of 12 is
 * valid: this one only bounds the recursion, and rename refuses at it.
 */
export const INHERIT_DEPTH_MAX = 64;

/** A name through what the programs around it, or the one in `search`, inherit and import. */
export async function resolveUnresolvedReference(
  ctx: ResolutionContext, ref: Reference, table: SymbolTable, uri: string,
  programs: ResolvedPrograms, search?: ProgramSearch,
): Promise<Target | null> {
  const seen = search?.seen ?? new Set<string>();
  const depth = search?.depth ?? 0;
  // Programs, not files: a class chain usually stays within one file.
  const program = `${uri}#${search?.scope.id ?? "start"}`;
  if (seen.has(program) || depth > INHERIT_DEPTH_MAX) return null;
  seen.add(program);

  const file = { table, uri };
  const all = await programPaths(ctx, file);
  if (all.length === 0) return null;
  // No implicit directory module.pmod: a file inside Foo.pmod/ does not see
  // Foo.pmod/module.pmod's names by their bare name. With `string pub;` in
  // M.pmod/module.pmod, both M.pmod/sib.pike and M.pmod/sib.pmod writing
  // `return pub;` fail under Pike 8.0.1116 with `Undefined identifier pub.`
  // Roxen's RXML.pmod files write `RXML.parse_error`, not `parse_error`.
  const isNamed = !search && ref.kind === "scope_access" && inheritSearchScope(ref) === "named";
  if (isNamed) {
    const named = await qualifiedPath(ctx, file, scopeAt(table, ref.loc), ref.scopeQualifier!, programs);
    return named && await searchPaths(ctx, ref, named.file, [named.path], programs, seen, depth);
  }
  const paths = search
    ? pathsInProgram(all, [...search.blocks ?? [], search.scope]).filter(path => search.isLexical || path.decl.kind === "inherit")
    : pathsReachableBy(ref, table, scopeAt(table, ref.loc), all);
  const counting = paths.filter(path => countsAt(path, writtenAt(ref)));
  return await searchPaths(ctx, ref, file, counting, programs, seen, depth);
}

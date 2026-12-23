/**
 * Cross-file resolution functions for WorkspaceIndex.
 *
 * Extracted from workspaceIndex.ts to keep file sizes manageable.
 * These functions operate on a resolution context provided by WorkspaceIndex.
 */

import { type ModuleResolver } from "./moduleResolver";
import { type SymbolTable, type Declaration, type Reference, type Scope } from "./symbolTable";
import { isWrittenInFile } from "./query";
import type { FileEntry } from "./workspaceIndex";
import type { OutlineFn } from "./workspaceTypes";
import { normalizeUri, uriToPath } from "../util/uri";
import { synthesizeFileClassDecl, type Target } from "./inheritedClassTarget";
import { resolveGlobalName } from "./globalNames";
import { liveSymbolTable } from "./liveSymbolTable";
import { findInIncludes, PATH_KINDS } from "./includedName";
import { declarationsNamed, scopeDeclarationsNamed } from "./tableLookup";
import { bindPathHead } from "./inheritPathBinding";
import { entityOf, memberOf, scopeAt } from "./nameBinding";
import { pathsInScope, pathsReachableBy, programPaths, type ProgramPath, type SourceFile } from "./programPaths";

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
 * Find the target declaration in an indexed file based on the inherit path pattern.
 * Handles .pmod, string-literal, dotted-path, and identifier inherits.
 */
function findTargetDeclInFile(
  decl: Declaration,
  table: SymbolTable,
  targetUri: string,
  isStringLit: boolean,
): { uri: string; decl: Declaration } | null {
  // For directory modules (.pmod/), the target brings all top-level symbols into scope.
  // Return the first class declaration as a representative target.
  if (targetUri.endsWith(".pmod")) {
    return findTargetClassOrProgram(table, decl.name, targetUri);
  }

  // For string literal inherits (file paths like "cross-inherit-simple-a.pike"):
  // return the first class found (the entire file's symbols are inherited).
  if (isStringLit) {
    return findTargetClassOrProgram(table, decl.name, targetUri);
  }

  // For dotted-path inherits to .pike files (e.g., "inherit Cache.Storage.Base"
  // resolving to Base.pike): the .pike file is an implicit class.
  const isDottedPath = decl.name.includes(".");
  if (isDottedPath && targetUri.endsWith(".pike")) {
    return findTargetClassOrProgram(table, decl.name, targetUri);
  }

  // For identifier inherits/imports: look for a matching declaration first,
  // then fall back to top-of-file for implicit classes.
  const inheritName = decl.alias ?? decl.name;
  for (const targetDecl of table.declarations) {
    if (targetDecl.name === inheritName) {
      return locate(targetUri, targetDecl);
    }
  }

  // No matching declaration found — for .pike/.pmod files the file IS the class.
  if (targetUri.endsWith(".pike") || targetUri.endsWith(".pmod")) {
    return synthesizeFileClassDecl(inheritName, targetUri);
  }

  return null;
}

/**
 * The class an inherit path names, or the target file itself as a program.
 *
 * `inherit "foo.pike";` and `inherit some_module;` inherit the PROGRAM compiled
 * from that whole file, not any class inside it. Falling back to the first
 * class declared in the file picked an arbitrary one: Roxen's
 * `inherit "module";` landed on `class ModuleJSONLogger` 48 lines into
 * module.pike, and `inherit cross_lib_module;` on `class Calculator`, one of
 * four unrelated top-level symbols that module happens to declare. The file's
 * own top is the honest answer, and it is already what this resolver returns
 * when the file declares no class at all.
 */
function findTargetClassOrProgram(
  table: SymbolTable,
  name: string,
  targetUri: string,
): { uri: string; decl: Declaration } {
  // A dotted inherit path names its target class by the final segment
  // (`.Util.Counter` → class Counter). Prefer that exact class so a module
  // file holding several classes resolves to the right one.
  const tail = name.split(".").filter(s => s.length > 0).pop();
  if (tail) {
    const named = table.declarations.find(
      d => d.kind === "class" && d.name === tail,
    );
    if (named) return locate(targetUri, named);
  }

  return synthesizeFileClassDecl(name, targetUri);
}

/**
 * Programs already resolved during one query, by inherit. An inherit still
 * being resolved maps to null, which ends a cycle of inherits that name each
 * other, and no inherit is resolved twice however many paths reach it.
 */
export type ResolvedPrograms = Map<string, Target | null>;

/**
 * The program an inherit names, or the module an import names: its URI ends in
 * "/" for a directory without a module.pmod. Every walk of an inherit chain
 * goes through here, so following a member finds whatever following the
 * inherit itself finds.
 *
 * `file` is the one that is compiled. The path may be written in a header it
 * includes, and then sees the names of `file` too.
 */
export async function resolveInheritedProgram(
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
  return await resolveInheritTarget(ctx, decl, uri)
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

async function resolveInheritTarget(
  ctx: ResolutionContext,
  decl: Declaration,
  fromUri: string,
): Promise<{
  uri: string; decl: Declaration;
} | null> {
  const isStringLit = decl.name.startsWith('"') && decl.name.endsWith('"');
  const targetUri = await ctx.resolveInherit(decl.name, isStringLit, fromUri);
  if (!targetUri) return null;

  const table = await liveSymbolTable(ctx, targetUri);
  return table && findTargetDeclInFile(decl, table, targetUri, isStringLit);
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
      scope.kind === "class" && scope.parentId === own.scopeId &&
      scope.range.start.line >= own.range.start.line &&
      scope.range.end.line <= own.range.end.line);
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
  if (scope.kind !== "file") return null;
  const found = await findInIncludes(ctx, table, uri, name);
  return found && isInheritable(found.decl) ? found : null;
}

/**
 * Not a private member; not a macro, which is text of its own file only; not
 * an inherit, whose name is no identifier: after `inherit Stdio.File;` Pike
 * 8.0.1116 reports `Undefined identifier File.` for `File.x`.
 */
function isInheritable(decl: Declaration): boolean {
  return decl.kind !== "macro" && !PATH_KINDS.has(decl.kind) && !decl.modifiers?.includes("private");
}

/** One program whose inherits are searched, instead of all around a reference. */
export interface ProgramSearch {
  scope: Scope;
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

const INHERIT_DEPTH_MAX = 10;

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
  const all = await programPaths(ctx, file, programs);
  if (all.length === 0) return null;
  // No implicit directory module.pmod: a file inside Foo.pmod/ does not see
  // Foo.pmod/module.pmod's names by their bare name. With `string pub;` in
  // M.pmod/module.pmod, both M.pmod/sib.pike and M.pmod/sib.pmod writing
  // `return pub;` fail under Pike 8.0.1116 with `Undefined identifier pub.`
  // Roxen's RXML.pmod files write `RXML.parse_error`, not `parse_error`.
  const paths = search
    ? pathsInScope(all, search.scope.id).filter(path => search.isLexical || path.decl.kind === "inherit")
    : pathsReachableBy(ref, table, scopeAt(table, ref.loc), all);
  return await searchPaths(ctx, ref, file, paths, programs, seen, depth);
}

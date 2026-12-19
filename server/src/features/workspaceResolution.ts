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
import { normalizeUri } from "../util/uri";
import { inheritsReachableBy } from "./scopeQualifier";
import {
  findVisibleClass, resolveInheritedClassTarget, synthesizeFileClassDecl, type Target,
} from "./inheritedClassTarget";
import { resolveGlobalName } from "./globalNames";
import { indexOnDemand, liveSymbolTable } from "./liveSymbolTable";
import { findInIncludes, PATH_KINDS } from "./includedName";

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
  targetEntry: FileEntry,
  targetUri: string,
  isStringLit: boolean,
): { uri: string; decl: Declaration } | null {
  const table = targetEntry.symbolTable;
  if (!table) return null;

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
 * The program an inherit or import names. Every walk of an inherit chain goes
 * through here, so following a member finds whatever following the inherit
 * itself finds.
 */
export async function resolveInheritedProgram(
  ctx: ResolutionContext,
  table: SymbolTable,
  decl: Declaration,
  uri: string,
  programs: ResolvedPrograms,
): Promise<Target | null> {
  const key = `${normalizeUri(uri)}#${decl.id}`;
  const known = programs.get(key);
  if (known !== undefined) return known;
  programs.set(key, null);
  const target = await findInheritedProgram(ctx, table, decl, uri, programs);
  programs.set(key, target);
  return target;
}

async function findInheritedProgram(
  ctx: ResolutionContext,
  table: SymbolTable,
  decl: Declaration,
  uri: string,
  programs: ResolvedPrograms,
): Promise<Target | null> {
  // A class in scope wins over a module file of the same name: with Foo.pike
  // beside it, `class Foo {…} class Kid { inherit Foo; }` inherits the class.
  if (decl.kind === "inherit") {
    const visible = findVisibleClass(table, decl);
    if (visible) return locate(uri, visible);
  }
  const direct = await resolveInheritTarget(ctx, decl, uri);
  if (direct) return direct;
  if (decl.kind === "inherit") {
    const inherited = await findClassThroughInherits(ctx, table, decl, uri, programs);
    if (inherited) return inherited;
  }
  return await resolveInheritedClassTarget(ctx, table, decl, uri)
    ?? await findGlobalClass(ctx, table, decl, uri);
}

/**
 * A class the inherit's own program, or one enclosing it, inherits:
 * `inherit "lib.pike"; inherit Frame;` and, with the parent named,
 * `inherit "lib.pike" : parent; class Frame { inherit parent::Frame; }`.
 */
async function findClassThroughInherits(
  ctx: ResolutionContext,
  table: SymbolTable,
  decl: Declaration,
  uri: string,
  programs: ResolvedPrograms,
): Promise<Target | null> {
  const path = /^(?:(\w*)::)?(\w+)$/.exec(decl.name);
  if (!path) return null;
  const [, qualifier, name] = path;
  if (qualifier === "global") {
    const own = table.declarations.find(d =>
      d.kind === "class" && d.name === name && table.scopeById.get(d.scopeId)?.kind === "file");
    if (own) return locate(uri, own);
  }
  const ref: Reference = {
    name,
    loc: decl.nameRange.start,
    kind: qualifier === undefined ? "inherit_ref" : "scope_access",
    resolvesTo: null,
    confidence: "low",
    ...(qualifier === undefined ? {} : { scopeQualifier: qualifier }),
  };
  const found = await resolveUnresolvedReference(ctx, ref, table, uri, programs);
  return found?.decl.kind === "class" ? found : null;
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

  let targetEntry = getFile(ctx, targetUri);

  // On-demand indexing: if the target file is not yet indexed and an
  // on-demand callback is registered, trigger indexing so we can resolve
  // into it.
  if (!targetEntry?.symbolTable && ctx.onDemandIndex) {
    targetEntry = await indexOnDemand(ctx, targetUri);
  }

  if (!targetEntry?.symbolTable) return null;

  return findTargetDeclInFile(decl, targetEntry, targetUri, isStringLit);
}

/**
 * The last inherit that has the name wins, except that a prototype only wins
 * when no inherit defines the function: smtprelay.pike's `mixed query(…);` is
 * there for roxen.pike to mix in the real one, and Pike calls the real one.
 */
async function searchInheritChainForSymbol(
  ctx: ResolutionContext,
  ref: Reference,
  table: SymbolTable,
  uri: string,
  seen: Set<string>,
  currentDepth: number,
  programScope: Scope | undefined,
  programs: ResolvedPrograms,
): Promise<{ uri: string; decl: Declaration } | null> {
  let prototype: Target | null = null;
  let prototypeScopeId: number | null = null;
  for (const decl of inheritsReachableBy(ref, table, currentDepth)) {
    // Only the same program's other inherits can define it, not an outer class's.
    if (prototype && (decl.scopeId !== prototypeScopeId || decl.kind === "import")) return prototype;
    // Past the first hop, only the inherits of the inherited program count —
    // not every inherit written anywhere in its file.
    if (programScope && !programScope.declarations.includes(decl.id)) continue;
    const target = await resolveInheritedProgram(ctx, table, decl, uri, programs);
    if (!target) continue;
    const targetTable = await liveSymbolTable(ctx, target.uri);
    if (!targetTable) continue;
    const targetScope = inheritedProgramScope(targetTable, target.decl);
    if (!targetScope) continue;
    const found = findInheritableDeclaration(targetTable, targetScope, target.uri, ref.name)
      ?? await findInheritableInclude(ctx, targetTable, targetScope, target.uri, ref.name)
      ?? await resolveUnresolvedReference(
        ctx, ref, targetTable, target.uri, programs, seen, currentDepth + 1, targetScope,
      );
    if (!found) continue;
    if (!found.decl.isPrototype) return found;
    prototype ??= found;
    prototypeScopeId ??= decl.scopeId;
  }
  return prototype;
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
  const own = table.declById.get(target.id);
  const isOwnClass = own !== undefined && own.kind === "class" &&
    own.name === target.name && isWrittenInFile(table, own);
  if (isOwnClass) {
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
  for (const id of scope.declarations) {
    const decl = table.declById.get(id);
    if (!decl || decl.name !== name) continue;
    if (!isInheritable(decl)) continue;
    return locate(uri, decl);
  }
  return null;
}

/**
 * A member the inherited file gets from a header that is not merged into its
 * table yet: `constant MODULE_TAG` reaches every Roxen module this way.
 */
async function findInheritableInclude(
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

export async function resolveUnresolvedReference(
  ctx: ResolutionContext,
  ref: Reference,
  table: SymbolTable,
  uri: string,
  programs: ResolvedPrograms,
  visited?: Set<string>,
  depth?: number,
  programScope?: Scope,
): Promise<{ uri: string; decl: Declaration } | null> {
  const MAX_DEPTH = 10;
  const seen = visited ?? new Set<string>();
  const currentDepth = depth ?? 0;

  // Cycle detection: don't revisit a program already on the resolution path.
  // Programs, not files: a class chain usually stays within one file.
  const program = `${uri}#${programScope?.id ?? "start"}`;
  if (seen.has(program)) return null;
  seen.add(program);

  // Depth limit: prevent unbounded recursion on deeply nested inherit chains.
  if (currentDepth > MAX_DEPTH) return null;

  // Try explicit inherit chain
  const fromInherit = await searchInheritChainForSymbol(
    ctx, ref, table, uri, seen, currentDepth, programScope, programs,
  );
  if (fromInherit) return fromInherit;

  // No implicit directory module.pmod: a file inside Foo.pmod/ does not see
  // Foo.pmod/module.pmod's names by their bare name. With `string pub;` in
  // M.pmod/module.pmod, both M.pmod/sib.pike and M.pmod/sib.pmod writing
  // `return pub;` fail under Pike 8.0.1116 with `Undefined identifier pub.`
  // Roxen's RXML.pmod files write `RXML.parse_error`, not `parse_error`.
  return null;
}

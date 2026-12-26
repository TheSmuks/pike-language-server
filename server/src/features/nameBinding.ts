/**
 * Binding a name the way Pike's compiler does, from any place in any file.
 *
 * The order, each step checked against Pike 8.0.1116: the scopes around the
 * place from the inside out (for a class or the file, its own names
 * first, those of `#include`d headers among them, then what it inherits, last
 * inherit first, then its imports), constants added with add_constant(), and
 * modules on the module path.
 *
 * A name is bound where it is WRITTEN: `conf` declared as `Configuration conf`
 * in prototypes.pike has the Configuration prototypes.pike sees, whatever the
 * file doing `id->conf` calls by that name.
 */

import type { Declaration, Location, Reference, Scope, SymbolTable } from "./symbolTable";
import {
  findInheritableInclude, inheritedProgramScope, resolveUnresolvedReference,
  type ProgramSearch, type ResolutionContext, type ResolvedPrograms,
} from "./workspaceResolution";
import { resolveGlobalName } from "./globalNames";
import { synthesizeFileClassDecl } from "./inheritedClassTarget";
import { liveSymbolTable } from "./liveSymbolTable";
import { isDeclaredAt } from "./localVisibility";
import { findInIncludes, PATH_KINDS } from "./includedName";
import { declarationsNamed, scopeDeclarationsNamed } from "./tableLookup";
import { programsAround, scopeChain } from "./programPaths";
import { containsRange } from "./scope-helpers";
import { memoize } from "../util/memoize";
import { normalizeUri, uriToPath } from "../util/uri";
import type { ModuleResolver } from "./moduleResolver";

/** A position whose surrounding scopes decide what a name means. */
export interface Place { table: SymbolTable; uri: string; scopeId: number | null; at: Location }

export type Entity =
  /** A declaration, with the table of the file it is written in. */
  | { kind: "declaration"; table: SymbolTable; uri: string; decl: Declaration; returns?: string }
  /** What a whole file compiles to: an object for a module, else a program. */
  | { kind: "file"; uri: string; isObject: boolean };

export type DeclarationEntity = Extract<Entity, { kind: "declaration" }>;

export function fileEntity(uri: string): Entity {
  return { kind: "file", uri, isObject: !uri.endsWith(".pike") };
}

/** The place a declaration is written at: where the names in its type bind. */
export function placeOf(entity: DeclarationEntity): Place {
  const { table, uri, decl } = entity;
  return { table, uri, scopeId: decl.scopeId, at: decl.nameRange.start };
}

/** Where an editor should go for an entity reached by `name`. */
export function targetOf(entity: Entity, name: string): { uri: string; decl: Declaration } | null {
  if (entity.kind === "declaration") return { decl: entity.decl, uri: entity.uri };
  // A directory module without a module.pmod is a place no editor can open.
  if (entity.uri.endsWith("/")) return null;
  return synthesizeFileClassDecl(name, entity.uri);
}

/** After every other position of a file. */
const FILE_END: Location = { line: Number.MAX_SAFE_INTEGER, character: 0 };

/**
 * Where a reference counts as written. A name in a macro's body binds where the
 * macro expands: after `#define MK Y()` an import below it still gives `Y`.
 */
export function writtenAt(ref: Reference): Location {
  return ref.inMacro ? FILE_END : ref.loc;
}

/** Asked several times for each candidate of a query, against all scopes of a large file. */
const scopeOfReference = new WeakMap<Reference, number | null>();

/** The place a reference is written at. */
export function placeOfReference(table: SymbolTable, uri: string, ref: Reference): Place {
  let scopeId = scopeOfReference.get(ref);
  if (scopeId === undefined) scopeOfReference.set(ref, scopeId = scopeAt(table, ref.loc));
  return { table, uri, scopeId, at: writtenAt(ref) };
}

/** The innermost scope of this file's own text around a position. */
export function scopeAt(table: SymbolTable, at: Location): number | null {
  let best: Scope | null = null;
  for (const scope of table.scopes) {
    // A scope copied from an inherited class has another file's range.
    if (scope.sourceUri !== undefined || !covers(scope, at)) continue;
    // Scopes nest, so of two that cover the position the later start is inner.
    if (best === null || startsAtOrAfter(scope, best)) best = scope;
  }
  return best?.id ?? null;
}

/** The class a place is in, or the file when there is none. */
export function programAround({ table, uri, scopeId }: Place): Entity | null {
  const scope = scopeChain(table, scopeId).find(({ kind }) => kind === "class");
  if (!scope) return fileEntity(uri);
  const { range, parentId } = scope;
  const owner = table.declarations.find(d =>
    d.kind === "class" && d.sourceUri === undefined && d.scopeId === parentId &&
    containsRange(d.range, range));
  return owner ? { kind: "declaration", table, uri, decl: owner } : null;
}

function covers(scope: Scope, at: Location): boolean {
  const { start, end } = scope.range;
  const startsBefore = start.line < at.line || (start.line === at.line && start.character <= at.character);
  return startsBefore && (end.line > at.line || (end.line === at.line && end.character >= at.character));
}

function startsAtOrAfter(scope: Scope, other: Scope): boolean {
  const a = scope.range.start;
  const b = other.range.start;
  return a.line > b.line || (a.line === b.line && a.character >= b.character);
}

/** Bind `name` as written at `place`. */
export async function bindName(ctx: ResolutionContext, place: Place, name: string): Promise<Entity | null> {
  return await bindInScopes(ctx, place, name)
    ?? await bindGlobal(ctx, place, name)
    ?? await bindModule(ctx, name, place.uri);
}

/** A name from the scopes around a place: each one's own, then what it inherits and imports. */
export async function bindInScopes(ctx: ResolutionContext, place: Place, name: string): Promise<Entity | null> {
  const { table, uri } = place;
  const programs: ResolvedPrograms = new Map();
  for (const scopes of programsAround(table, place.scopeId)) {
    for (const scope of scopes) {
      const own = ownDeclaration(table, scope, name, place.at);
      if (own) return await entityOf(ctx, uri, own);
      const included = await findInIncludes(ctx, table, uri, name, [scope]);
      if (included) return await entityOf(ctx, included.uri, included.decl);
    }
    const search = { scope: scopes[scopes.length - 1], blocks: scopes.slice(0, -1), isLexical: true as const };
    const inherited = await inheritedMember(ctx, table, uri, search, name, programs, place.at);
    if (inherited) return inherited;
  }
  return null;
}

/** A name declared directly in a scope and, in a block, above the place. */
function ownDeclaration(table: SymbolTable, scope: Scope, name: string, at: Location): Declaration | null {
  const isProgram = scope.kind === "class" || scope.kind === "file";
  for (const decl of scopeDeclarationsNamed(table, scope, name)) {
    if (PATH_KINDS.has(decl.kind)) continue;
    if (isProgram) return decl;
    if (isDeclaredAt(decl, at, () => scope.declarations.map(id => table.declById.get(id)))) return decl;
  }
  return null;
}

/** A member a program gets from what it inherits or, for a name written in it, imports. */
async function inheritedMember(
  ctx: ResolutionContext, table: SymbolTable, uri: string, search: ProgramSearch, name: string,
  programs: ResolvedPrograms, at: Location = search.scope.range.start,
): Promise<Entity | null> {
  const ref: Reference = {
    name, loc: at, kind: "identifier", resolvesTo: null, confidence: "low",
  };
  const found = await resolveUnresolvedReference(ctx, ref, table, uri, programs, search);
  return found ? await entityOf(ctx, found.uri, found.decl) : null;
}

/** A declaration, in the table of the file that really holds it. */
export async function entityOf(ctx: ResolutionContext, uri: string, decl: Declaration): Promise<Entity | null> {
  if (decl.scopeId === -1) return fileEntity(decl.sourceUri ?? uri);
  const home = normalizeUri(decl.sourceUri ?? uri);
  const table = await liveSymbolTable(ctx, home);
  if (!table) return null;
  const { start } = decl.nameRange;
  const written = declarationsNamed(table, decl.name).find(d =>
    d.sourceUri === undefined &&
    d.nameRange.start.line === start.line && d.nameRange.start.character === start.character);
  return written ? { kind: "declaration", table, uri: home, decl: written } : null;
}

async function bindGlobal(ctx: ResolutionContext, place: Place, name: string): Promise<Entity | null> {
  const global = await resolveGlobalName(ctx, place.table, place.uri, name);
  if (!global) return null;
  if (global.decl.scopeId === -1 && global.decl.kind === "class") {
    return { kind: "file", uri: global.uri, isObject: global.isObject === true };
  }
  if (global.decl.scopeId === -1) {
    const { uri, decl, returns } = global;
    return { kind: "declaration", table: place.table, uri, decl, ...(returns ? { returns } : {}) };
  }
  return await entityOf(ctx, global.uri, global.decl);
}

async function bindModule(ctx: ResolutionContext, name: string, fromUri: string): Promise<Entity | null> {
  const module = await ctx.resolver.resolveModule(name, uriToPath(fromUri));
  return module ? fileEntity(module.uri) : null;
}

/** The program a class declaration or a file compiles to. */
export async function programScope(
  ctx: ResolutionContext, entity: Entity,
): Promise<{ table: SymbolTable; uri: string; scope: Scope } | null> {
  if (entity.kind === "declaration") {
    if (entity.decl.kind !== "class") return null;
    const scope = inheritedProgramScope(entity.table, entity.decl);
    return scope ? { table: entity.table, uri: entity.uri, scope } : null;
  }
  if (entity.uri.endsWith("/")) return null;
  const table = await liveSymbolTable(ctx, entity.uri);
  const scope = table?.scopes.find(s => s.kind === "file");
  return table && scope ? { table, uri: entity.uri, scope } : null;
}

/** Looked up on disk once per request. */
const submodules = new WeakMap<ResolutionContext, ModuleResolver["resolveSubModule"]>();

function submodulesOf(ctx: ResolutionContext): ModuleResolver["resolveSubModule"] {
  let find = submodules.get(ctx);
  if (!find) submodules.set(ctx, find = memoize((parent: string, name: string) => ctx.resolver.resolveSubModule(parent, name)));
  return find;
}

/** The member `name` of a class or file: its own, else an inherited one. */
export async function memberOf(
  ctx: ResolutionContext, entity: Entity, name: string, programs: ResolvedPrograms = new Map(),
): Promise<Entity | null> {
  const program = await programScope(ctx, entity);
  let hidden: Declaration | null = null;
  if (program) {
    const { table, uri, scope } = program;
    const own = memberDeclaration(table, scope, name);
    const isHidden = own?.modifiers?.some(m => m === "protected" || m === "private") ?? false;
    if (own && !isHidden) return await entityOf(ctx, uri, own);
    hidden = own;
    const included = own ? null : await findInheritableInclude(ctx, table, scope, uri, name);
    if (included) return await entityOf(ctx, included.uri, included.decl);
    const inherited = own ? null : await inheritedMember(ctx, table, uri, { scope }, name, programs);
    if (inherited) return inherited;
  }
  // A directory module also has the files beside its module.pmod, and
  // `RXML.PXml` is PXml.pike although module.pmod has a protected PXml.
  const submodule = entity.kind === "file" ? await submodulesOf(ctx)(entity.uri, name) : null;
  if (submodule) return fileEntity(submodule);
  // Indexing cannot reach a protected member, but it is what the code means.
  return program && hidden ? await entityOf(ctx, program.uri, hidden) : null;
}

/** A macro or header name is text in the file, not a member of its program. */
function memberDeclaration(table: SymbolTable, scope: Scope, name: string): Declaration | null {
  for (const decl of scopeDeclarationsNamed(table, scope, name)) {
    if (PATH_KINDS.has(decl.kind) || decl.kind === "macro") continue;
    return decl;
  }
  return null;
}

/** Bind a path such as `RXML.Type`, or `.Util.Counter` from the file's directory. */
export async function bindPath(ctx: ResolutionContext, place: Place, path: string): Promise<Entity | null> {
  if (path.startsWith(".")) return await bindModulePath(ctx, path, place.uri, new Map());
  const [head, ...rest] = path.split(".");
  return await followPath(ctx, await bindName(ctx, place, head), rest, new Map());
}

/** Bind a path whose first name is a module, not a name of the program around it. */
export async function bindModulePath(
  ctx: ResolutionContext, path: string, fromUri: string, programs: ResolvedPrograms,
): Promise<Entity | null> {
  const [, head, tail] = /^(\.?[^.]*)(.*)$/.exec(path) ?? [];
  if (!head) return null;
  return await followPath(ctx, await bindModule(ctx, head, fromUri), tail.split(".").slice(1), programs);
}

/** The member each of `names` is of the one before it, so `X.A.Y` is never another class's `Y`. */
export async function followPath(
  ctx: ResolutionContext, from: Entity | null, names: readonly string[], programs: ResolvedPrograms,
): Promise<Entity | null> {
  let entity = from;
  for (const name of names) {
    if (!entity) return null;
    entity = await memberOf(ctx, entity, name, programs);
  }
  return entity;
}

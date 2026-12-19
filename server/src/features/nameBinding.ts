/**
 * Binding a name the way Pike's compiler does, from any place in any file.
 *
 * The order, each step checked against Pike 8.0.1116: the scopes around the
 * place from the inside out (for a class or the file, its own names first,
 * then what it inherits, last inherit first, then its imports), names from
 * `#include`d headers, which are part of the file's text, constants added
 * with add_constant(), and modules on the module path.
 *
 * A name is bound where it is WRITTEN: `conf` declared as `Configuration conf`
 * in prototypes.pike has the Configuration prototypes.pike sees, whatever the
 * file doing `id->conf` calls by that name.
 */

import type { Declaration, Location, Reference, Scope, SymbolTable } from "./symbolTable";
import {
  findInheritableInclude, inheritedProgramScope, resolveUnresolvedReference, type ResolutionContext,
} from "./workspaceResolution";
import { resolveGlobalName } from "./globalNames";
import { synthesizeFileClassDecl } from "./inheritedClassTarget";
import { liveSymbolTable } from "./liveSymbolTable";
import { findInIncludes, PATH_KINDS } from "./includedName";
import { declarationsNamed, pathDeclarations, scopeDeclarationsNamed } from "./tableLookup";
import { resolveSubModule } from "./moduleResolverInternal";
import { uriToPath } from "../util/uri";

/** A position whose surrounding scopes decide what a name means. */
export interface Place { table: SymbolTable; uri: string; scopeId: number | null; at: Location }

export type Entity =
  /** A declaration, with the table of the file it is written in. */
  | { kind: "declaration"; table: SymbolTable; uri: string; decl: Declaration; returns?: string }
  /** What a whole file compiles to: an object for a module, else a program. */
  | { kind: "file"; uri: string; isObject: boolean };

export function fileEntity(uri: string): Entity {
  return { kind: "file", uri, isObject: !uri.endsWith(".pike") };
}

/** The place a declaration is written at: where the names in its type bind. */
export function placeOf(entity: Extract<Entity, { kind: "declaration" }>): Place {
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
    ?? await bindIncluded(ctx, place, name)
    ?? await bindImported(ctx, place, name)
    ?? await bindGlobal(ctx, place, name)
    ?? await bindModule(ctx, name, place.uri);
}

/** A name from the scopes around a place: each one's own, then what it inherits. */
export async function bindInScopes(ctx: ResolutionContext, place: Place, name: string): Promise<Entity | null> {
  const { table, uri } = place;
  let scopeId = place.scopeId;
  // Bounded: each step moves to the parent in a finite scope tree.
  for (let depth = 0; scopeId !== null && depth <= table.scopes.length; depth++) {
    const scope = table.scopeById.get(scopeId);
    if (!scope) return null;
    const own = ownDeclaration(table, scope, name, place.at);
    if (own) return await entityOf(ctx, uri, own);
    if (scope.kind === "class" || scope.kind === "file") {
      const inherited = await inheritedMember(ctx, table, uri, scope, name);
      if (inherited) return inherited;
    }
    scopeId = scope.parentId;
  }
  return null;
}

/** A name declared directly in a scope and, in a block, above the place. */
function ownDeclaration(table: SymbolTable, scope: Scope, name: string, at: Location): Declaration | null {
  const isProgram = scope.kind === "class" || scope.kind === "file";
  for (const decl of scopeDeclarationsNamed(table, scope, name)) {
    if (PATH_KINDS.has(decl.kind)) continue;
    if (isProgram || decl.kind === "parameter") return decl;
    const start = decl.range.start;
    if (start.line < at.line || (start.line === at.line && start.character <= at.character)) return decl;
  }
  return null;
}

/** A member `scope`'s program gets from what it inherits or imports. */
async function inheritedMember(
  ctx: ResolutionContext, table: SymbolTable, uri: string, scope: Scope, name: string,
): Promise<Entity | null> {
  const ref: Reference = {
    name, loc: scope.range.start, kind: "identifier", resolvesTo: null, confidence: "low",
  };
  const found = await resolveUnresolvedReference(ctx, ref, table, uri, new Map(), undefined, 1, scope);
  return found ? await entityOf(ctx, found.uri, found.decl) : null;
}

/** A declaration, in the table of the file that really holds it. */
export async function entityOf(ctx: ResolutionContext, uri: string, decl: Declaration): Promise<Entity | null> {
  const home = decl.sourceUri ?? uri;
  if (decl.scopeId === -1) return fileEntity(home);
  const table = await liveSymbolTable(ctx, home);
  if (!table) return null;
  const { start } = decl.nameRange;
  const written = declarationsNamed(table, decl.name).find(d =>
    d.sourceUri === undefined &&
    d.nameRange.start.line === start.line && d.nameRange.start.character === start.character);
  return written ? { kind: "declaration", table, uri: home, decl: written } : null;
}

async function bindIncluded(ctx: ResolutionContext, place: Place, name: string): Promise<Entity | null> {
  const found = await findInIncludes(ctx, place.table, place.uri, name);
  return found ? await entityOf(ctx, found.uri, found.decl) : null;
}

/** A module beside the ones an import names: `import Standards.PKCS;` gives RSA. */
export async function bindImported(ctx: ResolutionContext, place: Place, name: string): Promise<Entity | null> {
  // Last import first, as with inherits.
  for (const decl of [...pathDeclarations(place.table)].reverse()) {
    if (decl.kind !== "import" || decl.sourceUri !== undefined || decl.name.startsWith('"')) continue;
    const module = await ctx.resolver.resolveModule(decl.name, uriToPath(place.uri));
    const submodule = module && await resolveSubModule(module.uri, name);
    if (submodule) return fileEntity(submodule);
  }
  return null;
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

/** The member `name` of a class or file: its own, else an inherited one. */
export async function memberOf(ctx: ResolutionContext, entity: Entity, name: string): Promise<Entity | null> {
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
    const inherited = own ? null : await inheritedMember(ctx, table, uri, scope, name);
    if (inherited) return inherited;
  }
  // A directory module also has the files beside its module.pmod, and
  // `RXML.PXml` is PXml.pike although module.pmod has a protected PXml.
  const submodule = entity.kind === "file" ? await resolveSubModule(entity.uri, name) : null;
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
  const isRelative = path.startsWith(".");
  const [head, ...rest] = (isRelative ? path.slice(1) : path).split(".");
  let entity = isRelative
    ? await bindModule(ctx, `.${head}`, place.uri)
    : await bindName(ctx, place, head);
  for (const segment of rest) {
    if (!entity) return null;
    entity = await memberOf(ctx, entity, segment);
  }
  return entity;
}

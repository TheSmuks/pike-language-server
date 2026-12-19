/**
 * The definition of a name written in one file and declared in another.
 */

import type { Declaration, Reference, SymbolTable } from "./symbolTable";
import { getDefinitionAt, isWrittenInFile } from "./query";
import { receiverNamesNoMember } from "./receiverMembers";
import {
  resolveInheritedProgram, resolveUnresolvedReference, type ResolutionContext,
} from "./workspaceResolution";
import { synthesizeFileClassDecl } from "./inheritedClassTarget";
import { resolveGlobalName } from "./globalNames";
import { liveSymbolTable } from "./liveSymbolTable";
import { findInIncludes } from "./includedName";
import { bindImported, bindInScopes, bindPath, scopeAt, targetOf, type Place } from "./nameBinding";

/**
 * Resolve a cross-file definition.
 * Given a position in a file, attempt to find the definition across files.
 * Returns the target URI and declaration, or null.
 */
export async function resolveCrossFileDefinition(
  ctx: ResolutionContext,
  uri: string,
  line: number,
  character: number,
  maxRetries = 1,
): Promise<{
  uri: string; decl: Declaration;
} | null> {
  const snapshotGen = ctx.getGeneration();
  const table = await liveSymbolTable(ctx, uri);
  if (!table) return null;

  const inheritDecl = inheritOrImportAt(table, line, character);
  if (inheritDecl) {
    const result = await resolveInheritedProgram(ctx, table, inheritDecl, uri, new Map());
    // If the index was mutated while we yielded, the result may be stale.
    // Retry once — the mutation already updated the data.
    if (result && ctx.getGeneration() !== snapshotGen && maxRetries > 0) {
      return await retryOrKeep(ctx, uri, line, character, maxRetries, result);
    }
    return result;
  }

  const inherited = await inheritedBeforeOuter(ctx, table, uri, line, character);
  if (inherited) return inherited;

  const foreign = boundElsewhere(table, line, character);
  if (foreign) return foreign;

  // Check if a reference resolves to null (unresolved within file).
  // This might be a cross-file reference through inheritance or import.
  // Use range-based matching: the hover position may be anywhere within
  // the identifier (ref.loc is the start, name.length gives the extent).
  for (const ref of table.references) {
    if (ref.resolvesTo === null && ref.loc.line === line &&
        character >= ref.loc.character &&
        character < ref.loc.character + ref.name.length) {
      // `alias::` names an inherit of this file, never another file's symbol.
      if (ref.kind === "inherit_ref" || receiverNamesNoMember(ref, table)) return null;
      const result = await resolveReference(ctx, ref, table, uri);
      if (result && ctx.getGeneration() !== snapshotGen && maxRetries > 0) {
        return await retryOrKeep(ctx, uri, line, character, maxRetries, result);
      }
      return result;
    }
  }

  return null;
}

/**
 * The declaration this file's own table binds the position to, or null when
 * the name belongs to another file.
 */
export async function ownDefinitionAt(
  ctx: ResolutionContext, table: SymbolTable, uri: string, line: number, character: number,
): Promise<Declaration | null> {
  const decl = getDefinitionAt(table, line, character);
  if (!decl || await inheritedBeforeOuter(ctx, table, uri, line, character)) return null;
  return decl;
}

/**
 * What a class inherits hides the same name outside the class. The table is
 * built before the inherited file may be read, and binds the name outside; so
 * when a class with an inherit lies between a name and its declaration, ask
 * again.
 */
async function inheritedBeforeOuter(
  ctx: ResolutionContext, table: SymbolTable, uri: string, line: number, character: number,
): Promise<{ uri: string; decl: Declaration } | null> {
  const ref = table.references.find(r => r.resolvesTo !== null && r.loc.line === line &&
    character >= r.loc.character && character < r.loc.character + r.name.length);
  const decl = ref && ref.resolvesTo !== null ? table.declById.get(ref.resolvesTo) : undefined;
  if (!ref || !decl || !BARE_KINDS.has(ref.kind) || ref.lhsName !== undefined) return null;
  // A macro is replaced before any scope is looked at.
  if (decl.kind === "macro") return null;
  const place: Place = { table, uri, scopeId: scopeAt(table, ref.loc), at: ref.loc };
  if (!crossesInheritingClass(table, place.scopeId, decl.scopeId)) return null;
  const entity = await bindInScopes(ctx, place, ref.name);
  if (entity?.kind !== "declaration" || entity.uri === uri && entity.decl.id === decl.id) return null;
  return { uri: entity.uri, decl: entity.decl };
}

/**
 * Is there a class that inherits between a scope and the one a name was bound
 * in: one around it, or one that a class around it inherits?
 */
function crossesInheritingClass(table: SymbolTable, from: number | null, to: number): boolean {
  let crosses = false;
  let scope = from === null ? undefined : table.scopeById.get(from);
  // Bounded: each step moves to the parent in a finite scope tree.
  for (let depth = 0; scope && depth <= table.scopes.length; depth++) {
    if (scope.id === to || scope.inheritedScopes.includes(to)) return crosses;
    crosses ||= scope.kind === "class" && scope.declarations.some(id => table.declById.get(id)?.kind === "inherit");
    scope = scope.parentId === null ? undefined : table.scopeById.get(scope.parentId);
  }
  return crosses;
}

/**
 * The declaration of another file that indexing already bound this name to.
 * The caller may have read the table before that, and found the name unbound.
 */
function boundElsewhere(
  table: SymbolTable, line: number, character: number,
): { uri: string; decl: Declaration } | null {
  const ref = table.references.find(r => r.resolvesTo !== null && r.loc.line === line &&
    character >= r.loc.character && character < r.loc.character + r.name.length);
  const decl = ref && ref.resolvesTo !== null ? table.declById.get(ref.resolvesTo) : undefined;
  if (!decl || isWrittenInFile(table, decl) || decl.sourceUri === undefined) return null;
  return { uri: decl.sourceUri, decl };
}

/** The inherit or import written in this file whose name covers the position. */
function inheritOrImportAt(table: SymbolTable, line: number, character: number): Declaration | null {
  for (const decl of table.declarations) {
    // A clone merged from another file carries that file's coordinates, so it
    // cannot answer a position query about this one — and resolving its path
    // relative to this file would resolve it against the wrong base.
    if (!isWrittenInFile(table, decl)) continue;
    if (decl.kind !== "inherit" && decl.kind !== "import") continue;
    const nr = decl.nameRange;
    if (nr.start.line === line && nr.end.line === line &&
        character >= nr.start.character && character < nr.end.character) {
      return decl;
    }
  }
  return null;
}

/** Re-resolve after the index moved without trading a good answer for nothing. */
async function retryOrKeep(
  ctx: ResolutionContext,
  uri: string,
  line: number,
  character: number,
  maxRetries: number,
  fallback: { uri: string; decl: Declaration },
): Promise<{ uri: string; decl: Declaration }> {
  const retried = await resolveCrossFileDefinition(ctx, uri, line, character, maxRetries - 1);
  return retried ?? fallback;
}

/** Kinds written as a bare name, which Pike binds by its scopes. */
const BARE_KINDS: ReadonlySet<Reference["kind"]> = new Set(["identifier", "call", "type_ref"]);

/** What a reference nothing in its own file declares leads to. */
async function resolveReference(
  ctx: ResolutionContext, ref: Reference, table: SymbolTable, uri: string,
): Promise<{ uri: string; decl: Declaration } | null> {
  // `this` outside every class is the object compiled from the whole file.
  const isFileObject = ref.kind === "this_ref" &&
    (ref.scopeQualifier === undefined || ref.scopeQualifier === "global");
  if (isFileObject) return synthesizeFileClassDecl(ref.name, uri);
  // A member in a macro's body: only the text before it says whose.
  const isBare = BARE_KINDS.has(ref.kind) && ref.lhsName === undefined;
  const place: Place = { table, uri, scopeId: scopeAt(table, ref.loc), at: ref.loc };
  if (ref.inMacro && ref.lhsName) {
    const member = await bindPath(ctx, place, `${ref.lhsName}.${ref.name}`);
    return member ? targetOf(member, ref.name) : null;
  }
  if (isBare) {
    const included = await findInIncludes(ctx, table, uri, ref.name);
    if (included) return included;
  }
  const inherited = await resolveUnresolvedReference(ctx, ref, table, uri, new Map());
  const isGlobal = isBare || (ref.kind === "scope_access" && ref.scopeQualifier === "predef");
  if (inherited || !isGlobal) return inherited;
  const imported = isBare ? await bindImported(ctx, place, ref.name) : null;
  if (imported) return targetOf(imported, ref.name);
  return await resolveGlobalName(ctx, table, uri, ref.name);
}

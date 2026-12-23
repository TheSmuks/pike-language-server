/**
 * The definition of a name written in one file and declared in another.
 */

import type { Declaration, Reference, SymbolTable } from "./symbolTable";
import { getDefinitionAt, isWrittenInFile } from "./query";
import { receiverNamesNoMember } from "./receiverMembers";
import {
  resolveInheritedProgram, resolveUnresolvedReference, type ResolutionContext, type ResolvedPrograms,
} from "./workspaceResolution";
import { synthesizeFileClassDecl } from "./inheritedClassTarget";
import { resolveGlobalName } from "./globalNames";
import { indexedSymbolTable } from "./liveSymbolTable";
import { declarationsOnLine, referencesAt } from "./tableLookup";
import { pathsReachableBy, programPathOf, programPaths } from "./programPaths";
import { findInIncludes } from "./includedName";
import { bindInScopes, bindPath, scopeAt, targetOf, type Place } from "./nameBinding";

/** The definition of the name at a position, in a file an editor can open, or null. */
export async function resolveCrossFileDefinition(
  ctx: ResolutionContext, uri: string, line: number, character: number,
): Promise<{ uri: string; decl: Declaration } | null> {
  const target = await crossFileTarget(ctx, uri, line, character);
  return target?.uri.endsWith("/") ? null : target;
}

/**
 * The same, except that a directory module without a module.pmod is a target
 * too: its URI ends in "/".
 */
export async function crossFileTarget(
  ctx: ResolutionContext,
  uri: string,
  line: number,
  character: number,
  maxRetries = 1,
): Promise<{
  uri: string; decl: Declaration;
} | null> {
  const snapshotGen = ctx.getGeneration();
  const table = await indexedSymbolTable(ctx, uri);
  if (!table) return null;

  const inheritDecl = inheritOrImportAt(table, line, character);
  if (inheritDecl) {
    const programs: ResolvedPrograms = new Map();
    const path = await programPathOf(ctx, { table, uri }, inheritDecl, programs);
    const decl = pathUpTo(inheritDecl, character);
    const result = await resolveInheritedProgram(ctx, { table, uri }, { ...path, decl }, programs);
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
  for (const ref of referencesAt(table, line, character)) {
    if (ref.resolvesTo === null) {
      if (ref.kind === "inherit_ref") return await qualifiedProgram(ctx, ref, table, uri);
      if (receiverNamesNoMember(ref, table)) return null;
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
  // The table binds an inherit's name to a class it has already read; Pike's
  // order also counts what it has not.
  if (inheritOrImportAt(table, line, character)) return null;
  const decl = getDefinitionAt(table, line, character);
  if (!decl || await inheritedBeforeOuter(ctx, table, uri, line, character)) return null;
  return decl;
}

/**
 * What a class inherits hides the same name outside the class. The table is
 * built before the inherited file may be read, and binds the name outside; so
 * when a class with an inherit lies between a name and its declaration, ask
 * again. Ask too when the table took the name from a class it inherits: it
 * knows only the files read by then, and may have picked another one's class.
 */
async function inheritedBeforeOuter(
  ctx: ResolutionContext, table: SymbolTable, uri: string, line: number, character: number,
): Promise<{ uri: string; decl: Declaration } | null> {
  const ref = referencesAt(table, line, character).find(r => r.resolvesTo !== null);
  const decl = ref && ref.resolvesTo !== null ? table.declById.get(ref.resolvesTo) : undefined;
  if (!ref || !decl || ref.lhsName !== undefined) return null;
  // A macro is replaced before any scope is looked at.
  if (decl.kind === "macro") return null;
  const isFromInherit = table.scopeById.get(decl.scopeId)?.sourceUri !== undefined;
  const place: Place = { table, uri, scopeId: scopeAt(table, ref.loc), at: ref.loc };
  let target: { uri: string; decl: Declaration } | null = null;
  if (BARE_KINDS.has(ref.kind)) {
    if (!isFromInherit && !crossesInheritingClass(table, place.scopeId, decl.scopeId)) return null;
    const entity = await bindInScopes(ctx, place, ref.name);
    target = entity && targetOf(entity, ref.name);
  } else if (isFromInherit && ref.kind === "scope_access") {
    target = await resolveUnresolvedReference(ctx, ref, table, uri, new Map());
  }
  if (!target || isSamePlace(target, { uri: decl.sourceUri ?? uri, decl })) return null;
  return target;
}

type Located = { uri: string; decl: Declaration };

function isSamePlace(a: Located, b: Located): boolean {
  const from = a.decl.nameRange.start;
  const to = b.decl.nameRange.start;
  return a.uri === b.uri && from.line === to.line && from.character === to.character;
}

/**
 * The path up to the name under the cursor: `Path` of `inherit Path.Klass;`
 * is the module, not the class.
 */
function pathUpTo(decl: Declaration, character: number): Declaration {
  const { start, end } = decl.nameRange;
  // Written with spaces or as a string, the text has no such positions.
  const isPlain = /^[\w.]+$/.test(decl.name) && end.character - start.character === decl.name.length;
  const dot = isPlain ? decl.name.indexOf(".", Math.max(character - start.character, 1)) : -1;
  return dot < 0 ? decl : { ...decl, kind: "import", name: decl.name.slice(0, dot) };
}

/**
 * What `Klass::` names after `inherit Path.Klass;`. A renamed inherit is
 * declared where its alias is written, which is found from the text.
 */
async function qualifiedProgram(
  ctx: ResolutionContext, ref: Reference, table: SymbolTable, uri: string,
): Promise<Located | null> {
  const programs: ResolvedPrograms = new Map();
  const file = { table, uri };
  const access: Reference = { ...ref, kind: "scope_access", scopeQualifier: ref.name };
  const paths = pathsReachableBy(access, table, scopeAt(table, ref.loc), await programPaths(ctx, file, programs));
  const [path] = paths;
  if (!path || path.decl.alias !== undefined) return null;
  return await resolveInheritedProgram(ctx, file, path, programs);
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
  const ref = referencesAt(table, line, character).find(r => r.resolvesTo !== null);
  const decl = ref && ref.resolvesTo !== null ? table.declById.get(ref.resolvesTo) : undefined;
  if (!decl || isWrittenInFile(table, decl) || decl.sourceUri === undefined) return null;
  return { uri: decl.sourceUri, decl };
}

/** The inherit or import written in this file whose name covers the position. */
function inheritOrImportAt(table: SymbolTable, line: number, character: number): Declaration | null {
  // A clone merged from another file is not among these: it carries that file's
  // coordinates, and its path is relative to that file.
  for (const decl of declarationsOnLine(table, line)) {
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
  const retried = await crossFileTarget(ctx, uri, line, character, maxRetries - 1);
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
  return await resolveGlobalName(ctx, table, uri, ref.name);
}

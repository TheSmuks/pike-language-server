/**
 * The definition of a name written in one file and declared in another.
 */

import type { TextDocument } from "vscode-languageserver-textdocument";
import type { Declaration, Location, Reference, SymbolTable } from "./symbolTable";
import { isAccess, getDefinitionAt, isWrittenInFile } from "./query";
import {
  qualifiedPath, resolveInheritedProgram, resolveUnresolvedReference, type ResolutionContext, type ResolvedPrograms,
} from "./workspaceResolution";
import { synthesizeFileClassDecl } from "./inheritedClassTarget";
import { resolveGlobalName } from "./globalNames";
import { indexedSymbolTable } from "./liveSymbolTable";
import { declarationsOnLine, referencesAt } from "./tableLookup";
import { isProgram, programPathOf, scopeChain } from "./programPaths";
import { findInIncludes } from "./includedName";
import { bindInScopes, bindPath, placeOfReference, scopeAt, targetOf } from "./nameBinding";

/** A declaration, and the file its coordinates are in. */
export type Located = { uri: string; decl: Declaration };

/** The definition of the name at a position, in a file an editor can open, or null. */
export async function resolveCrossFileDefinition(
  ctx: ResolutionContext, uri: string, line: number, character: number,
): Promise<{ uri: string; decl: Declaration } | null> {
  const target = await crossFileTarget(ctx, uri, line, character);
  return target?.uri.endsWith("/") ? null : target;
}

/** The text of an open document, or a part of it. */
type SourceText = Pick<TextDocument, "getText">;

/**
 * The same, except that a directory module without a module.pmod is a target
 * too: its URI ends in "/". `source` tells the names of a path apart when it is
 * written with spaces or over several lines.
 */
export async function crossFileTarget(
  ctx: ResolutionContext, uri: string, line: number, character: number, source?: SourceText, maxRetries = 1,
): Promise<{ uri: string; decl: Declaration } | null> {
  const snapshotGen = ctx.getGeneration();
  const table = await indexedSymbolTable(ctx, uri);
  if (!table) return null;
  const result = await targetInTable(ctx, table, uri, line, character, source);
  // If the index was mutated while we yielded, the result may be stale. Retry
  // once, without trading a good answer for nothing.
  if (result && ctx.getGeneration() !== snapshotGen && maxRetries > 0) {
    return await crossFileTarget(ctx, uri, line, character, source, maxRetries - 1) ?? result;
  }
  return result;
}

/**
 * The same for a table the caller already holds. A sweep over many files needs
 * this: resolving a name can empty their entries in the index.
 */
export async function targetInTable(
  ctx: ResolutionContext, table: SymbolTable, uri: string, line: number, character: number, source?: SourceText,
): Promise<Located | null> {
  const inheritDecl = inheritOrImportAt(table, line, character);
  if (inheritDecl) {
    const programs: ResolvedPrograms = new Map();
    const path = await programPathOf(ctx, { table, uri }, inheritDecl);
    const decl = pathUpTo(inheritDecl, { line, character }, source);
    return await resolveInheritedProgram(ctx, { table, uri }, { ...path, decl }, programs);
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
      // `x->name` is looked up in what `x` is (accessTarget.ts). A `name` that
      // this file inherits says nothing about a receiver nobody knows.
      if (isAccess(ref)) return null;
      return await resolveReference(ctx, ref, table, uri);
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
  if (decl && isMemberOfHidden(table, uri, decl, { line, character })) return null;
  if (!decl || await inheritedBeforeOuter(ctx, table, uri, line, character)) return null;
  return decl;
}

/**
 * The table binds the `n` of `row->n` to the class that the type of `row`
 * spells outside. A class around the place that inherits can have another
 * `Row`: then only the type of `row`, bound where it is written, says whose
 * member it is.
 */
function isMemberOfHidden(table: SymbolTable, uri: string, decl: Declaration, at: Location): boolean {
  const ref = referencesAt(table, at.line, at.character).find(r => r.resolvesTo === decl.id && isAccess(r));
  const outside = table.scopeById.get(decl.scopeId)?.parentId;
  return ref !== undefined && typeof outside === "number"
    && crossesPath(table, placeOfReference(table, uri, ref).scopeId, outside);
}

/**
 * What a class inherits or imports hides the same name outside the class. The table is
 * built before the inherited file may be read, and binds the name outside; so
 * when a class with an inherit or import lies between a name and its declaration, ask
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
  const place = placeOfReference(table, uri, ref);
  let target: { uri: string; decl: Declaration } | null = null;
  if (BARE_KINDS.has(ref.kind)) {
    if (!isFromInherit && !crossesPath(table, place.scopeId, decl.scopeId)) return null;
    const entity = await bindInScopes(ctx, place, ref.name);
    target = entity && targetOf(entity, ref.name);
  } else if (isFromInherit && ref.kind === "scope_access") {
    target = await resolveUnresolvedReference(ctx, ref, table, uri, new Map());
  }
  if (!target || isSamePlace(target, { uri: decl.sourceUri ?? uri, decl })) return null;
  return target;
}

function isSamePlace(a: Located, b: Located): boolean {
  const from = a.decl.nameRange.start;
  const to = b.decl.nameRange.start;
  return a.uri === b.uri && from.line === to.line && from.character === to.character;
}

/**
 * The path up to the name under the cursor: `Path` of `inherit Path.Klass;`
 * is the module, not the class.
 */
function pathUpTo(decl: Declaration, at: Location, source: SourceText | undefined): Declaration {
  const { start, end } = decl.nameRange;
  if (!/^[\w.]+$/.test(decl.name)) return decl;
  // Written with spaces or line breaks, only the text tells where a name is.
  const isPlain = start.line === end.line && end.character - start.character === decl.name.length;
  if (!isPlain && !source) return decl;
  const before = isPlain
    ? decl.name.slice(0, at.character - start.character) : source!.getText({ start, end: at }).replace(/\s+/g, "");
  const dot = decl.name.indexOf(".", Math.max(before.length, 1));
  return dot < 0 ? decl : { ...decl, kind: "import", name: decl.name.slice(0, dot) };
}

/**
 * What `Klass::` names after `inherit Path.Klass;`: the class, or for a renamed
 * inherit the alias, which is the only name `alias::` spells.
 */
export async function qualifiedProgram(
  ctx: ResolutionContext, ref: Reference, table: SymbolTable, uri: string,
): Promise<Located | null> {
  const programs: ResolvedPrograms = new Map();
  const file = { table, uri };
  const named = await qualifiedPath(ctx, file, scopeAt(table, ref.loc), ref.name, programs);
  if (!named) return null;
  const { path } = named;
  return aliasDeclaration(path.uri, path.decl) ?? await resolveInheritedProgram(ctx, named.file, path, programs);
}

/** The name a renamed inherit declares: `doc` of `inherit Doc : doc;`. */
export function aliasDeclaration(uri: string, decl: Declaration): Located | null {
  if (decl.alias === undefined || decl.aliasRange === undefined) return null;
  return { uri: decl.sourceUri ?? uri, decl: { ...decl, name: decl.alias, nameRange: decl.aliasRange } };
}

/**
 * Is there a class that inherits or imports between a scope and the one a name
 * was bound in: one around it, or one that a class around it inherits?
 */
function crossesPath(table: SymbolTable, from: number | null, to: number): boolean {
  let crosses = false;
  // A block's import counts after what the program around the block declares.
  let hasPath = false;
  let scope = from === null ? undefined : table.scopeById.get(from);
  // Bounded: each step moves to the parent in a finite scope tree.
  for (let depth = 0; scope && depth <= table.scopes.length; depth++) {
    if (scope.id === to || scope.inheritedScopes.includes(to)) return crosses;
    hasPath ||= scope.declarations.some(id => ["inherit", "import"].includes(table.declById.get(id)?.kind ?? ""));
    if (isProgram(scope)) crosses = hasPath;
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
    const { start, end } = decl.nameRange;
    const isAfterStart = line > start.line || (line === start.line && character >= start.character);
    const isBeforeEnd = line < end.line || (line === end.line && character < end.character);
    if (isAfterStart && isBeforeEnd) return decl;
  }
  return null;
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
  const place = placeOfReference(table, uri, ref);
  if (ref.inMacro && ref.lhsName) {
    const member = await bindPath(ctx, place, `${ref.lhsName}.${ref.name}`);
    return member ? targetOf(member, ref.name) : null;
  }
  if (isBare) {
    const included = await findInIncludes(ctx, table, uri, ref.name, scopeChain(table, place.scopeId));
    if (included) return included;
  }
  const inherited = await resolveUnresolvedReference(ctx, ref, table, uri, new Map());
  const isGlobal = isBare || (ref.kind === "scope_access" && ref.scopeQualifier === "predef");
  if (inherited || !isGlobal) return inherited;
  return await resolveGlobalName(ctx, table, uri, ref.name);
}

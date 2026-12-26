/**
 * Why the new name of a rename does not fit the program, or null (#301).
 *
 * `int add(int n) { return n + count; }` with `n` renamed to `count` compiles
 * and adds the wrong numbers. So the new name is looked up wherever the old
 * one is used, and the old one wherever the new one is: neither may reach a
 * declaration it did not reach before. A name that is only hidden, such as a
 * global `count` that the renamed function does not use, is no obstacle.
 */

import type { CancellationToken } from "vscode-jsonrpc";
import type { Declaration, Location, Reference, Scope } from "./symbolTable";
import { resolveInheritedProgram, type ResolutionContext, type ResolvedPrograms } from "./workspaceResolution";
import type { WorkspaceIndex } from "./workspaceIndex";
import { accessedMembers } from "./accessTarget";
import { readDocument } from "./accessResolver";
import type { Located } from "./crossFileDefinition";
import { ExpressionTyper } from "./expressionType";
import { includedHeaders, PATH_KINDS } from "./includedName";
import {
  bindInScopes, entityOf, memberOf, placeOf, placeOfReference, programAround, targetOf, type Entity, type Place,
} from "./nameBinding";
import { charsetRefusal } from "./nameInCharset";
import { hasProgram } from "./nameInStrings";
import { lookupPlaces, parameterAround } from "./nameReach";
import { isCalledByPike } from "./namesPikeCalls";
import { foundByName } from "./foundByName";
import { accessAt, spelled, type Occurrences } from "./occurrences";
import { INDEXERS, PassedNames } from "./passedNames";
import { includedNamed, keyOf } from "./overrideFamily";
import { countsAt, isProgram, pathsInScope, programPaths, scopeChain, type SourceFile } from "./programPaths";
import { isAccess, isWrittenInFile } from "./query";
import { placeOfUse } from "./renameRefusal";
import { holds } from "./scope-helpers";
import { inheritMatchesQualifier } from "./scopeQualifier";
import { selfLookup } from "./selfLookup";
import { declarationsNamed, pathDeclarations, scopeDeclarationsNamed, writtenPaths } from "./tableLookup";
import { RequestTurn } from "../util/requestTurn";

interface Check {
  index: WorkspaceIndex;
  ctx: ResolutionContext;
  typer: ExpressionTyper;
  found: Occurrences;
  newName: string;
  /** The declarations that get the new name, by `keyOf` each. */
  family: ReadonlySet<string>;
  /** What each inherit and import leads to, once per query. */
  programs: ResolvedPrograms;
  turn: RequestTurn;
}

const CHOOSE = "Choose another name.";

export async function newNameRefusal(
  index: WorkspaceIndex, found: Occurrences, newName: string, token?: CancellationToken,
): Promise<string | null> {
  const ctx = index.resolutionCtx();
  const typer = new ExpressionTyper(ctx, uri => readDocument(index, uri));
  const family = new Set(found.declarations.map(keyOf));
  const check: Check = { index, ctx, typer, found, newName, family, programs: new Map(), turn: new RequestTurn(token) };
  try {
    return await charsetRefusal(index, found, newName) ?? calledByPike(check) ?? await macroNamed(check) ?? await replacedByMacro(check) ??
      await declaredBeside(check) ?? await otherwiseBound(check) ?? await usedAlready(check) ?? await foundAsNew(check) ?? await passedAsName(check);
  } finally {
    typer.dispose();
  }
}

function calledByPike({ found, newName }: Check): string | null {
  const declarations = found.declarations.map(({ uri, decl }) => ({ uri, decl: { ...decl, name: newName } }));
  const isCalled = isCalledByPike(found.files, { declarations, ancestors: found.ancestors });
  return isCalled ? `Pike itself calls "${newName}" by this name. ${CHOOSE}` : null;
}

const editedUris = ({ declarations, uses }: Occurrences): Set<string> => new Set([...declarations, ...uses].map(({ uri }) => uri));

/** The preprocessor replaces a macro's name wherever it stands, also in a header by what the including file defines. */
async function macroNamed({ index, ctx, found, newName }: Check): Promise<string | null> {
  const edited = editedUris(found);
  for (const { table, uri } of found.files) {
    const texts = [{ table, uri }, ...await includedHeaders(ctx, table, uri)];
    if (!texts.some(text => edited.has(text.uri))) continue;
    for (const text of texts) {
      const macro = declarationsNamed(text.table, newName).find(({ kind }) => kind === "macro");
      if (macro) return `"${newName}" is a macro, defined at ${placeOfUse(index, macro.sourceUri ?? text.uri, macro.nameRange.start)}. ${CHOOSE}`;
    }
  }
  return null;
}

/**
 * The preprocessor puts a macro in place of every such name, whatever that
 * means there, and an argument in place of every one in the macro's text.
 */
async function replacedByMacro(check: Check): Promise<string | null> {
  const { found: { declarations, files }, newName } = check;
  for (const { uri, decl } of declarations) {
    if (decl.kind !== "macro" && decl.kind !== "macro_parameter") continue;
    for (const file of decl.kind === "macro" ? await filesAround(check, uri) : files.filter(each => each.uri === uri)) {
      const text = decl.kind === "macro" ? undefined : file.table.scopeById.get(decl.scopeId)?.range;
      const places = [
        ...(await spelled(check, file, newName)).map(({ loc }) => loc),
        ...declarationsNamed(file.table, newName).filter(other => isWrittenInFile(file.table, other)).map(({ nameRange }) => nameRange.start),
      ];
      const at = places.find(place => text === undefined || holds(text, place));
      if (at) return usedAt(check, file.uri, at);
    }
  }
  return null;
}

/** The files whose text the preprocessor joins with that of a file: `#include` is textual, in both directions. */
async function filesAround({ ctx, found: { files } }: Check, home: string): Promise<SourceFile[]> {
  const around = new Set([home]);
  for (const { table, uri } of files) {
    const texts = [uri, ...(await includedHeaders(ctx, table, uri)).map(header => header.uri)];
    if (texts.includes(home)) texts.forEach(text => around.add(text));
  }
  return files.filter(({ uri }) => around.has(uri));
}

const usedAt = ({ index, found, newName }: Check, uri: string, at: Location): string =>
  `"${newName}" is already used at ${placeOfUse(index, uri, at)}, and would come to mean this "${found.name}" there. ${CHOOSE}`;

const declaredAt = ({ index, newName }: Check, uri: string, { nameRange }: Declaration): string =>
  `"${newName}" is already declared at ${placeOfUse(index, uri, nameRange.start)}. ${CHOOSE}`;

/** Would a class that finds its members by name find this one now, or no longer? */
async function foundAsNew(check: Check): Promise<string | null> {
  const { found, newName } = check;
  // What lists every member finds it by the old name too: a file, since any other rename is refused for that.
  if (found.lookup) return null;
  const lookup = await selfLookup(check, found.files, newName, found) ?? (found.isOwnText ? null : await foundByName(check, found.files, newName, found));
  return lookup && looksUpAt(check, lookup.uri, lookup.loc);
}

const looksUpAt = ({ index, newName }: Check, uri: string, at: Location): string =>
  `${placeOfUse(index, uri, at)} looks members up by name, and would find this one as "${newName}". ${CHOOSE}`;

/** Does a string that is the new name go to a function that looks up a member by it, and would find this one? */
async function passedAsName(check: Check): Promise<string | null> {
  const { ctx, typer, turn, newName, found: { files, name, declarations, isOwnText }, family } = check;
  if (isOwnText) return null;
  const passed = new PassedNames({ ctx, typer, turn, files, canReach: async ({ table, uri }, at) => {
    const members = await accessedMembers(ctx, typer, table, uri, accessAt(name, at));
    return members.found.some(entity => family.has(keyOfEntity(entity, name))) || (!members.isComplete && members.found.length === 0);
  } });
  for (const file of files) {
    if (!(await typer.sources.readText(file.uri))?.includes(`"${newName}"`)) continue;
    const source = await typer.sources.sourceOf(file.uri);
    for (const { at, isWhole, isIndex } of source?.stringsWith(newName) ?? []) {
      await turn.next();
      const call = isWhole && !isIndex ? source!.argumentAt(at, newName.length) : null;
      if (!call) continue;
      if (INDEXERS.has(call.name) ? await hasProgram({ ctx, declarations }, file) : await passed.areLookedUpBy(file, call)) return looksUpAt(check, file.uri, at);
    }
  }
  return null;
}

/** Another declaration in the same block or program, in what that inherits, or in what inherits it. */
async function declaredBeside(check: Check): Promise<string | null> {
  const { ctx, found, newName } = check;
  for (const { uri, decl } of found.declarations) {
    const table = found.files.find(file => file.uri === uri)?.table;
    const scope = table?.scopeById.get(decl.scopeId);
    if (!table || !scope) continue;
    if (decl.kind === "inherit") {
      const other = otherLabel(check);
      if (other) return declaredAt(check, other.uri, other.decl);
      continue;
    }
    if (!isProgram(scope)) continue;
    const place = placeOf({ kind: "declaration", table, uri, decl });
    for (const program of [programAround(place), ...await programsIncluding(check, { uri, decl })]) {
      const member = program && await memberOf(ctx, program, newName);
      const target = member && targetOf(member, newName);
      if (target) return declaredAt(check, target.uri, target.decl);
    }
  }
  for (const { table, uri } of found.files) {
    for (const decl of declarationsNamed(table, newName)) {
      if (!isWrittenInFile(table, decl) || PATH_KINDS.has(decl.kind) || decl.kind === "macro") continue;
      const place = placeOf({ kind: "declaration", table, uri, decl });
      if (isProgram(table.scopeById.get(decl.scopeId)) ? await hasOurs(check, programAround(place)) : isLocalTwin(check, uri, decl)) {
        return declaredAt(check, uri, decl);
      }
    }
    for (const { scopeId, located: { uri: header, decl } } of await includedNamed(ctx, { table, uri }, newName)) {
      const isMember = decl.kind !== "macro" && isProgram(table.scopeById.get(scopeId));
      if (isMember && await hasOurs(check, programAround({ table, uri, scopeId, at: decl.nameRange.start }))) return declaredAt(check, header, decl);
    }
  }
  return null;
}

/**
 * A class or another inherit that `newName::` could mean. Labels are names of
 * their own: `inherit A : main;` leaves the function `main` alone. Pike looks
 * for them in what a program inherits and in the classes around the place, so
 * one in any of the files counts.
 */
function otherLabel({ found, newName }: Check): Located | null {
  for (const { table, uri } of found.files) {
    const decl = [...writtenPaths(table).filter(path => inheritMatchesQualifier(path, newName)),
      ...declarationsNamed(table, newName).filter(({ kind }) => kind === "class")].find(each => isWrittenInFile(table, each));
    if (decl) return { uri, decl };
  }
  return null;
}

/** The programs that have a declaration because they include its header. */
async function programsIncluding({ ctx, found }: Check, { uri: header, decl }: Located): Promise<Array<Entity | null>> {
  const programs: Array<Entity | null> = [];
  for (const { table, uri } of found.files) {
    for (const { scopeId, located } of await includedNamed(ctx, { table, uri }, decl.name)) {
      if (located.uri !== header || keyOf(located) !== keyOf({ uri: header, decl })) continue;
      programs.push(programAround({ table, uri, scopeId, at: decl.nameRange.start }));
    }
  }
  return programs;
}

/** Pike: "Duplicate local variable a", also for a parameter and a variable of the body. */
function isLocalTwin({ found }: Check, uri: string, { scopeId }: Declaration): boolean {
  return found.declarations.some(located => located.uri === uri && located.decl.scopeId === scopeId);
}

/** Does the program have the renamed member? */
async function hasOurs({ ctx, found, family }: Check, program: Entity | null): Promise<boolean> {
  const member = program && await memberOf(ctx, program, found.name);
  return member !== null && family.has(keyOfEntity(member, found.name));
}

function keyOfEntity(entity: Entity, name: string): string {
  const target = targetOf(entity, name);
  return target ? keyOf(target) : "";
}

/** A place of the old name at which the new one would find something nearer. */
async function otherwiseBound(check: Check): Promise<string | null> {
  const { index, ctx, found, newName, family, turn } = check;
  const files = new Map(found.files.map(file => [file.uri, file]));
  for (const { uri, ref } of found.uses) {
    const file = files.get(uri);
    if (!file) continue;
    const parameter = ref.inMacro ? parameterAround(file, ref, newName) : undefined;
    if (parameter) return declaredAt(check, uri, parameter);
    if (!isBare(ref)) continue;
    for await (const place of lookupPlaces(ctx, found.files, file, ref)) {
      await turn.next();
      const taken = await boundAt(ctx, place, newName);
      const ours = taken && await boundAt(ctx, place, found.name);
      if (taken && ours && family.has(ours.key) && taken.level <= ours.level) {
        return `"${newName}" means something else at ${placeOfUse(index, place.uri, place.at)}, where this "${found.name}" is used. ${CHOOSE}`;
      }
    }
  }
  return null;
}

/** A place that has the new name already and would come to mean what is renamed, or could. */
async function usedAlready(check: Check): Promise<string | null> {
  const { found, newName, typer, turn } = check;
  for (const file of found.files) {
    const strings = await typer.stringIndexes(file.uri, newName);
    for (const ref of [...await spelled(check, file, newName), ...strings]) {
      await turn.next();
      const refusal = isAccess(ref) ? await reachesMember(check, file, ref) : await comesToMeanOurs(check, file, ref);
      if (refusal) return refusal === "unknown" ? unknownAt(check, file.uri, ref.loc) : usedAt(check, file.uri, ref.loc);
    }
  }
  return null;
}

const unknownAt = ({ index, found, newName }: Check, uri: string, at: Location): string =>
  `"${newName}" is already used at ${placeOfUse(index, uri, at)}, and could come to mean this "${found.name}" there: ` +
  `the type of what it is a member of is not known. ${CHOOSE}`;

/**
 * Would `x->name` reach the renamed member? Where nothing says what `x` is, it
 * could in a file that has the program: with `mixed x = A();` it gave 0 before.
 */
async function reachesMember(check: Check, { table, uri }: SourceFile, ref: Reference): Promise<boolean | "unknown"> {
  const { ctx, typer, found: { name, declarations, files }, family } = check;
  const members = await accessedMembers(ctx, typer, table, uri, { ...ref, name });
  if (members.found.some(entity => family.has(keyOfEntity(entity, name)))) return true;
  if (members.isComplete || members.found.length > 0) return false;
  const isMember = declarations.some(located =>
    isProgram(files.find(file => file.uri === located.uri)?.table.scopeById.get(located.decl.scopeId)));
  return isMember && await hasProgram({ ctx, declarations }, { table, uri }) ? "unknown" : false;
}

async function comesToMeanOurs(check: Check, file: SourceFile, ref: Reference): Promise<boolean> {
  const { ctx, found, newName } = check;
  const { table, uri } = file;
  if (ref.kind === "scope_access") return await hasOurs(check, programAround(placeOfReference(table, uri, ref)));
  if (!isBare(ref)) return false;
  for await (const place of lookupPlaces(ctx, found.files, file, ref)) {
    const taken = await boundAt(ctx, place, newName);
    const level = await levelOfOurs(check, place);
    if (level === null ? !taken && await isInHeaderOfOurs(check, file) : !taken || level <= taken.level) return true;
  }
  return false;
}

/**
 * How many scopes out from a place the renamed declaration is, or null. It
 * counts too where another of its old name hides it: the new name is not hidden.
 */
async function levelOfOurs(check: Check, place: Place): Promise<number | null> {
  const { ctx, found, family } = check;
  for (const [level, { id }] of scopeChain(place.table, place.scopeId).entries()) {
    const bound = await boundAt(ctx, { ...place, scopeId: id }, found.name);
    if (!bound) return null;
    if (family.has(bound.key)) return level + bound.level;
    if (await isFromPath(check, { ...place, scopeId: id })) return levelOfPath(scopeChain(place.table, place.scopeId), level);
  }
  return null;
}

/** Does an inherit or import of the scope itself bring in the renamed declaration? */
async function isFromPath(check: Check, { table, uri, scopeId, at }: Place): Promise<boolean> {
  const { ctx, programs } = check;
  for (const path of pathsInScope(await programPaths(ctx, { table, uri }), scopeId ?? -1)) {
    const target = countsAt(path, at) ? await resolveInheritedProgram(ctx, { table, uri }, path, programs) : null;
    if (target && await hasOurs(check, await entityOf(ctx, target.uri, target.decl))) return true;
  }
  return false;
}

/** A header can use what the file that includes it declares around the `#include`. */
async function isInHeaderOfOurs({ ctx, found }: Check, { uri }: SourceFile): Promise<boolean> {
  for (const { table, uri: home } of found.files) {
    const around = new Set(pathDeclarations(table).filter(({ kind }) => kind === "include")
      .flatMap(({ scopeId }) => scopeChain(table, scopeId).map(({ id }) => id)));
    if (!found.declarations.some(({ uri, decl }) => uri === home && around.has(decl.scopeId))) continue;
    if ((await includedHeaders(ctx, table, home)).some(header => header.uri === uri)) return true;
  }
  return false;
}

const BARE_KINDS: ReadonlySet<Reference["kind"]> = new Set(["identifier", "call", "type_ref", "inherit_ref"]);
const isBare = (ref: Reference): boolean => BARE_KINDS.has(ref.kind) && !isAccess(ref);

/** What a bare name means at a place, and how many scopes out that is. Null for a module, a builtin and what is unknown. */
async function boundAt(ctx: ResolutionContext, place: Place, name: string): Promise<{ key: string; level: number } | null> {
  const entity = await bindInScopes(ctx, place, name);
  if (!entity) return null;
  const key = keyOfEntity(entity, name);
  const chain = scopeChain(place.table, place.scopeId);
  let level = 0;
  for (const { id } of chain.slice(1)) {
    const next = await bindInScopes(ctx, { ...place, scopeId: id }, name);
    if (!next || keyOfEntity(next, name) !== key) break;
    level++;
  }
  const isOwn = scopeDeclarationsNamed(place.table, chain[level], name).length > 0;
  return { key, level: isOwn ? level : levelOfPath(chain, level) };
}

/** An import in a block ranks with the program around it: what that declares comes first. */
function levelOfPath(chain: readonly Scope[], level: number): number {
  const isInBlock = !isProgram(chain[level]);
  return isInBlock ? chain.findIndex((scope, outer) => outer > level && isProgram(scope)) : level;
}

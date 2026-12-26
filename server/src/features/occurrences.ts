/**
 * Every place that names what is under the cursor: one answer for Find
 * References, rename, code lens and call hierarchy.
 *
 * The candidates are all the names spelled alike in the indexed files. Each is
 * resolved the way Go to Definition resolves it, and counts when it lands on
 * the target or on a member that overrides it or that it overrides. When
 * nothing says what an access reaches (`mixed x; x->name`), the place is kept
 * apart: references may list it, rename must not guess.
 */

import type { CancellationToken } from "vscode-jsonrpc";
import { TextDocument } from "vscode-languageserver-textdocument";
import type { Declaration, Location, Reference, SymbolTable } from "./symbolTable";
import type { WorkspaceIndex } from "./workspaceIndex";
import { resolveInheritedProgram, type ResolutionContext, type ResolvedPrograms } from "./workspaceResolution";
import { accessedMembers } from "./accessTarget";
import {
  aliasDeclaration, ownDefinitionAt, qualifiedProgram, targetInTable, type Located,
} from "./crossFileDefinition";
import { includedHeaders } from "./includedName";
import { leadsNowhere } from "./macroIncludes";
import { ExpressionTyper } from "./expressionType";
import { registeredGlobal } from "./globalNames";
import { isLibraryFile } from "./libraryFiles";
import { namesOf } from "./identifierText";
import { namesInStrings } from "./nameInStrings";
import { definitionText, takesName } from "./macroArguments";
import { indexedSymbolTable } from "./liveSymbolTable";
import { isHeader, isMacroUsedAround, lookupPlaces, parameterAround, reachOf } from "./nameReach";
import { bindInScopes, bindName, entityOf, placeOfReference, targetOf, type Entity } from "./nameBinding";
import { synthesizeFileClassDecl } from "./inheritedClassTarget";
import { inheritNameTarget } from "./navigationInheritTarget";
import { isFile, keyOf, overrideFamily, type OverrideFamily } from "./overrideFamily";
import { foundByName } from "./foundByName";
import { PassedNames } from "./passedNames";
import { selfLookup, type Lookup } from "./selfLookup";
import { isProgram, programPaths, scopeChain, type SourceFile } from "./programPaths";
import { isAccess, declOccurrenceRangeAt, getLocalDeclarationAt, isWrittenInFile } from "./query";
import { declarationsNamed, pathDeclarations, referencesAt, referencesNamed } from "./tableLookup";
import { readDocument } from "./accessResolver";
import { memoize } from "../util/memoize";
import { RequestTurn } from "../util/requestTurn";
import { canonicalUri, normalizeUri } from "../util/uri";

/** A place that spells the name. */
export interface Use { uri: string; ref: Reference }

/** Why a place cannot simply be counted or left out. */
export type Doubt =
  /** Nothing says what the receiver is. */
  | "receiver"
  /** The receiver can also be something else, with a member of its own by that name. */
  | "shared"
  /** The receiver was one of our objects at some point, and nothing says what else it is. */
  | "guessed"
  /** The receiver is known to be another program, but not only that. */
  | "elsewhere"
  /** The name is in a string: `x["name"]`. */
  | "string"
  /** In a header, which can use names of the file that includes it. */
  | "header"
  /** Written in a macro; what it names is decided where that expands. */
  | "macro"
  /** Nothing declares the name, in a file with an inherit, import or include that leads nowhere. */
  | "path"
  /** Nothing declares the name, and what is asked about is a file, which a program started with another module path finds. */
  | "undeclared"
  /** It leads to a symbolic link to the file that is asked about, or to what that links to. */
  | "link";

export interface Occurrences extends OverrideFamily {
  /** The name as it is written everywhere. */
  name: string;
  /** Everything that names one of them, without the declarations. */
  uses: Use[];
  doubts: Array<Use & { doubt: Doubt }>;
  /** Where a class that has one of the declarations looks up its members by name. */
  lookup: Lookup | null;
  /** The files that were searched. */
  files: SourceFile[];
  /** Their texts, each read once for all that a rename asks of it. */
  read: (uri: string) => Promise<string | null>;
  /** Only bare names in the text of one file can mean it: it is a local or private. */
  isOwnText: boolean;
}

/** A place that is asked about as if it said `x->name`. */
export const accessAt = (name: string, loc: Location): Reference => ({ name, loc, kind: "arrow_access", resolvesTo: null, confidence: "low" });

type Verdict = "yes" | "no" | Doubt;

/** One query: tables taken once, since resolving a name can empty them in the index. */
interface Query {
  read: Occurrences["read"];
  ctx: ResolutionContext;
  typer: ExpressionTyper;
  files: SourceFile[];
  /** What bare names mean that the file does not declare, by where they are asked: see `placeOfUndeclared`. */
  undeclared: Map<string, Verdict>;
  turn: RequestTurn;
  /** The one file to search; what the name means takes them all. */
  within: string | undefined;
  /** Rename must know of `x["name"]` and `MACRO(name)`, for which it reads the text. References does without. */
  inText: boolean;
  /** What is asked about is a whole file, which only a module path makes a name of. */
  isForFile?: boolean;
}

interface Search { inText?: boolean; within?: string; token?: CancellationToken }

/**
 * What the name at a position means and where else it stands, or null when it
 * names no declaration. Throws when `token` is cancelled. The work is bounded
 * by how often the index spells the name; there is no lower limit, because a
 * list cut short looks like all of it.
 */
export async function occurrencesAt(
  index: WorkspaceIndex, uri: string, at: Location, search: Search = {},
): Promise<Occurrences | null> {
  return await searching(index, search, async (query) => {
    const home = normalizeUri(uri);
    const known = query.files.find(file => file.uri === home);
    const table = known?.table ?? await indexedSymbolTable(query.ctx, home);
    const target = table && await targetAt(query, { table, uri: home }, at);
    return target ? await occurrencesOf(query, target.name, target.located) : null;
  });
}

/** Every place in code that names a whole file `name`, with those that could where a rename has to know. */
export async function occurrencesOfFile(
  index: WorkspaceIndex, uri: string, name: string, token?: CancellationToken,
): Promise<Occurrences> {
  return await searching(index, { inText: true, token }, async (query) =>
    await occurrencesOf({ ...query, isForFile: true }, name, { uri, decl: synthesizeFileClassDecl(name, uri).decl }));
}

async function searching<T>(
  index: WorkspaceIndex, { inText = false, within, token }: Search, run: (query: Query) => Promise<T>,
): Promise<T> {
  const ctx = index.resolutionCtx();
  // By name: the index has them in the order in which reading them ended, and
  // the same question would list the same places in another order.
  const files = index.getAllEntries().flatMap(entry =>
    entry.symbolTable ? [{ table: entry.symbolTable, uri: entry.uri }] : []).sort((a, b) => a.uri < b.uri ? -1 : 1);
  const read = memoize((file: string) => readDocument(index, file));
  const typer = new ExpressionTyper(ctx, read);
  try {
    return await run({ read, ctx, typer, files, undeclared: new Map(), turn: new RequestTurn(token), inText, within });
  } finally {
    typer.dispose();
  }
}

async function occurrencesOf(query: Query, name: string, target: Located): Promise<Occurrences> {
  const isLibrary = (uri: string): boolean => isLibraryFile(query.ctx, uri);
  const family: OverrideFamily = isAlias(target.decl) || target.decl.scopeId === -1
    ? { declarations: [target], library: null, ancestors: new Map(), tooDeep: null }
    : await overrideFamily(query.ctx, target, query.files, isLibrary);
  // A library cannot name what only a workspace declares.
  const reachable = query.files.filter(({ uri }) => !isLibrary(uri) || isLibrary(target.uri));
  const { files, isOwnText } = await reachOf(query.ctx, reachable, family.declarations);
  const found: Occurrences = { name, ...family, uses: [], doubts: [], lookup: null, files, read: query.read, isOwnText };
  const passed = new PassedNames({
    ...query, files, canReach: async (file, at) => await verdictOnMember(query, file, accessAt(name, at), new Set(family.declarations.map(keyOf))) !== "no",
  });
  for (const file of files) {
    if (query.within !== undefined && file.uri !== query.within) continue;
    await addNames(query, found, file, isOwnText);
    if (query.inText && !isOwnText) await addStrings(query, found, file, passed);
  }
  const reads = found.doubts.filter(({ doubt }) => doubt === "macro").map(({ uri, ref }) => (
    { file: files.find(file => file.uri === uri)!, ref }));
  if (reads.length > 0 && !isMacroUsedAround(files, family.declarations, reads)) {
    found.doubts = found.doubts.filter(({ doubt }) => doubt !== "macro");
  }
  if (query.inText && !isOwnText) found.lookup = await selfLookup(query, files, name, family) ?? await foundByName(query, files, name, family);
  return found;
}

/** What the names in the code of a file mean. */
async function addNames(query: Query, found: Occurrences, file: SourceFile, isOwnText: boolean): Promise<void> {
  const { uri } = file;
  const family = new Set(found.declarations.map(keyOf));
  for (const ref of await spelled(query, file, found.name)) {
    await query.turn.next();
    if (isOwnText && isAccess(ref)) continue;
    const verdict = await verdictOn(query, file, ref, family);
    if (verdict === "yes" || verdict === "shared" || verdict === "guessed") found.uses.push({ uri, ref });
    if (verdict !== "yes" && verdict !== "no") found.doubts.push({ uri, ref, doubt: verdict });
  }
}

/** The strings of a file that can name one of the declarations. */
async function addStrings(query: Query, found: Occurrences, file: SourceFile, passed: PassedNames): Promise<void> {
  const { name, declarations, doubts } = found;
  await query.turn.next();
  const family = new Set(declarations.map(keyOf));
  for (const ref of await query.typer.stringIndexes(file.uri, name)) {
    const verdict = await verdictOnMember(query, file, ref, family);
    if (verdict !== "no") doubts.push({ uri: file.uri, ref, doubt: "string" });
  }
  // A string has the path of a file, which is not only its name: see `pathsTo`.
  if (query.isForFile) return;
  for (const loc of await namesInStrings({ ...query, name, declarations, passed }, file)) {
    doubts.push({ uri: file.uri, ref: { ...accessAt(name, loc), kind: "identifier" }, doubt: "string" });
  }
}

// ---------------------------------------------------------------------------
// What the cursor names
// ---------------------------------------------------------------------------

async function targetAt(
  query: Query, file: SourceFile, at: Location,
): Promise<{ name: string; located: Located } | null> {
  const local = getLocalDeclarationAt(file.table, at.line, at.character);
  if (local) return await declaredAt(query, file, local, at);
  const [ref] = referencesAt(file.table, at.line, at.character);
  if (!ref) return await registeredAt(query, file, at);
  const target = await definitionOf(query, file, ref);
  // An inherit or import of what does not exist: nothing declares the name.
  if (target && (target.decl.kind === "inherit" || target.decl.kind === "import") && !isAlias(target.decl)) return null;
  const located = target && await inItsOwnFile(query.ctx, target);
  // `this` leads to a class without spelling it: its uses are the class's.
  return located ? { name: ref.kind === "this_ref" ? located.decl.name : ref.name, located } : null;
}

/** The global whose name stands at the position, in `add_constant("name", …)` of Roxen's loader. */
async function registeredAt(
  { ctx, read }: Query, { uri }: SourceFile, at: Location,
): Promise<{ name: string; located: Located } | null> {
  const line = (await read(uri))?.split("\n")[at.line] ?? "";
  for (const { 1: before, 2: name, index: start } of line.matchAll(/(\badd_constant\s*\(\s*")(\w+)"/g)) {
    const character = start + before.length;
    if (at.character < character || at.character >= character + name.length) continue;
    const located = await registeredGlobal(ctx, uri, name);
    return located && { name, located };
  }
  return null;
}

async function declaredAt(
  query: Query, file: SourceFile, decl: Declaration, at: Location,
): Promise<{ name: string; located: Located } | null> {
  if (decl.kind === "include") return null;
  if (decl.kind !== "inherit" && decl.kind !== "import") return { name: decl.name, located: { uri: file.uri, decl } };
  const alias = aliasDeclaration(file.uri, decl);
  if (alias && declOccurrenceRangeAt(decl, at.line, at.character) === decl.aliasRange) {
    return { name: alias.decl.name, located: alias };
  }
  const isAtCursor = ({ loc, name }: Reference): boolean =>
    loc.line === at.line && at.character >= loc.character && at.character < loc.character + name.length;
  const segment = (await pathNames(query, file, decl)).find(isAtCursor);
  const target = segment && await pathTarget(query, file, segment);
  // An inherit of what does not exist leads to itself.
  const located = target && target.decl !== decl && await inItsOwnFile(query.ctx, target);
  return segment && located ? { name: segment.name, located } : null;
}

function isAlias(decl: Declaration): boolean {
  return decl.kind === "inherit" && decl.alias === decl.name;
}

/** The declaration as the file that holds it knows it, not a copy in another file's table. */
async function inItsOwnFile(ctx: ResolutionContext, target: Located): Promise<Located | null> {
  // A whole file, or the name in an `add_constant("name", …)`, is in no table.
  if (isAlias(target.decl) || target.decl.scopeId === -1) return target;
  const entity = await entityOf(ctx, target.uri, target.decl);
  return entity ? targetOf(entity, target.decl.name) : target;
}

// ---------------------------------------------------------------------------
// Where the name is spelled
// ---------------------------------------------------------------------------

/** The references called `name` in a file, those in `inherit` and `import` paths included. */
export async function spelled(query: Pick<Query, "read">, file: SourceFile, name: string): Promise<Reference[]> {
  const places = new Set<string>();
  const found: Reference[] = [];
  for (const ref of referencesNamed(file.table, name)) {
    if (ref.kind === "this_ref") continue;
    const place = `${ref.loc.line}:${ref.loc.character}`;
    if (places.has(place)) continue;
    places.add(place);
    found.push(ref);
  }
  for (const decl of pathDeclarations(file.table)) {
    if (decl.kind === "include" || !decl.name.includes(name) || !isWrittenInFile(file.table, decl)) continue;
    found.push(...(await pathNames(query, file, decl)).filter(ref => ref.name === name));
  }
  return found;
}

/** The names in the path of an inherit or import, as references. */
async function pathNames(query: Pick<Query, "read">, file: SourceFile, decl: Declaration): Promise<Reference[]> {
  if (decl.name.startsWith('"')) return [];
  const { start, end } = decl.nameRange;
  const isPlain = start.line === end.line && end.character - start.character === decl.name.length;
  // Written with spaces, comments or over several lines, only the text tells.
  const text = isPlain ? decl.name : (await sourceOf(query, file.uri))?.getText(decl.nameRange) ?? "";
  const lines = text.split("\n");
  return lines.flatMap((line, index) => namesOf(line).map(({ name, start: column }) => ({
    name,
    loc: { line: start.line + index, character: column + (index === 0 ? start.character : 0) },
    kind: "inherit_ref" as const,
    resolvesTo: null,
    confidence: "high" as const,
    ...(/^\s*::/.test(line.slice(column + name.length)) ? { scopeQualifier: name } : {}),
  })));
}

/** What one name of a path leads to; `parent` of `inherit parent::Frame` is an earlier inherit. */
async function pathTarget({ ctx, read }: Query, { table, uri }: SourceFile, ref: Reference): Promise<Located | null> {
  // `#define BASE "base.pike"`, then `inherit BASE;`.
  const macro = declarationsNamed(table, ref.name).find(({ kind }) => kind === "macro");
  if (macro) return { uri: macro.sourceUri ?? uri, decl: macro };
  if (ref.scopeQualifier !== undefined) return await qualifiedProgram(ctx, ref, table, uri);
  return await targetInTable(ctx, table, uri, ref.loc.line, ref.loc.character, await sourceOf({ read }, uri));
}

async function sourceOf({ read }: Pick<Query, "read">, uri: string): Promise<TextDocument | undefined> {
  const text = await read(uri);
  return text === null ? undefined : TextDocument.create(uri, "pike", 0, text);
}

// ---------------------------------------------------------------------------
// What a place names
// ---------------------------------------------------------------------------

const BARE_KINDS: ReadonlySet<Reference["kind"]> = new Set(["identifier", "call", "type_ref"]);

/** The definition of a reference, as `textDocument/definition` answers it. */
async function definitionOf(query: Query, file: SourceFile, ref: Reference): Promise<Located | null> {
  const { ctx, typer } = query;
  const { table, uri } = file;
  const { line, character } = ref.loc;
  const decl = await ownDefinitionAt(ctx, table, uri, line, character);
  if (decl) {
    return await inheritNameTarget(ctx, table, uri, decl, ref.loc) ?? { uri: decl.sourceUri ?? uri, decl };
  }
  if (isAccess(ref)) {
    const [member] = (await accessedMembers(ctx, typer, table, uri, ref)).found;
    if (member) return targetOf(member, ref.name);
  }
  const target = await targetInTable(ctx, table, uri, line, character);
  if (target || !BARE_KINDS.has(ref.kind) || isAccess(ref)) return target;
  // A module, which only a path says: the `Shapes` of `Shapes.count()`.
  const module = await bindName(ctx, placeOfReference(table, uri, ref), ref.name);
  return module && targetOf(module, ref.name);
}

async function verdictOn(
  query: Query, file: SourceFile, ref: Reference, family: ReadonlySet<string>,
): Promise<Verdict> {
  if (ref.kind === "inherit_ref" && !file.table.references.includes(ref)) {
    const target = await pathTarget(query, file, ref);
    if (!target && isHeader(file.uri)) return "header";
    return target ? reached(query, target, family) : "no";
  }
  if (!isAccess(ref)) {
    if (query.inText && await isNameForMacro(query, file, ref)) return "macro";
    const place = await placeOfUndeclared(query, file, ref);
    const known = place === null ? undefined : query.undeclared.get(place);
    if (known) return known;
    const bound = await verdictOnBare(query, file, ref, family);
    const verdict = ref.inMacro ? await verdictWhereUsed(query, file, ref, family, bound) : bound;
    if (place !== null) query.undeclared.set(place, verdict);
    return verdict;
  }
  // The preprocessor replaces a macro after an arrow too.
  if (isMacroOf(family, file, ref)) return "macro";
  const own = await ownDefinitionAt(query.ctx, file.table, file.uri, ref.loc.line, ref.loc.character);
  if (own) return family.has(keyOf({ uri: own.sourceUri ?? file.uri, decl: own })) ? "yes" : "no";
  return await verdictOnMember(query, file, ref, family);
}

async function verdictOnBare(
  query: Query, file: SourceFile, ref: Reference, family: ReadonlySet<string>,
): Promise<Verdict> {
  const target = await definitionOf(query, file, ref);
  if (target) return reached(query, target, family);
  if (ref.inMacro) return "macro";
  if (!BARE_KINDS.has(ref.kind) && ref.kind !== "inherit_ref") return "no";
  if (isHeader(file.uri)) return "header";
  if (await isBesideUnknownPath(query, file, ref)) return "path";
  return query.isForFile ? "undeclared" : "no";
}

/**
 * A name in a macro is looked up where the macro is used: with `#define ADD(a)
 * (a + bias)` and a global `bias`, `ADD(1)` in a function with a `bias` of its
 * own reads that one. The one text cannot follow both.
 */
async function verdictWhereUsed(
  query: Query, file: SourceFile, ref: Reference, family: ReadonlySet<string>, bound: Verdict,
): Promise<Verdict> {
  if (bound !== "yes" && bound !== "no") return bound;
  if (parameterAround(file, ref, ref.name) || declarationsNamed(file.table, ref.name).some(({ kind }) => kind === "macro")) return bound;
  // A file that uses a header's macro need not spell the name, and then nobody has read it.
  let common: Verdict | null = isHeader(file.uri) ? bound : null;
  for await (const place of lookupPlaces(query.ctx, query.files, file, ref)) {
    await query.turn.next();
    const entity = await bindInScopes(query.ctx, place, ref.name);
    const target = entity && targetOf(entity, ref.name);
    const verdict = target ? reached(query, target, family) : bound;
    if (common !== null && verdict !== common) return "macro";
    common = verdict;
  }
  return common ?? bound;
}

/**
 * The program a bare name is looked up from, when each use there means the
 * same: `destruct(x)` stands in some files a hundred times. Null when it
 * matters where in the program it is: something in the file declares the name,
 * or an import does, which counts from its own line on.
 */
async function placeOfUndeclared({ ctx }: Query, file: SourceFile, ref: Reference): Promise<string | null> {
  const { table, uri } = file;
  if (!BARE_KINDS.has(ref.kind) || ref.inMacro || ref.resolvesTo !== null || declarationsNamed(table, ref.name).length > 0) return null;
  if ((await programPaths(ctx, file)).some(({ decl }) => decl.kind === "import")) return null;
  const program = scopeChain(table, placeOfReference(table, uri, ref).scopeId).find(isProgram);
  return `${uri}#${program?.id}:${ref.kind}`;
}

function isMacroOf(family: ReadonlySet<string>, { table, uri }: SourceFile, { name }: Reference): boolean {
  return declarationsNamed(table, name).some(decl =>
    decl.kind === "macro" && family.has(keyOf({ uri: decl.sourceUri ?? uri, decl })));
}

const NAMES_OF_PROGRAMS: ReadonlySet<string> = new Set(["constant", "typedef"]);

/** Does an inherit, import or include around the place lead nowhere? The name can be from there. */
async function isBesideUnknownPath({ ctx }: Query, file: SourceFile, ref: Reference): Promise<boolean> {
  const programs: ResolvedPrograms = new Map();
  const place = placeOfReference(file.table, file.uri, ref);
  const around = new Set(scopeChain(file.table, place.scopeId).map(({ id }) => id));
  const texts = [file, ...await includedHeaders(ctx, file.table, file.uri)];
  if (texts.some(({ table }) => pathDeclarations(table).some(leadsNowhere))) return true;
  for (const path of await programPaths(ctx, file)) {
    if (!around.has(path.scopeId)) continue;
    // A constant is here when its value does not say which program it is: `constant Base = old ? One : Two;`.
    const program = await resolveInheritedProgram(ctx, file, path, programs);
    if (program && !NAMES_OF_PROGRAMS.has(program.decl.kind)) continue;
    // A class written in C has no source: `inherit Stdio.Port`.
    const module = await bindName(ctx, place, path.decl.name.split(".")[0]);
    if (module?.kind !== "file" || !isLibraryFile(ctx, module.uri)) return true;
  }
  return false;
}

/** Is the place an argument that a macro uses as a name? */
async function isNameForMacro({ typer }: Query, { table, uri }: SourceFile, ref: Reference): Promise<boolean> {
  if (!BARE_KINDS.has(ref.kind)) return false;
  for (const { name, argument } of (await typer.sources.sourceOf(uri))?.callsAround(ref.loc) ?? []) {
    const macro = declarationsNamed(table, name).find(decl => decl.kind === "macro" && decl.functionLike);
    if (!macro) continue;
    const { line, character } = macro.nameRange.end;
    const lines = await typer.sources.linesOf(macro.sourceUri ?? uri);
    if (takesName(definitionText(lines, line, character), argument)) return true;
  }
  return false;
}

async function verdictOnMember(
  query: Query, file: SourceFile, ref: Reference, family: ReadonlySet<string>,
): Promise<Verdict> {
  const { found, lacking, isComplete } = await accessedMembers(query.ctx, query.typer, file.table, file.uri, ref);
  const verdictOf = (entity: Entity): Verdict => {
    const target = targetOf(entity, ref.name);
    return target ? reached(query, target, family) : "no";
  };
  const isOurs = (entity: Entity): boolean => verdictOf(entity) === "yes";
  if (found.some(entity => verdictOf(entity) === "link")) return "link";
  if (found.some(isOurs) && !isComplete) return "guessed";
  if (found.some(isOurs)) return found.every(isOurs) ? "yes" : "shared";
  if (found.length > 0) return isComplete ? "no" : "elsewhere";
  // `Base b = Derived(); b->only_derived()` runs, though Base has no such member.
  // Derived can have it from another parent, in a file that nothing here names.
  if (!isComplete || lacking.length > 0) return "receiver";
  return "no";
}

/** Is what a place leads to one of the declarations? Two names of one file on disk are not the same file to rename. */
function reached({ isForFile }: Query, { uri, decl }: Located, family: ReadonlySet<string>): Verdict {
  if (family.has(keyOf({ uri, decl }))) return "yes";
  if (isForFile !== true || !isFile(decl)) return "no";
  if (family.has(canonicalUri(uri))) return "yes";
  return [...family].some(ours => normalizeUri(ours) === normalizeUri(uri)) ? "link" : "no";
}

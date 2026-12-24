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

import { TextDocument } from "vscode-languageserver-textdocument";
import type { Declaration, Location, Reference, SymbolTable } from "./symbolTable";
import type { WorkspaceIndex } from "./workspaceIndex";
import type { ResolutionContext } from "./workspaceResolution";
import { accessedMembers } from "./accessTarget";
import {
  aliasDeclaration, ownDefinitionAt, qualifiedProgram, targetInTable, type Located,
} from "./crossFileDefinition";
import { ExpressionTyper } from "./expressionType";
import { registeredGlobal } from "./globalNames";
import { isLibraryFile } from "./libraryFiles";
import { definitionText, takesName } from "./macroArguments";
import { indexedSymbolTable } from "./liveSymbolTable";
import { bindName, entityOf, placeOfReference, targetOf, type Entity } from "./nameBinding";
import { inheritNameTarget } from "./navigationInheritTarget";
import { keyOf, overrideFamily, type OverrideFamily } from "./overrideFamily";
import type { SourceFile } from "./programPaths";
import { isAccess, declOccurrenceRangeAt, getLocalDeclarationAt, isWrittenInFile } from "./query";
import { declarationsNamed, pathDeclarations, referencesAt, referencesNamed } from "./tableLookup";
import { readDocument } from "./accessResolver";
import { normalizeUri } from "../util/uri";

/** A place that spells the name. */
export interface Use { uri: string; ref: Reference }

/** Why a place cannot simply be counted or left out. */
export type Doubt =
  /** Nothing says what the receiver is. */
  | "receiver"
  /** The receiver can also be something else, with a member of its own by that name. */
  | "shared"
  /** The receiver is known to be another program, but not only that. */
  | "elsewhere"
  /** The name is in a string: `x["name"]`. */
  | "string"
  /** In a header, which can use names of the file that includes it. */
  | "header"
  /** Written in a macro; what it names is decided where that expands. */
  | "macro";

export interface Occurrences {
  /** The name as it is written everywhere. */
  name: string;
  /** What the cursor names, then the members that override it or that it overrides. */
  declarations: Located[];
  /** Everything that names one of them, without the declarations. */
  uses: Use[];
  doubts: Array<Use & { doubt: Doubt }>;
  /** A library's member that one of the declarations overrides. */
  library: Located | null;
  /** The files that were searched. */
  files: SourceFile[];
}

type Verdict = "yes" | "no" | Doubt;

/** One query: tables taken once, since resolving a name can empty them in the index. */
interface Query {
  index: WorkspaceIndex;
  ctx: ResolutionContext;
  typer: ExpressionTyper;
  files: SourceFile[];
  /** Rename must know of `x["name"]` and `MACRO(name)`, for which it reads the text. References does without. */
  inText: boolean;
}

/** What the name at a position means and where else it stands, or null when it names no declaration. */
export async function occurrencesAt(
  index: WorkspaceIndex, uri: string, at: Location, { inText } = { inText: false },
): Promise<Occurrences | null> {
  const ctx = index.resolutionCtx();
  const files = index.getAllEntries().flatMap(entry =>
    entry.symbolTable ? [{ table: entry.symbolTable, uri: entry.uri }] : []);
  const typer = new ExpressionTyper(ctx, file => readDocument(index, file));
  const query: Query = { index, ctx, typer, files, inText };
  try {
    const home = normalizeUri(uri);
    const known = files.find(file => file.uri === home);
    const table = known?.table ?? await indexedSymbolTable(ctx, home);
    const target = table && await targetAt(query, { table, uri: home }, at);
    return target ? await occurrencesOf(query, target.name, target.located) : null;
  } finally {
    typer.dispose();
  }
}

async function occurrencesOf(query: Query, name: string, target: Located): Promise<Occurrences> {
  const isLibrary = (uri: string): boolean => isLibraryFile(query.ctx, uri);
  const family: OverrideFamily = isAlias(target.decl) || target.decl.scopeId === -1
    ? { declarations: [target], library: null, ancestors: new Set() }
    : await overrideFamily(query.ctx, target, query.files, isLibrary);
  const keys = new Set(family.declarations.map(keyOf));
  const uses: Use[] = [];
  const doubts: Occurrences["doubts"] = [];
  // A library cannot name what only a workspace declares.
  const files = query.files.filter(({ uri }) => !isLibrary(uri) || isLibrary(target.uri));
  const reach = reachOf(query.files, family.declarations);
  const searched = reach === "file" ? files.filter(({ uri }) => uri === target.uri) : files;
  for (const file of searched) {
    for (const ref of await spelled(query, file, name)) {
      if (reach === "file" && isAccess(ref)) continue;
      const verdict = await verdictOn(query, file, ref, keys, family.ancestors);
      if (verdict === "yes" || verdict === "shared") uses.push({ uri: file.uri, ref });
      if (verdict !== "yes" && verdict !== "no") doubts.push({ uri: file.uri, ref, doubt: verdict });
    }
    if (!query.inText || reach === "file") continue;
    for (const ref of await query.typer.stringIndexes(file.uri, name)) {
      const verdict = await verdictOnMember(query, file, ref, keys, family.ancestors);
      if (verdict !== "no") doubts.push({ uri: file.uri, ref, doubt: "string" });
    }
  }
  return { name, declarations: family.declarations, uses, doubts, library: family.library, files: searched };
}

/**
 * Where the name can stand. A local, a parameter and a private member are used
 * in their own file and never as `x->name`: for `private int p = 4;` even
 * `this->p` is 0 under Pike 8.0.1116.
 */
function reachOf(files: readonly SourceFile[], declarations: readonly Located[]): "file" | "workspace" {
  const isOwn = ({ uri, decl }: Located): boolean => {
    if (decl.scopeId === -1 || isAlias(decl)) return false;
    const scope = files.find(file => file.uri === uri)?.table.scopeById.get(decl.scopeId);
    if (!scope) return false;
    return (scope.kind !== "class" && scope.kind !== "file") || decl.modifiers?.includes("private") === true;
  };
  return declarations.every(isOwn) ? "file" : "workspace";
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
  const located = target && await inItsOwnFile(query.ctx, target);
  // `this` leads to a class without spelling it: its uses are the class's.
  return located ? { name: ref.kind === "this_ref" ? located.decl.name : ref.name, located } : null;
}

/** The global whose name stands at the position, in `add_constant("name", …)` of Roxen's loader. */
async function registeredAt(
  { ctx, index }: Query, { uri }: SourceFile, at: Location,
): Promise<{ name: string; located: Located } | null> {
  const line = (await readDocument(index, uri))?.split("\n")[at.line] ?? "";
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
  const located = target && await inItsOwnFile(query.ctx, target);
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
async function spelled(query: Query, file: SourceFile, name: string): Promise<Reference[]> {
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
async function pathNames(query: Query, file: SourceFile, decl: Declaration): Promise<Reference[]> {
  if (decl.name.startsWith('"')) return [];
  const { start, end } = decl.nameRange;
  const isPlain = start.line === end.line && end.character - start.character === decl.name.length;
  // Written with spaces, comments or over several lines, only the text tells.
  const text = isPlain ? decl.name : (await sourceOf(query, file.uri))?.getText(decl.nameRange) ?? "";
  const lines = text.split("\n");
  return lines.flatMap((line, index) => [...line.matchAll(/[A-Za-z_]\w*/g)].map(({ 0: name, index: column }) => ({
    name,
    loc: { line: start.line + index, character: column + (index === 0 ? start.character : 0) },
    kind: "inherit_ref" as const,
    resolvesTo: null,
    confidence: "high" as const,
    ...(/^\s*::/.test(line.slice(column + name.length)) ? { scopeQualifier: name } : {}),
  })));
}

/** What one name of a path leads to; `parent` of `inherit parent::Frame` is an earlier inherit. */
async function pathTarget({ ctx, ...query }: Query, { table, uri }: SourceFile, ref: Reference): Promise<Located | null> {
  if (ref.scopeQualifier !== undefined) return await qualifiedProgram(ctx, ref, table, uri);
  return await targetInTable(ctx, table, uri, ref.loc.line, ref.loc.character, await sourceOf({ ctx, ...query }, uri));
}

async function sourceOf({ index }: Query, uri: string): Promise<TextDocument | undefined> {
  const text = await readDocument(index, uri);
  return text === null ? undefined : TextDocument.create(uri, "pike", 0, text);
}

// ---------------------------------------------------------------------------
// What a place names
// ---------------------------------------------------------------------------

const BARE_KINDS: ReadonlySet<Reference["kind"]> = new Set(["identifier", "call", "type_ref"]);

function isHeader(uri: string): boolean {
  return !/\.(?:pike|pmod)$/.test(uri);
}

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
  query: Query, file: SourceFile, ref: Reference, family: ReadonlySet<string>, ancestors: ReadonlySet<string>,
): Promise<Verdict> {
  if (ref.kind === "inherit_ref" && !file.table.references.includes(ref)) {
    const target = await pathTarget(query, file, ref);
    if (!target && isHeader(file.uri)) return "header";
    return target && family.has(keyOf(target)) ? "yes" : "no";
  }
  if (!isAccess(ref)) {
    if (query.inText && await isNameForMacro(query, file, ref)) return "macro";
    const target = await definitionOf(query, file, ref);
    if (target) return family.has(keyOf(target)) ? "yes" : "no";
    if (ref.inMacro) return "macro";
    return BARE_KINDS.has(ref.kind) && isHeader(file.uri) ? "header" : "no";
  }
  // The preprocessor replaces a macro after an arrow too.
  const isSeenMacro = declarationsNamed(file.table, ref.name).some(decl =>
    decl.kind === "macro" && family.has(keyOf({ uri: decl.sourceUri ?? file.uri, decl })));
  if (isSeenMacro) return "macro";
  const own = await ownDefinitionAt(query.ctx, file.table, file.uri, ref.loc.line, ref.loc.character);
  if (own) return family.has(keyOf({ uri: own.sourceUri ?? file.uri, decl: own })) ? "yes" : "no";
  return await verdictOnMember(query, file, ref, family, ancestors);
}

/** Is the place an argument that a macro uses as a name? */
async function isNameForMacro({ typer, index }: Query, { table, uri }: SourceFile, ref: Reference): Promise<boolean> {
  if (!BARE_KINDS.has(ref.kind)) return false;
  for (const { name, argument } of (await typer.sourceOf(uri))?.callsAround(ref.loc) ?? []) {
    const macro = declarationsNamed(table, name).find(decl => decl.kind === "macro" && decl.functionLike);
    if (!macro) continue;
    const { line, character } = macro.nameRange.end;
    const lines = (await readDocument(index, macro.sourceUri ?? uri))?.split("\n") ?? [];
    if (takesName(definitionText(lines, line, character), argument)) return true;
  }
  return false;
}

async function verdictOnMember(
  { ctx, typer }: Query, file: SourceFile, ref: Reference, family: ReadonlySet<string>, ancestors: ReadonlySet<string>,
): Promise<Verdict> {
  const { found, lacking, isComplete } = await accessedMembers(ctx, typer, file.table, file.uri, ref);
  const isOurs = (entity: Entity): boolean => family.has(entityKey(entity, ref.name));
  if (found.some(isOurs)) return isComplete && found.every(isOurs) ? "yes" : "shared";
  if (found.length > 0) return isComplete ? "no" : "elsewhere";
  // `Base b = Derived(); b->only_derived()` runs, though Base has no such member.
  if (!isComplete || lacking.some(program => ancestors.has(entityKey(program, "")))) return "receiver";
  return "no";
}

function entityKey(entity: Entity, name: string): string {
  const target = targetOf(entity, name);
  return target ? keyOf(target) : "";
}

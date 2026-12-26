/**
 * The declarations that are one member to a running program.
 *
 * Pike binds a member when it is used, not when its class is compiled: with
 * `class A { int v = 1; int get() { return v; } }` and
 * `class B { inherit A; int v = 2; }`, `B()->get()` is 2 under Pike 8.0.1116,
 * and the same holds for functions, constants and classes. So a member, those
 * that override it and those it overrides have one name between them. So do
 * several declarations of one scope: a prototype and its function, `variant`
 * functions, the branches of an `#if`. And so do what one parent of a program
 * leaves open, as a prototype does, and what another parent defines.
 */

import type { Declaration, Scope } from "./symbolTable";
import type { Located } from "./crossFileDefinition";
import { isWrittenInFile } from "./query";
import { includedHeaders, PATH_KINDS } from "./includedName";
import { liveSymbolTable } from "./liveSymbolTable";
import { isProgram, pathsInScope, programPaths, type SourceFile } from "./programPaths";
import { classNames, declarationsNamed, scopeDeclarationsNamed } from "./tableLookup";
import { isOwnToEachClass } from "./namesPikeCalls";
import { containsRange } from "./scope-helpers";
import { normalizeUri } from "../util/uri";
import {
  INHERIT_DEPTH_MAX, inheritedProgramScope, resolveInheritedProgram, type ResolutionContext, type ResolvedPrograms,
} from "./workspaceResolution";

export interface OverrideFamily {
  /** The target first, then the others. */
  declarations: Located[];
  /** A member of a library that one of them overrides. */
  library: Located | null;
  /** The programs they are inherited from, by `keyOfProgram` each. */
  ancestors: ReadonlyMap<string, Program>;
  /** A program with more ancestors above each other than are followed. */
  tooDeep: Located | null;
}

/** A class or file, and the scope that holds its members. */
export interface Program { file: SourceFile; scope: Scope }

/** One text for one place: a declaration, or a whole file. A link and the file it leads to are two files to rename, with one text. */
export function keyOf({ uri, decl }: Located): string {
  const { line, character } = decl.nameRange.start;
  return isFile(decl) ? uri : `${normalizeUri(uri)}#${line}:${character}`;
}

/** One text for one program, by whatever name it is inherited. */
const keyOfProgram = (program: Located): string => isFile(program.decl) ? normalizeUri(program.uri) : keyOf(program);

/** Does the declaration stand for a whole file? The name in an `add_constant("name", …)` is in no scope either. */
export function isFile(decl: Declaration): boolean {
  return decl.scopeId === -1 && decl.kind === "class";
}

/** The declarations of one name in one scope of one file. */
interface Group extends Program { declarations: Located[] }

/** The declarations of one name, and which of them are one member. */
interface Search {
  ctx: ResolutionContext;
  name: string;
  programs: ResolvedPrograms;
  groups: Group[];
  /** Declarations that are one member, both ways. Bounded by the declarations of one name. */
  neighbours: Map<string, Located[]>;
  ancestorsOf: Map<string, Map<string, Program>>;
  tooDeep: Located | null;
}

/** What one family needs of others: many classes called Frame have a `do_enter`, and one search finds how all of them relate. */
interface Workspace {
  ctx: ResolutionContext;
  files: readonly SourceFile[];
  isLibrary: (uri: string) => boolean;
  programs: ResolvedPrograms;
  searches: Map<string, Search>;
  /** The names that several classes have: any other class replaces none. */
  sharedClassNames: ReadonlySet<string>;
}

export async function overrideFamily(
  ctx: ResolutionContext, target: Located, files: readonly SourceFile[], isLibrary: (uri: string) => boolean,
): Promise<OverrideFamily> {
  const workspace = { ctx, files, isLibrary, programs: new Map(), searches: new Map(), sharedClassNames: classNamesShared(files) };
  return await familyIn(workspace, target);
}

function classNamesShared(files: readonly SourceFile[]): Set<string> {
  const names = new Set<string>();
  const shared = new Set<string>();
  for (const name of files.flatMap(({ table }) => classNames(table))) {
    if (names.has(name)) shared.add(name);
    names.add(name);
  }
  return shared;
}

async function familyIn(workspace: Workspace, target: Located): Promise<OverrideFamily> {
  const isMacro = target.decl.kind === "macro";
  const key = `${isMacro}:${target.decl.name}`;
  let search = workspace.searches.get(key);
  if (!search) {
    search = searchFor(workspace.ctx, target.decl.name, workspace.programs);
    for (const file of workspace.files) search.groups.push(...await groupsNamed(workspace.ctx, file, target.decl.name, isMacro));
    await connectOverrides(search);
    await connectSiblings(workspace, search);
    // Known from here on: `class Row { class Row { … } }` asks for its own name.
    workspace.searches.set(key, search);
    if (!isOwnToEachClass(search.name)) await connectReplacedClasses(workspace, search);
  }
  return familyOf(target, search, workspace.isLibrary);
}

function searchFor(ctx: ResolutionContext, name: string, programs: ResolvedPrograms = new Map()): Search {
  return { ctx, name, programs, groups: [], neighbours: new Map(), ancestorsOf: new Map(), tooDeep: null };
}

async function connectOverrides(search: Search): Promise<void> {
  // Bounded: every group was found before, and none is added here.
  for (const group of search.groups) {
    const [first, ...others] = group.declarations;
    for (const other of others) connect(search, first, other);
    if (!isProgram(group.scope)) continue;
    const ancestors = new Map<string, Program>();
    const overridden = await overriddenBy(search, group, ancestors, 0);
    // Programs that include one header have its declarations in common.
    search.ancestorsOf.set(keyOf(first), new Map([...search.ancestorsOf.get(keyOf(first)) ?? [], ...ancestors]));
    if (isOwnToEachClass(search.name)) continue;
    for (const other of overridden) connect(search, first, other);
  }
}

/**
 * `extern int total;` and `int size();` are what the program that inherits them
 * has from another parent, whichever comes first: with `class A { extern int
 * total; int twice() { return total * 2; } }` and `class B { int total = 5; }`,
 * `class C { inherit B; inherit A; }` has a `twice()` of 10 under Pike
 * 8.0.1116. Two definitions stay two members: each parent goes on reading its own.
 */
async function connectSiblings({ ctx, files }: Workspace, search: Search): Promise<void> {
  if (isOwnToEachClass(search.name) || !search.groups.some(({ declarations }) => isLeftOpen(declarations))) return;
  for (const file of files) {
    const inherits = (await programPaths(ctx, file)).filter(({ decl }) => decl.kind === "inherit").map(({ scopeId }) => scopeId);
    const ofSeveral = new Set(inherits.filter((scopeId, index) => inherits.indexOf(scopeId) !== index));
    for (const scopeId of ofSeveral) {
      const scope = file.table.scopeById.get(scopeId);
      const provided = scope ? await overriddenBy(search, { file, scope }, new Map(), 0) : [];
      if (!isLeftOpen(provided)) continue;
      for (const other of provided.slice(1)) connect(search, provided[0], other);
    }
  }
}

/** Does one of the programs that declare the name leave it to another to define? */
function isLeftOpen(declarations: readonly Located[]): boolean {
  const programOf = ({ uri, decl }: Located): string => `${uri}#${decl.scopeId}`;
  const defining = new Set(declarations.filter(({ decl }) => !decl.isPrototype).map(programOf));
  return declarations.some(located => !defining.has(programOf(located)));
}

function connect({ neighbours }: Search, a: Located, b: Located): void {
  for (const [from, to] of [[a, b], [b, a]]) {
    const known = neighbours.get(keyOf(from));
    if (known) known.push(to);
    else neighbours.set(keyOf(from), [to]);
  }
}

/**
 * Classes are virtual too: with `class Row` in Base and another one in Wide,
 * which inherits Base, `Row()->width` in Base's own code reads Wide's `width`
 * for a Wide. So the members of a class and of the one that replaces it are
 * one member, whether that declares or inherits it.
 */
async function connectReplacedClasses(workspace: Workspace, search: Search): Promise<void> {
  const seen = new Set<string>();
  // Bounded: every group was found before, and none is added here.
  for (const group of search.groups) {
    const owner = classOf(group);
    if (!owner || !workspace.sharedClassNames.has(owner.decl.name) || seen.has(keyOf(owner))) continue;
    const { declarations: classes } = await familyIn(workspace, owner);
    for (const located of classes) {
      seen.add(keyOf(located));
      const program = classes.length > 1 ? programOf(workspace, located) : null;
      if (!program) continue;
      const own = await membersNamed(workspace.ctx, program, search.name);
      const members = own.length > 0 ? own : await overriddenBy(search, program, new Map(), 0);
      for (const member of members) if (keyOf(member) !== keyOf(group.declarations[0])) connect(search, group.declarations[0], member);
    }
  }
}

function programOf({ files }: Workspace, { uri, decl }: Located): Program | null {
  const file = files.find(each => each.uri === uri);
  const scope = file && inheritedProgramScope(file.table, decl);
  return file && scope ? { file, scope } : null;
}

/** Every program that one inherits, itself apart, by `keyOfProgram` each. */
export async function ancestorsOf(ctx: ResolutionContext, program: Program): Promise<ReadonlyMap<string, Program>> {
  const ancestors = new Map<string, Program>();
  await overriddenBy(searchFor(ctx, ""), program, ancestors, 0);
  return ancestors;
}

/** The same key as the program has among the ancestors of another. */
export function programKey(program: Program): string {
  const owner = classOf(program);
  return owner ? keyOf(owner) : normalizeUri(program.file.uri);
}

/** The class a scope is the body of. */
export function classOf({ file, scope }: Program): Located | null {
  if (scope.kind !== "class") return null;
  const decl = file.table.declarations.find(({ kind, sourceUri, scopeId, range }) =>
    kind === "class" && sourceUri === undefined && scopeId === scope.parentId && containsRange(range, scope.range));
  return decl ? { uri: file.uri, decl } : null;
}

function familyOf(
  target: Located, { neighbours, ancestorsOf, tooDeep }: Search, isLibrary: (uri: string) => boolean,
): OverrideFamily {
  const members = new Map([[keyOf(target), target]]);
  let library: Located | null = null;
  // A Map iterates over what is added on the way, and holds each place once.
  for (const [key] of members) {
    for (const other of neighbours.get(key) ?? []) {
      // Every class with a `read` that inherits Stdio.File overrides the same
      // one; that does not make their members one.
      if (isLibrary(other.uri) && !isLibrary(target.uri)) library = other;
      else if (!members.has(keyOf(other))) members.set(keyOf(other), other);
    }
  }
  const ancestors = new Map([...members.keys()].flatMap(key => [...ancestorsOf.get(key) ?? []]));
  return { declarations: [...members.values()], library, ancestors, tooDeep };
}

/** What the file declares by the target's name, by scope. A macro is no member. */
async function groupsNamed(ctx: ResolutionContext, file: SourceFile, name: string, isMacro: boolean): Promise<Group[]> {
  const groups = new Map<number, Group>();
  const written = declarationsNamed(file.table, name)
    .filter(decl => isWrittenInFile(file.table, decl)).map(decl => ({ scopeId: decl.scopeId, located: { uri: file.uri, decl } }));
  for (const { scopeId, located } of [...written, ...await includedNamed(ctx, file, name)]) {
    const scope = file.table.scopeById.get(scopeId);
    // A scope copied from an inherited class is in that class's own file.
    if (!scope || scope.sourceUri !== undefined || (located.decl.kind === "macro") !== isMacro) continue;
    if (PATH_KINDS.has(located.decl.kind)) continue;
    const known = groups.get(scope.id);
    if (known) known.declarations.push(located);
    else groups.set(scope.id, { file, scope, declarations: [located] });
  }
  return [...groups.values()];
}

/**
 * What the headers of a file declare at their top, with the scope it belongs
 * to. Read from the headers: a table that was indexed before them, as in a scan,
 * has no copies of their names.
 */
export async function includedNamed(
  ctx: ResolutionContext, { table, uri }: SourceFile, name: string,
): Promise<Array<{ scopeId: number; located: Located }>> {
  return (await includedHeaders(ctx, table, uri)).flatMap(header => {
    const top = header.table.scopes.find(({ kind }) => kind === "file");
    const named = top ? scopeDeclarationsNamed(header.table, top, name) : [];
    return named.filter(decl => isWrittenInFile(header.table, decl))
      .map(decl => ({ scopeId: header.scopeId, located: { uri: header.uri, decl } }));
  });
}

/** The program's own members of that name that a subclass gets. */
async function membersNamed(ctx: ResolutionContext, { file, scope }: Program, name: string): Promise<Located[]> {
  const written = scopeDeclarationsNamed(file.table, scope, name)
    .filter(decl => isWrittenInFile(file.table, decl)).map(decl => ({ uri: file.uri, decl }));
  const included = (await includedNamed(ctx, file, name)).filter(({ scopeId }) => scopeId === scope.id).map(({ located }) => located);
  return [...written, ...included].filter(({ decl }) =>
    decl.kind !== "macro" && !PATH_KINDS.has(decl.kind) && !decl.modifiers?.includes("private"));
}

/** The nearest declarations of the name in what a program inherits; `ancestors` collects the programs. */
async function overriddenBy(
  search: Search, { file, scope }: Program, ancestors: Map<string, Program>, depth: number,
): Promise<Located[]> {
  const { ctx, name, programs } = search;
  const found: Located[] = [];
  for (const path of pathsInScope(await programPaths(ctx, file), scope.id)) {
    if (path.decl.kind !== "inherit") continue;
    const program = await resolveInheritedProgram(ctx, file, path, programs);
    if (!program || ancestors.has(keyOfProgram(program))) continue;
    // Cut short, the answer would lack an override and look complete.
    if (depth >= INHERIT_DEPTH_MAX) { search.tooDeep = program; return found; }
    const table = await liveSymbolTable(ctx, program.uri);
    const inherited = table && inheritedProgramScope(table, program.decl);
    if (!table || !inherited) continue;
    const above: Program = { file: { table, uri: normalizeUri(program.uri) }, scope: inherited };
    ancestors.set(keyOfProgram(program), above);
    const own = await membersNamed(ctx, above, name);
    found.push(...own);
    // Further up still counts as an ancestor, whoever declares the name.
    const further = await overriddenBy(search, above, ancestors, depth + 1);
    if (own.length === 0) found.push(...further);
  }
  return found;
}

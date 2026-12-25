/**
 * The declarations that are one member to a running program.
 *
 * Pike binds a member when it is used, not when its class is compiled: with
 * `class A { int v = 1; int get() { return v; } }` and
 * `class B { inherit A; int v = 2; }`, `B()->get()` is 2 under Pike 8.0.1116,
 * and the same holds for functions, constants and classes. So a member, those
 * that override it and those it overrides have one name between them. So do
 * several declarations of one scope: a prototype and its function, `variant`
 * functions, the branches of an `#if`.
 */

import type { Declaration, Scope } from "./symbolTable";
import type { Located } from "./crossFileDefinition";
import { isWrittenInFile } from "./query";
import { PATH_KINDS } from "./includedName";
import { liveSymbolTable } from "./liveSymbolTable";
import { isProgram, pathsInScope, programPaths, type SourceFile } from "./programPaths";
import { declarationsNamed, scopeDeclarationsNamed } from "./tableLookup";
import { isOwnToEachClass } from "./namesPikeCalls";
import { containsRange } from "./scope-helpers";
import {
  INHERIT_DEPTH_MAX, inheritedProgramScope, resolveInheritedProgram, type ResolutionContext, type ResolvedPrograms,
} from "./workspaceResolution";

export interface OverrideFamily {
  /** The target first, then the others. */
  declarations: Located[];
  /** A member of a library that one of them overrides. */
  library: Located | null;
  /** The programs they are inherited from, by `keyOf` each. */
  ancestors: ReadonlyMap<string, Program>;
  /** A program with more ancestors above each other than are followed. */
  tooDeep: Located | null;
}

/** A class or file, and the scope that holds its members. */
export interface Program { file: SourceFile; scope: Scope }

/** One text for one place: a declaration, or a whole file. */
export function keyOf({ uri, decl }: Located): string {
  const { line, character } = decl.nameRange.start;
  return decl.scopeId === -1 ? uri : `${uri}#${line}:${character}`;
}

/** The declarations of one name in one scope of one file. */
interface Group extends Program { declarations: Located[] }

interface Search {
  ctx: ResolutionContext;
  name: string;
  programs: ResolvedPrograms;
  /** Declarations that are one member, both ways. Bounded by the declarations of one name. */
  neighbours: Map<string, Located[]>;
  ancestorsOf: Map<string, Map<string, Program>>;
  tooDeep: Located | null;
}

export async function overrideFamily(
  ctx: ResolutionContext, target: Located, files: readonly SourceFile[], isLibrary: (uri: string) => boolean,
): Promise<OverrideFamily> {
  const search = searchFor(ctx, target.decl.name);
  const groups = files.flatMap(file => groupsNamed(file, target.decl));
  for (const group of groups) {
    const [first, ...others] = group.declarations;
    for (const other of others) connect(search, first, other);
    if (!isProgram(group.scope)) continue;
    const ancestors = new Map<string, Program>();
    const overridden = await overriddenBy(search, group, ancestors, 0);
    search.ancestorsOf.set(keyOf(first), ancestors);
    if (isOwnToEachClass(target.decl.name)) continue;
    for (const other of overridden) connect(search, first, other);
  }
  if (!isOwnToEachClass(target.decl.name)) await connectReplacedClasses(search, groups, files, isLibrary);
  return familyOf(target, search, isLibrary);
}

function searchFor(ctx: ResolutionContext, name: string): Search {
  return { ctx, name, programs: new Map(), neighbours: new Map(), ancestorsOf: new Map(), tooDeep: null };
}

function connect({ neighbours }: Search, a: Located, b: Located): void {
  neighbours.set(keyOf(a), [...neighbours.get(keyOf(a)) ?? [], b]);
  neighbours.set(keyOf(b), [...neighbours.get(keyOf(b)) ?? [], a]);
}

/**
 * Classes are virtual too: with `class Row` in Base and another one in Wide,
 * which inherits Base, `Row()->width` in Base's own code reads Wide's `width`
 * for a Wide. So the members of a class and of the one that replaces it are
 * one member, whether that declares or inherits it.
 */
async function connectReplacedClasses(
  search: Search, groups: readonly Group[], files: readonly SourceFile[], isLibrary: (uri: string) => boolean,
): Promise<void> {
  const seen = new Set<string>();
  for (const group of groups) {
    const owner = classOf(group);
    if (!owner || seen.has(keyOf(owner)) || !hasNamesake(files, owner.decl)) continue;
    const { declarations: classes } = await overrideFamily(search.ctx, owner, files, isLibrary);
    for (const located of classes) {
      seen.add(keyOf(located));
      const file = files.find(({ uri }) => uri === located.uri);
      const scope = file && inheritedProgramScope(file.table, located.decl);
      if (!file || !scope) continue;
      const own = membersNamed({ file, scope }, search.name);
      const members = own.length > 0 ? own : await overriddenBy(search, { file, scope }, new Map(), 0);
      for (const member of members) if (keyOf(member) !== keyOf(group.declarations[0])) connect(search, group.declarations[0], member);
    }
  }
}

/** Every program that one inherits, itself apart, by `keyOf` each. */
export async function ancestorsOf(ctx: ResolutionContext, program: Program): Promise<ReadonlyMap<string, Program>> {
  const ancestors = new Map<string, Program>();
  await overriddenBy(searchFor(ctx, ""), program, ancestors, 0);
  return ancestors;
}

/** The same key as the program has among the ancestors of another. */
export function programKey(program: Program): string {
  const owner = classOf(program);
  return owner ? keyOf(owner) : program.file.uri;
}

/** The class a scope is the body of. */
function classOf({ file, scope }: Program): Located | null {
  if (scope.kind !== "class") return null;
  const decl = file.table.declarations.find(({ kind, sourceUri, scopeId, range }) =>
    kind === "class" && sourceUri === undefined && scopeId === scope.parentId && containsRange(range, scope.range));
  return decl ? { uri: file.uri, decl } : null;
}

function hasNamesake(files: readonly SourceFile[], owner: Declaration): boolean {
  const classes = files.flatMap(({ table }) => declarationsNamed(table, owner.name).filter(({ kind, sourceUri }) =>
    kind === "class" && sourceUri === undefined));
  return classes.length > 1;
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
function groupsNamed(file: SourceFile, target: Declaration): Group[] {
  const groups = new Map<number, Group>();
  const isMacro = target.kind === "macro";
  for (const decl of declarationsNamed(file.table, target.name)) {
    const scope = file.table.scopeById.get(decl.scopeId);
    // A scope copied from an inherited class is in that class's own file.
    if (!scope || scope.sourceUri !== undefined || (decl.kind === "macro") !== isMacro) continue;
    if (PATH_KINDS.has(decl.kind)) continue;
    const located = { uri: isWrittenInFile(file.table, decl) ? file.uri : decl.sourceUri!, decl };
    const known = groups.get(scope.id);
    if (known) known.declarations.push(located);
    else groups.set(scope.id, { file, scope, declarations: [located] });
  }
  return [...groups.values()];
}

/** The program's own members of that name that a subclass gets. */
function membersNamed({ file: { table, uri }, scope }: Program, name: string): Located[] {
  return scopeDeclarationsNamed(table, scope, name)
    .filter(decl => decl.kind !== "macro" && !PATH_KINDS.has(decl.kind) && !decl.modifiers?.includes("private"))
    .map(decl => ({ uri: decl.sourceUri ?? uri, decl }));
}

/** The nearest declarations of the name in what a program inherits; `ancestors` collects the programs. */
async function overriddenBy(
  search: Search, { file, scope }: Program, ancestors: Map<string, Program>, depth: number,
): Promise<Located[]> {
  const { ctx, name, programs } = search;
  const found: Located[] = [];
  for (const path of pathsInScope(await programPaths(ctx, file, programs), scope.id)) {
    if (path.decl.kind !== "inherit") continue;
    const program = await resolveInheritedProgram(ctx, file, path, programs);
    if (!program || ancestors.has(keyOf(program))) continue;
    // Cut short, the answer would lack an override and look complete.
    if (depth >= INHERIT_DEPTH_MAX) { search.tooDeep = program; return found; }
    const table = await liveSymbolTable(ctx, program.uri);
    const inherited = table && inheritedProgramScope(table, program.decl);
    if (!table || !inherited) continue;
    const above: Program = { file: { table, uri: program.uri }, scope: inherited };
    ancestors.set(keyOf(program), above);
    const own = membersNamed(above, name);
    found.push(...own);
    // Further up still counts as an ancestor, whoever declares the name.
    const further = await overriddenBy(search, above, ancestors, depth + 1);
    if (own.length === 0) found.push(...further);
  }
  return found;
}

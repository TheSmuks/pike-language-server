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

import type { Declaration, Scope, SymbolTable } from "./symbolTable";
import type { Located } from "./crossFileDefinition";
import { isWrittenInFile } from "./query";
import { PATH_KINDS } from "./includedName";
import { liveSymbolTable } from "./liveSymbolTable";
import { pathsInScope, programPaths, type SourceFile } from "./programPaths";
import { declarationsNamed, scopeDeclarationsNamed } from "./tableLookup";
import {
  inheritedProgramScope, resolveInheritedProgram, type ResolutionContext, type ResolvedPrograms,
} from "./workspaceResolution";

/**
 * Names Pike calls itself: the LFUN list of 8.0.1116's program.h, what its C
 * code calls by name, and what later versions added. Each class has its own; a `create` does not override
 * the inherited one, which runs for `::create()` only.
 */
const CALLED_BY_PIKE: ReadonlySet<string> = new Set([
  "create", "destroy", "cast", "_destruct", "_sizeof", "_indices", "_values", "_is_type", "_sprintf", "_equal",
  "_m_delete", "_get_iterator", "_search", "_types", "_serialize", "_deserialize", "_size_object", "_random",
  "_sqrt", "_encode", "_decode", "__INIT", "__create__", "__hash",
  "_iterator_next", "_iterator_index", "_iterator_value",
]);

/** Inherits followed upwards from one class. */
const INHERIT_DEPTH_MAX = 10;

export interface OverrideFamily {
  /** The target first, then the others. */
  declarations: Located[];
  /** A member of a library that one of them overrides. */
  library: Located | null;
  /** The programs they are inherited from, `keyOf` each. */
  ancestors: ReadonlySet<string>;
}

/** Does Pike look this declaration up by its name? */
export function isCalledByPike(table: SymbolTable | null, uri: string, decl: Declaration): boolean {
  const scope = table?.scopeById.get(decl.scopeId);
  if (scope?.kind === "file" && decl.name === "main") return !uri.endsWith(".pmod");
  return isProgram(scope) && CALLED_BY_PIKE.has(decl.name);
}

/** One text for one place: a declaration, or a whole file. */
export function keyOf({ uri, decl }: Located): string {
  const { line, character } = decl.nameRange.start;
  return isFile(decl) ? uri : `${uri}#${line}:${character}`;
}

/** Does the declaration stand for a whole file? The name in an `add_constant("name", …)` is in no scope either. */
export function isFile(decl: Declaration): boolean {
  return decl.scopeId === -1 && decl.kind === "class";
}

/** The declarations of one name in one scope of one file. */
interface Group { file: SourceFile; scope: Scope; declarations: Located[] }

export async function overrideFamily(
  ctx: ResolutionContext, target: Located, files: readonly SourceFile[], isLibrary: (uri: string) => boolean,
): Promise<OverrideFamily> {
  const programs: ResolvedPrograms = new Map();
  // Bounded by the declarations of one name.
  const neighbours = new Map<string, Located[]>();
  const ancestorsOf = new Map<string, Set<string>>();
  const connect = (a: Located, b: Located): void => {
    neighbours.set(keyOf(a), [...neighbours.get(keyOf(a)) ?? [], b]);
    neighbours.set(keyOf(b), [...neighbours.get(keyOf(b)) ?? [], a]);
  };
  for (const group of files.flatMap(file => groupsNamed(file, target.decl))) {
    const [first, ...others] = group.declarations;
    for (const other of others) connect(first, other);
    if (!isProgram(group.scope)) continue;
    const ancestors = new Set<string>();
    const overridden = await overriddenBy(ctx, group.file, group.scope, target.decl.name, programs, ancestors, 0);
    ancestorsOf.set(keyOf(first), ancestors);
    if (CALLED_BY_PIKE.has(target.decl.name)) continue;
    for (const other of overridden) connect(first, other);
  }
  return familyOf(target, neighbours, ancestorsOf, isLibrary);
}

function familyOf(
  target: Located, neighbours: Map<string, Located[]>, ancestorsOf: Map<string, Set<string>>,
  isLibrary: (uri: string) => boolean,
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
  const ancestors = new Set([...members.keys()].flatMap(key => [...ancestorsOf.get(key) ?? []]));
  return { declarations: [...members.values()], library, ancestors };
}

function isProgram(scope: Scope | undefined): boolean {
  return scope?.kind === "class" || scope?.kind === "file";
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

/** The nearest declarations of `name` in what a program inherits; `ancestors` collects the programs. */
async function overriddenBy(
  ctx: ResolutionContext, file: SourceFile, scope: Scope, name: string,
  programs: ResolvedPrograms, ancestors: Set<string>, depth: number,
): Promise<Located[]> {
  if (depth > INHERIT_DEPTH_MAX) return [];
  const found: Located[] = [];
  for (const path of pathsInScope(await programPaths(ctx, file, programs), scope.id)) {
    if (path.decl.kind !== "inherit") continue;
    const program = await resolveInheritedProgram(ctx, file, path, programs);
    if (!program || ancestors.has(keyOf(program))) continue;
    ancestors.add(keyOf(program));
    const table = await liveSymbolTable(ctx, program.uri);
    const inherited = table && inheritedProgramScope(table, program.decl);
    if (!table || !inherited) continue;
    const above = { table, uri: program.uri };
    const own = scopeDeclarationsNamed(table, inherited, name)
      .filter(decl => decl.kind !== "macro" && !PATH_KINDS.has(decl.kind) && !decl.modifiers?.includes("private"));
    found.push(...own.map(decl => ({ uri: decl.sourceUri ?? program.uri, decl })));
    // Further up still counts as an ancestor, whoever declares the name.
    const further = await overriddenBy(ctx, above, inherited, name, programs, ancestors, depth + 1);
    if (own.length === 0) found.push(...further);
  }
  return found;
}

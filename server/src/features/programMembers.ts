/**
 * Every member `->` and `.` reach on a program, by the rules that find one of
 * them: `memberOf` in nameBinding.ts. What Go to Definition finds is here.
 */

import type { Declaration, Scope, SymbolTable } from "./symbolTable";
import { includedHeaders, PATH_KINDS } from "./includedName";
import { liveSymbolTable } from "./liveSymbolTable";
import { subModuleNames } from "./moduleResolverInternal";
import { libraryPathOf } from "./libraryPath";
import { entityOf, programScope, type Entity } from "./nameBinding";
import { isWrittenInFile } from "./query";
import { pathsInScope, programPaths, type ProgramPath } from "./programPaths";
import {
  INHERIT_DEPTH_MAX, inheritedProgramScope, isInheritable, resolveInheritedProgram,
  type ResolutionContext, type ResolvedPrograms,
} from "./workspaceResolution";

/** A member and the table it is declared in, or a module that is a file of its own. */
export type Member =
  | { kind: "declaration"; name: string; decl: Declaration; table: SymbolTable }
  | { kind: "module"; name: string };

export interface ProgramMembers {
  /** What `->` and `.` reach. */
  members: Member[];
  /** Names of its own that they do not reach, which hide inherited ones. */
  hidden: string[];
  /** Paths of the library programs it inherits, whose C code can add members. */
  libraries: string[];
}

interface Program { table: SymbolTable; uri: string; scope: Scope }

/** What a walk over a program and its inherits has collected. */
interface Walk {
  ctx: ResolutionContext;
  programs: ResolvedPrograms;
  seen: Set<string>;
  /** Hidden ones included: a program's own protected `x` hides an inherited `x`. */
  members: Map<string, { decl: Declaration; table: SymbolTable }>;
  libraries: Set<string>;
}

export async function membersOf(ctx: ResolutionContext, entity: Entity): Promise<ProgramMembers> {
  const walk: Walk = { ctx, programs: new Map(), seen: new Set(), members: new Map(), libraries: new Set() };
  const program = await programScope(ctx, entity);
  if (program) await collectProgram(walk, program, 0, libraryPathOf(ctx, entity) !== null);

  const members = new Map<string, Member>();
  const hidden: string[] = [];
  for (const [name, { decl, table }] of walk.members) {
    if (isIndexable(decl)) members.set(name, { kind: "declaration", name, decl, table });
    else hidden.push(name);
  }
  for (const name of entity.kind === "file" ? await subModuleNames(entity.uri) : []) {
    if (!members.has(name)) members.set(name, { kind: "module", name });
  }
  return { members: [...members.values()], hidden, libraries: [...walk.libraries] };
}

async function collectProgram(walk: Walk, program: Program, depth: number, isLibrary: boolean): Promise<void> {
  const { table, uri, scope } = program;
  const key = `${uri}#${scope.id}`;
  if (depth > INHERIT_DEPTH_MAX || walk.seen.has(key)) return;
  walk.seen.add(key);

  const isInherited = depth > 0;
  collectScope(walk, table, scope, isInherited);
  if (scope.kind === "file") {
    for await (const header of includedHeaders(walk.ctx, table, uri)) {
      const top = header.table.scopes.find(s => s.kind === "file");
      if (top) collectScope(walk, header.table, top, isInherited);
    }
  }
  const paths = pathsInScope(await programPaths(walk.ctx, { table, uri }, walk.programs), scope.id);
  for (const path of paths) {
    if (path.decl.kind !== "inherit") continue;
    const target = await resolveInheritedProgram(walk.ctx, { table, uri }, path, walk.programs);
    // A library program answers for what it inherits itself.
    const library = isLibrary ? null : await inheritedLibrary(walk.ctx, path, target);
    if (library !== null) walk.libraries.add(library);
    const inherited = target && await liveSymbolTable(walk.ctx, target.uri);
    const body = inherited && inheritedProgramScope(inherited, target.decl);
    if (!body) continue;
    const next: Program = { table: inherited, uri: target.uri, scope: body };
    await collectProgram(walk, next, depth + 1, isLibrary || library !== null);
  }
}

/** The library path of an inherited program; of one no source declares, the path as written. */
async function inheritedLibrary(
  ctx: ResolutionContext, { decl }: ProgramPath, target: { uri: string; decl: Declaration } | null,
): Promise<string | null> {
  if (!target) return /^\w/.test(decl.name) ? decl.name : null;
  const entity = await entityOf(ctx, target.uri, target.decl);
  return entity && libraryPathOf(ctx, entity);
}

function collectScope({ members }: Walk, table: SymbolTable, scope: Scope, isInherited: boolean): void {
  for (const id of scope.declarations) {
    const decl = table.declById.get(id);
    // Copies of a header's or an inherited class's declarations are in some
    // tables, without their modifiers. The walk reads those programs itself.
    if (!decl || !isWrittenInFile(table, decl)) continue;
    if (PATH_KINDS.has(decl.kind) || decl.kind === "macro") continue;
    if (isInherited && !isInheritable(decl)) continue;
    const known = members.get(decl.name);
    // A prototype stands for the function an inherit defines.
    if (!known || (known.decl.isPrototype && !decl.isPrototype)) members.set(decl.name, { decl, table });
  }
}

/**
 * Whether a member can be reached through `->` or `.`.
 *
 * Oracle (pike 8.0.1116, real .pike/.pmod programs — `pike -e` cannot express
 * these, they need class bodies): the indexing operators never expose a
 * protected or private member, in ANY context. Not from outside the class,
 * and not from inside it either:
 *
 *   - `this->prot()` inside a method of the declaring class throws
 *     "Attempt to call the NULL-value" — `this->prot` is 0, not the function.
 *   - `o->prot()` where `o` is another instance of the same class, called
 *     from a method of that class, fails identically.
 *   - `indices(this)` inside the declaring class lists the public members
 *     only; `prot` and `priv` are absent.
 *   - Inherited protected is no different: `this->prot()` in a subclass whose
 *     base declares it is also NULL, even though the bare call `prot()` works.
 *   - For `.` it is a compile error rather than a runtime 0, including
 *     self-reference: `M.prot` inside M.pmod is "Index 'prot' not present in
 *     module M", and `C.PK` for a protected constant fails in the very file
 *     that declares C.
 *
 * Lexical reach is the separate rule that does vary by position — a bare
 * `prot()` works inside the declaring class and in a subclass — but that path
 * is scope completion, not member access, and does not come through here.
 * `static` is Pike's legacy spelling of protected.
 */
function isIndexable({ modifiers }: Declaration): boolean {
  return !modifiers?.some(modifier => modifier === "private" || modifier === "protected" || modifier === "static");
}

/**
 * Every member `->` and `.` reach on a program, by the rules that find one of
 * them: `memberOf` in nameBinding.ts. What Go to Definition finds is here.
 */

import type { Declaration, Scope, SymbolTable } from "./symbolTable";
import { includedHeaders, PATH_KINDS } from "./includedName";
import { liveSymbolTable } from "./liveSymbolTable";
import { isIndexable } from "./memberVisibility";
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
  for (const name of entity.kind === "file" ? await ctx.resolver.subModuleNames(entity.uri) : []) {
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
  for (const header of await includedHeaders(walk.ctx, table, uri)) {
    const top = header.scopeId === scope.id ? header.table.scopes.find(s => s.kind === "file") : undefined;
    if (top) collectScope(walk, header.table, top, isInherited);
  }
  const paths = pathsInScope(await programPaths(walk.ctx, { table, uri }), scope.id);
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
    // The walk reads the original declarations in headers and inherited classes.
    if (!decl || !isWrittenInFile(table, decl)) continue;
    if (PATH_KINDS.has(decl.kind) || decl.kind === "macro") continue;
    if (isInherited && !isInheritable(decl)) continue;
    const known = members.get(decl.name);
    // A prototype stands for the function an inherit defines.
    if (!known || (known.decl.isPrototype && !decl.isPrototype)) members.set(decl.name, { decl, table });
  }
}

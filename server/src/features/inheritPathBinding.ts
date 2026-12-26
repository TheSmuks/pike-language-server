/**
 * The names an inherit or import path may start with before the module path is
 * asked.
 *
 * Pike binds the first name of `inherit Path.Klass;` like any other name where
 * it is written: for each scope from the inside out its own classes, then what
 * it inherits, then what it imports (the last one first), and only then a
 * module on the module path. Only what is written above counts. Checked
 * against Pike 8.0.1116: with Thing.pike on the module path,
 * `import Some.Path; inherit Thing;` inherits Some.pmod/Path.pmod/Thing.pike
 * and `inherit Thing; import Some.Path;` the other one; with
 * `import FileLib; import DirLib;` and a `Base` in both, DirLib's; and with
 * `import Mod; inherit "lib.pike";`, lib.pike's `Frame` in either order.
 */

import type { DeclKind, Reference, Scope } from "./symbolTable";
import { qualifiedPath, searchPaths, type ResolutionContext, type ResolvedPrograms } from "./workspaceResolution";
import type { Target } from "./inheritedClassTarget";
import { entityOf, followPath, targetOf } from "./nameBinding";
import { findInIncludes } from "./includedName";
import { scopeDeclarationsNamed } from "./tableLookup";
import { inheritMatchesQualifier } from "./scopeQualifier";
import { pathsInScope, programPaths, scopeChain, type ProgramPath, type SourceFile } from "./programPaths";

/** `Frame`, `parent::Frame`, `Path.Klass`: an optional qualifier, a name, more names. */
const PATH = /^(?:(\w*)::)?(\w+)((?:\.\w+)*)$/;

/**
 * What an inherit can name. `constant Alias = Klass; inherit Alias;` inherits
 * Klass; the target is the constant, which `resolveInheritedProgram` follows.
 */
const PROGRAM_KINDS: ReadonlySet<DeclKind> = new Set<DeclKind>(["class", "constant", "typedef"]);

/**
 * The target of a path whose first name the program itself declares, inherits
 * or imports, or null when the module path has to answer.
 *
 * `inherit "lib.pike"; inherit Frame;` and, with the parent named,
 * `inherit "lib.pike" : parent; class Frame { inherit parent::Frame; }`.
 */
export async function bindPathHead(
  ctx: ResolutionContext, file: SourceFile, path: ProgramPath, programs: ResolvedPrograms,
): Promise<Target | null> {
  const parts = PATH.exec(path.decl.name);
  if (!parts) return null;
  const [, qualifier, head, tail] = parts;
  const rest = tail === "" ? [] : tail.slice(1).split(".");
  const found = await bindHead(ctx, file, path, programs, qualifier, head);
  if (!found) return null;
  if (rest.length === 0) {
    // A directory is a module, which can be imported but not inherited.
    return found.uri.endsWith("/") && path.decl.kind === "inherit" ? null : found;
  }
  const entity = await followPath(ctx, await entityOf(ctx, found.uri, found.decl), rest, programs);
  return entity ? targetOf(entity, rest[rest.length - 1]) : null;
}

/** The first name of the path. A directory an import holds has a URI ending in "/". */
async function bindHead(
  ctx: ResolutionContext, file: SourceFile, path: ProgramPath, programs: ResolvedPrograms,
  qualifier: string | undefined, head: string,
): Promise<Target | null> {
  const above = (await programPaths(ctx, file)).filter(other => other.order < path.order);
  const ref: Reference = {
    name: head, loc: path.decl.nameRange.start, kind: "identifier", resolvesTo: null, confidence: "low",
  };
  for (const scope of scopeChain(file.table, path.scopeId)) {
    const isOwnNamed = qualifier === undefined || (qualifier === "global" && scope.kind === "file");
    const own = isOwnNamed ? await ownProgram(ctx, file, scope, head) : null;
    if (own) return own;
    const paths = pathsInScope(above, scope.id).filter(({ decl }) =>
      qualifier === undefined || inheritMatchesQualifier(decl, qualifier) || (isOwnNamed && decl.kind === "inherit"));
    const found = await searchPaths(ctx, ref, file, paths, programs, new Set(), 0);
    if (found && PROGRAM_KINDS.has(found.decl.kind)) return found;
  }
  // `inherit low::Frame;`, where only a program inherited above has the inherit called `low`.
  const named = qualifier ? await qualifiedPath(ctx, file, path.scopeId, qualifier, programs) : null;
  const found = named && await searchPaths(ctx, ref, named.file, [named.path], programs, new Set(), 0);
  return found && PROGRAM_KINDS.has(found.decl.kind) ? found : null;
}

/** A program called `name` that a scope declares itself or gets from a header. */
async function ownProgram(
  ctx: ResolutionContext, file: SourceFile, scope: Scope, name: string,
): Promise<Target | null> {
  const own = scopeDeclarationsNamed(file.table, scope, name).find(decl => PROGRAM_KINDS.has(decl.kind));
  if (own) return { uri: own.sourceUri ?? file.uri, decl: own };
  const included = await findInIncludes(ctx, file.table, file.uri, name, [scope]);
  return included && PROGRAM_KINDS.has(included.decl.kind) ? included : null;
}

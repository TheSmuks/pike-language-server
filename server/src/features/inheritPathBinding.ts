/**
 * The names an inherit path may start with before the module path is asked.
 *
 * Pike binds the first name of `inherit Path.Klass;` like any other name where
 * it is written: a class in scope, then what the program inherits, then what
 * it imports (the last import first), and only then a module on the module
 * path. Checked against Pike 8.0.1116: with Thing.pike beside the file,
 * `import Some.Path; inherit Thing;` inherits Some.pmod/Path.pmod/Thing.pike;
 * with `import FileLib; import DirLib;` and a `Base` in both, DirLib's; and
 * with `import Mod; inherit "lib.pike";`, lib.pike's `Frame` in either order.
 *
 * An import gives the members of the module file and the files of the module
 * directory. `import "lib";` names a directory beside the importing file.
 */

import type { Declaration, Reference, SymbolTable } from "./symbolTable";
import {
  resolveUnresolvedReference, type ResolutionContext, type ResolvedPrograms,
} from "./workspaceResolution";
import { synthesizeFileClassDecl, type Target } from "./inheritedClassTarget";
import { entityOf, memberOf, targetOf } from "./nameBinding";
import { pathDeclarations } from "./tableLookup";
import { resolveSubModule } from "./moduleResolverInternal";
import { uriToPath } from "../util/uri";

/** `Frame`, `parent::Frame`, `Path.Klass`: an optional qualifier, a name, more names. */
const INHERIT_PATH = /^(?:(\w*)::)?(\w+)((?:\.\w+)*)$/;

/**
 * The file or directory beside the module an import names that is called
 * `name`: `import DirLib;` gives DirLib.pmod/Base.pike as `Base`. A header's
 * import resolves from the header.
 */
async function importedSubmodule(
  ctx: ResolutionContext, decl: Declaration, uri: string, name: string,
): Promise<string | null> {
  if (decl.kind !== "import") return null;
  const module = await ctx.resolver.resolveImport(decl.name, uriToPath(decl.sourceUri ?? uri));
  return module ? await resolveSubModule(module.uri, name) : null;
}

/** A program file an import makes visible as `name`. */
export async function importedFileProgram(
  ctx: ResolutionContext, decl: Declaration, uri: string, name: string,
): Promise<Target | null> {
  const submodule = await importedSubmodule(ctx, decl, uri, name);
  // A directory is a module to index further, not a program to open.
  if (!submodule || submodule.endsWith("/")) return null;
  return synthesizeFileClassDecl(name, submodule);
}

/**
 * The target of an inherit whose path starts with a name the program itself
 * inherits or imports, or null when the module path has to answer.
 *
 * `inherit "lib.pike"; inherit Frame;` and, with the parent named,
 * `inherit "lib.pike" : parent; class Frame { inherit parent::Frame; }`.
 */
export async function bindThroughProgram(
  ctx: ResolutionContext,
  table: SymbolTable,
  decl: Declaration,
  uri: string,
  programs: ResolvedPrograms,
): Promise<Target | null> {
  const path = INHERIT_PATH.exec(decl.name);
  if (!path) return null;
  const [, qualifier, head, tail] = path;
  const rest = tail === "" ? [] : tail.slice(1).split(".");
  const found = await bindHead(ctx, table, decl, uri, programs, qualifier, head);
  if (!found) return null;
  if (rest.length === 0) return found.uri.endsWith("/") ? null : found;
  let entity = await entityOf(ctx, found.uri, found.decl);
  for (const segment of rest) {
    if (!entity) return null;
    entity = await memberOf(ctx, entity, segment);
  }
  return entity ? targetOf(entity, rest[rest.length - 1]) : null;
}

/**
 * The first name of the path: a class the program inherits or imports, else a
 * directory an import holds, which comes back as a target whose URI ends in "/".
 */
async function bindHead(
  ctx: ResolutionContext,
  table: SymbolTable,
  decl: Declaration,
  uri: string,
  programs: ResolvedPrograms,
  qualifier: string | undefined,
  head: string,
): Promise<Target | null> {
  if (qualifier === "global") {
    const own = table.declarations.find(d =>
      d.kind === "class" && d.name === head && table.scopeById.get(d.scopeId)?.kind === "file");
    if (own) return { uri: own.sourceUri ?? uri, decl: own };
  }
  const ref: Reference = {
    name: head,
    loc: decl.nameRange.start,
    kind: qualifier === undefined ? "inherit_ref" : "scope_access",
    resolvesTo: null,
    confidence: "low",
    ...(qualifier === undefined ? {} : { scopeQualifier: qualifier }),
  };
  const found = await resolveUnresolvedReference(ctx, ref, table, uri, programs);
  if (found?.decl.kind === "class") return found;
  if (qualifier !== undefined) return null;
  // Last import first, as Pike searches them.
  for (const candidate of [...pathDeclarations(table)].reverse()) {
    const submodule = await importedSubmodule(ctx, candidate, uri, head);
    if (submodule?.endsWith("/")) return synthesizeFileClassDecl(head, submodule);
  }
  return null;
}

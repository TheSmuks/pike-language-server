/**
 * Go-to targets that pass through an inherit or an import.
 *
 * Split out of navigationGoTo.ts to keep both files under the 500-line limit.
 */

import type { Location as LspLocation } from "vscode-languageserver/node";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { NavigationContext } from "./navigationHandler";
import type { Declaration, Reference, SymbolTable } from "./symbolTable";
import { referencesAt } from "./tableLookup";
import { declToLspLocation } from "./navigationLocation";
import { crossFileTarget } from "./crossFileDefinition";
import { bindName, placeOfReference, targetOf } from "./nameBinding";
import { normalizeUri, uriToPath } from "../util/uri";

type Position = { line: number; character: number };

/** Kinds written as a bare name. `Klass::member` is an `inherit_ref`. */
const BARE_KINDS: ReadonlySet<Reference["kind"]> = new Set(["identifier", "call", "type_ref"]);

/** Files listed for one directory module; a module with more is cut off here. */
const MODULE_FILES_MAX = 50;

/** Levels of directory modules looked through for one that has files. */
const MODULE_DEPTH_MAX = 8;

const FILE_TOP = { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } };

function covers(decl: Declaration, { line, character }: Position): boolean {
  const { start, end } = decl.nameRange;
  return start.line === line && end.line === line && character >= start.character && character < end.character;
}

/**
 * A bare name that the file's table bound to an inherit or import: answer what
 * that names, not its line.
 *
 * `inherit Klass;` makes `Klass::` a qualifier and declares no identifier, so
 * in `class Mine { inherit Klass; Klass other = Klass(); }` both later names
 * are the class the inherit names (Pike 8.0.1116 compiles it and reports
 * `Undefined identifier File.` for `File.x` after `inherit Stdio.File;`). A
 * renamed inherit declares its new name only, and for `::` only: after
 * `import X; inherit Y : y;` a bare `Y` is still X's class and a bare `y` is
 * undefined. An import declares nothing either: the `Stdio` of `Stdio.File` is
 * the module.
 *
 * So the name binds as if the path were not there, and a later import counts:
 * after `import X; inherit Y; import Z;`, a `Y` below that is Z's.
 */
export async function followInheritName(
  ctx: NavigationContext,
  table: SymbolTable,
  decl: Declaration,
  params: { textDocument: { uri: string }; position: Position },
): Promise<LspLocation | LspLocation[] | null> {
  if (decl.kind !== "inherit" && decl.kind !== "import") return null;
  if (covers(decl, params.position)) return null;
  const { line, character } = params.position;
  const ref = referencesAt(table, line, character).find(({ kind }) => BARE_KINDS.has(kind));
  if (!ref) return null;
  const resolution = ctx.index.resolutionCtx();
  const place = placeOfReference(table, normalizeUri(params.textDocument.uri), ref);
  const entity = await bindName(resolution, place, ref.name);
  const bound = entity && targetOf(entity, ref.name);
  if (bound) return declToLspLocation(bound.uri, bound.decl);
  const { start } = decl.nameRange;
  const target = await crossFileTarget(
    resolution, normalizeUri(decl.sourceUri ?? params.textDocument.uri), start.line, start.character);
  return target && await targetLocations(target);
}

/** A target as the editor opens it: a directory module is the files in it. */
export async function targetLocations(
  target: { uri: string; decl: Declaration },
): Promise<LspLocation | LspLocation[] | null> {
  return target.uri.endsWith("/")
    ? await directoryModuleLocations(target.uri) : declToLspLocation(target.uri, target.decl);
}

/**
 * The files of a directory module without a module.pmod to open: `import Some.Deep.More;` with More.pmod/Bag.pmod and
 * More.pmod/Leaf.pike answers both, and the editor lists them. When it holds
 * nothing but directories of that kind, as `Some` may, theirs are listed.
 */
async function directoryModuleLocations(moduleUri: string): Promise<LspLocation[] | null> {
  let directories = [uriToPath(moduleUri)];
  // The nearest level that has files answers.
  for (let depth = 0; depth < MODULE_DEPTH_MAX && directories.length > 0; depth++) {
    const files: string[] = [];
    const nested: string[] = [];
    for (const path of (await Promise.all(directories.map(modulesIn))).flat()) {
      const file = await moduleFile(path);
      if (file) files.push(file);
      else nested.push(path);
    }
    if (files.length > 0) {
      return files.slice(0, MODULE_FILES_MAX).map(file => ({ uri: pathToFileURL(file).href, range: FILE_TOP }));
    }
    directories = nested.slice(0, MODULE_FILES_MAX);
  }
  return null;
}

/** The entries of a module directory that are modules themselves. */
async function modulesIn(directory: string): Promise<string[]> {
  const names = (await readdir(directory)).filter(name => /\.(pike|pmod)$/.test(name)).sort();
  return names.slice(0, MODULE_FILES_MAX).map(name => join(directory, name));
}

/** The file to open for one entry of a module directory: itself, or its module.pmod. */
async function moduleFile(path: string): Promise<string | null> {
  const entry = await stat(path);
  if (!entry.isDirectory()) return path;
  const inner = join(path, "module.pmod");
  try {
    return (await stat(inner)).isFile() ? inner : null;
  } catch {
    // A nested directory module without a module.pmod has no file of its own.
    return null;
  }
}

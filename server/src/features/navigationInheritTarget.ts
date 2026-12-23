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
import { normalizeUri, uriToPath } from "../util/uri";

type Position = { line: number; character: number };

/** Kinds written as a bare name. `Klass::member` is an `inherit_ref`. */
const BARE_KINDS: ReadonlySet<Reference["kind"]> = new Set(["identifier", "call", "type_ref"]);

/** Files listed for one directory module; a module with more is cut off here. */
const MODULE_FILES_MAX = 50;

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
 * renamed inherit keeps its own line: the alias is declared there. An import
 * declares nothing either: the `Stdio` of `Stdio.File` is the module.
 */
export async function followInheritName(
  ctx: NavigationContext,
  table: SymbolTable,
  decl: Declaration,
  params: { textDocument: { uri: string }; position: Position },
): Promise<LspLocation | LspLocation[] | null> {
  if (decl.kind !== "inherit" && decl.kind !== "import") return null;
  if (decl.alias !== undefined) return null;
  if (covers(decl, params.position)) return null;
  const { line, character } = params.position;
  const isBare = referencesAt(table, line, character).some(ref => BARE_KINDS.has(ref.kind));
  if (!isBare) return null;
  const { start } = decl.nameRange;
  const target = await crossFileTarget(
    ctx.index.resolutionCtx(), normalizeUri(decl.sourceUri ?? params.textDocument.uri), start.line, start.character);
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
 * More.pmod/Leaf.pike answers both, and the editor lists them.
 */
async function directoryModuleLocations(moduleUri: string): Promise<LspLocation[] | null> {
  const directory = uriToPath(moduleUri);
  const names = (await readdir(directory)).filter(name => /\.(pike|pmod)$/.test(name)).sort();
  const locations: LspLocation[] = [];
  for (const name of names.slice(0, MODULE_FILES_MAX)) {
    const file = await moduleFile(join(directory, name));
    if (file) locations.push({ uri: pathToFileURL(file).href, range: FILE_TOP });
  }
  return locations.length > 0 ? locations : null;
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

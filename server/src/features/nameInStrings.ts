/**
 * Names in strings: a member that `map(items, "cost")` calls has no use the
 * symbol tables know.
 *
 * What a string means is decided when the program runs, so a string never
 * counts as a use. It is a doubt where it can name the member:
 * - `x["cost"]`, unless `x` is known to be something else (`occurrences.ts`);
 * - the argument of a function that indexes with it, in any file: one of Pike,
 *   or one of the workspace (`passedNames.ts`);
 * - alone in a string, in a file that has the program that declares it;
 * - as a word of a longer string, in such a file that compiles or resolves
 *   strings: `compile_string("int g() { return helper(); }")`.
 *
 * A string that is kept first, as in `string key = "cost";`, is seen only in
 * such a file too. Asking for every `"name"` of the workspace would refuse a
 * third of the members of Roxen 6.1.
 */

import type { Location } from "./symbolTable";
import type { ResolutionContext, ResolvedPrograms } from "./workspaceResolution";
import type { Located } from "./crossFileDefinition";
import type { ExpressionTyper } from "./expressionType";
import { hasWord } from "./identifierText";
import { includedHeaders } from "./includedName";
import { liveSymbolTable } from "./liveSymbolTable";
import { INDEXERS, type PassedNames } from "./passedNames";
import { programPaths, type SourceFile } from "./programPaths";
import { resolveInheritedProgram } from "./workspaceResolution";
import { uriToPath } from "../util/uri";

/** What makes code or a path of a string. */
const READS_CODE = /\b(?:compile_string|compile|resolv|cpp)\s*\(/;
/** Files followed from one file. Past it the file counts as one that has the program. */
const FILES_MAX = 500;

export interface StringSearch {
  ctx: ResolutionContext;
  typer: ExpressionTyper;
  name: string;
  declarations: readonly Located[];
  passed: PassedNames;
}

/** The strings of a file that can name one of the declarations, apart from `x["name"]`. */
export async function namesInStrings(search: StringSearch, file: SourceFile): Promise<Location[]> {
  const { typer, name, passed } = search;
  const source = await typer.sources.sourceOf(file.uri);
  if (!source) return [];
  const readsCode = source.hasCode(READS_CODE);
  const strings = source.stringsWith(name).filter(({ isWhole, isIndex }) => isWhole ? !isIndex : readsCode);
  if (strings.length === 0) return [];
  const isNear = await hasProgram(search, file, source.text);
  const found: Location[] = [];
  for (const { at, isWhole } of strings) {
    const call = isWhole && !isNear ? source.argumentAt(at, name.length) : null;
    const isLookedUp = isWhole && INDEXERS.has(source.callsAround(at)[0]?.name ?? "") || (call !== null && await passed.areLookedUpBy(file, call));
    if (isNear || isLookedUp) found.push(at);
  }
  return found;
}

/** Does the file declare, inherit, import or include one of the programs, or does its text name the file of one? */
export async function hasProgram(
  { ctx, declarations }: Pick<StringSearch, "ctx" | "declarations">, file: SourceFile, text = "",
): Promise<boolean> {
  const wanted = new Set(declarations.map(({ uri }) => uri));
  if (wanted.has(file.uri)) return true;
  if ([...wanted].some(uri => hasWord(text, programFileName(uri)))) return true;
  const programs: ResolvedPrograms = new Map();
  const found = new Set([file.uri]);
  // A Set iterates over what is added on the way, and holds each file once.
  for (const uri of found) {
    if (found.size > FILES_MAX) return true;
    const table = uri === file.uri ? file.table : await liveSymbolTable(ctx, uri);
    if (!table) continue;
    for (const header of await includedHeaders(ctx, table, uri)) found.add(header.uri);
    for (const path of await programPaths(ctx, { table, uri })) {
      const program = path.decl.kind === "inherit" ? await resolveInheritedProgram(ctx, { table, uri }, path, programs) : null;
      if (program) found.add(program.uri);
      if (path.decl.kind === "import" && [...wanted].some(each => path.decl.name.split(".").pop() === programFileName(each))) return true;
    }
    if ([...wanted].some(each => found.has(each))) return true;
  }
  return false;
}

/** How code names a file: `Shapes` for Shapes.pmod, Shapes.pike and Shapes.pmod/module.pmod. */
export function programFileName(uri: string): string {
  const parts = uriToPath(uri).split("/");
  const last = parts.pop() ?? "";
  return (/^module\.p(?:mod|ike)$/.test(last) ? parts.pop() ?? "" : last).replace(/\.\w+$/, "");
}

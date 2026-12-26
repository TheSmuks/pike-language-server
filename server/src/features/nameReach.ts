/**
 * The files whose text can name a declaration.
 *
 * A local, a parameter and a private member are used in their own file and
 * never as `x->name`: for `private int p = 4;` even `this->p` is 0 under Pike
 * 8.0.1116. But `#include` is textual. The own file is all the text around it:
 * the headers it includes, and for a declaration in a header the files that
 * include that.
 *
 * What a header's macro reads is decided where it is used. With
 * `#define REPORT(msg) write("%s %d\n", msg, id)` in a header, `REPORT("x")`
 * in a function reads the `id` of that function.
 */

import type { Declaration, Reference, Scope } from "./symbolTable";
import type { ResolutionContext } from "./workspaceResolution";
import type { Located } from "./crossFileDefinition";
import { PATH_KINDS, includedHeaders } from "./includedName";
import { indexedSymbolTable } from "./liveSymbolTable";
import { placeOfReference, type Place } from "./nameBinding";
import { isProgram, type SourceFile } from "./programPaths";
import { holds } from "./scope-helpers";
import { declarationsNamed, pathDeclarations, referencesNamed } from "./tableLookup";

export interface NameReach {
  files: SourceFile[];
  /** Only bare names can mean it, never `x->name`. */
  isOwnText: boolean;
}

export function isHeader(uri: string): boolean {
  return !/\.(?:pike|pmod)$/.test(uri);
}

export async function reachOf(
  ctx: ResolutionContext, files: readonly SourceFile[], declarations: readonly Located[],
): Promise<NameReach> {
  const homes = files.filter(({ uri }) => declarations.some(located => located.uri === uri));
  const isOwnText = declarations.every(located => isPrivate(homes, located));
  const reached = new Map((isOwnText ? homes : files).map(file => [file.uri, file]));
  // Those of a library too: Roxen's own headers have macros that read `id`.
  for (const home of homes) await addHeaders(ctx, home, reached);
  if (!isOwnText) return { files: [...reached.values()], isOwnText };
  for (const file of files) {
    if (reached.has(file.uri)) continue;
    // Two headers of one program: neither says so, only what includes both.
    const isBeside = isHeader(file.uri) && homes.some(home => isHeader(home.uri));
    if (isBeside || await includesOneOf(ctx, file, homes)) reached.set(file.uri, file);
  }
  return { files: [...reached.values()], isOwnText };
}

/** Can the declaration be used by its bare name only? */
function isPrivate(files: readonly SourceFile[], located: Located): boolean {
  const scope = scopeOf(files, located);
  return scope !== undefined && (!isProgram(scope) || located.decl.modifiers?.includes("private") === true);
}

function scopeOf(files: readonly SourceFile[], { uri, decl }: Located): Scope | undefined {
  // The name of an inherit is the program's, and private or not nobody else sees it.
  if (decl.scopeId === -1 || PATH_KINDS.has(decl.kind)) return undefined;
  return files.find(file => file.uri === uri)?.table.scopeById.get(decl.scopeId);
}

async function addHeaders(ctx: ResolutionContext, file: SourceFile, reached: Map<string, SourceFile>): Promise<void> {
  for (const { uri } of await includedHeaders(ctx, file.table, file.uri)) {
    // The whole table: an outline does not have what stands in a function.
    const table = reached.has(uri) ? null : await indexedSymbolTable(ctx, uri);
    if (table) reached.set(uri, { table, uri });
  }
}

async function includesOneOf(ctx: ResolutionContext, file: SourceFile, homes: readonly SourceFile[]): Promise<boolean> {
  if (!pathDeclarations(file.table).some(decl => decl.kind === "include")) return false;
  for (const { uri } of await includedHeaders(ctx, file.table, file.uri)) {
    if (homes.some(home => home.uri === uri)) return true;
  }
  return false;
}

/**
 * Is one of the macros that hold these references used where the local or
 * parameter is visible? For a member always: its scope is the program.
 */
export function isMacroUsedAround(files: readonly SourceFile[], declarations: readonly Located[], reads: readonly MacroRead[]): boolean {
  const scopes = declarations.map(located => ({ uri: located.uri, scope: scopeOf(files, located) }));
  if (scopes.some(({ scope }) => !scope || isProgram(scope))) return true;
  return usesOfMacros(files, reads).some(({ file, ref }) =>
    scopes.some(({ uri, scope }) => uri === file.uri && scope !== undefined && holds(scope.range, ref.loc)));
}

/** Where the macros that hold these references are used, also from within another macro. */
function usesOfMacros(files: readonly SourceFile[], reads: readonly MacroRead[]): MacroRead[] {
  const macros = new Set(reads.flatMap(({ file, ref }) => macroAround(file, ref)?.name ?? []));
  const uses: MacroRead[] = [];
  // A Set iterates over what is added on the way, and holds each macro once.
  for (const macro of macros) {
    for (const file of files) {
      for (const ref of referencesNamed(file.table, macro)) {
        uses.push({ file, ref });
        const user = macroAround(file, ref);
        if (user) macros.add(user.name);
      }
    }
  }
  return uses;
}

interface MacroRead { file: SourceFile; ref: Reference }

function macroAround({ table }: SourceFile, ref: Reference): Declaration | undefined {
  if (!ref.inMacro) return undefined;
  return table.declarations.find(decl => decl.kind === "macro" && decl.sourceUri === undefined && holds(decl.range, ref.loc));
}

/** The places at which the name of a place is looked up: one in a macro is, where the macro is used. */
export async function* lookupPlaces(
  ctx: ResolutionContext, files: readonly SourceFile[], file: SourceFile, ref: Reference,
): AsyncGenerator<Place> {
  if (!ref.inMacro) return yield placeOfReference(file.table, file.uri, ref);
  // An argument is what the use of the macro says.
  if (parameterAround(file, ref, ref.name)) return;
  const macros = new Map<string, MacroHome>();
  const add = (home: SourceFile, name: string | undefined): void => {
    if (name !== undefined) macros.set(`${name}@${home.uri}`, { home, name });
  };
  add(file, macroAround(file, ref)?.name);
  // A Map iterates over what is added on the way, and holds each macro of a file once.
  for (const macro of macros.values()) {
    for (const user of files) {
      const uses = referencesNamed(user.table, macro.name);
      if (uses.length === 0 || !await sees(ctx, user, macro)) continue;
      for (const use of uses) {
        if (use.inMacro) add(user, macroAround(user, use)?.name);
        else yield placeOfReference(user.table, user.uri, use);
      }
    }
  }
}

interface MacroHome { home: SourceFile; name: string }

/** Can a file mean the macro of another one? Many files have a macro of their own by the same name. */
async function sees(ctx: ResolutionContext, user: SourceFile, { home, name }: MacroHome): Promise<boolean> {
  if (user.uri === home.uri || await includesOneOf(ctx, user, [home]) || await includesOneOf(ctx, home, [user])) return true;
  // Two headers of one program: neither says so, only what includes both.
  return isHeader(user.uri) && isHeader(home.uri) &&
    !declarationsNamed(user.table, name).some(({ kind, sourceUri }) => kind === "macro" && sourceUri === undefined);
}

/** The parameter of that name of the macro that holds a reference. */
export function parameterAround({ table }: SourceFile, ref: Reference, name: string): Declaration | undefined {
  return declarationsNamed(table, name).find(({ kind, scopeId }) => {
    const text = kind === "macro_parameter" ? table.scopeById.get(scopeId)?.range : undefined;
    return text !== undefined && holds(text, ref.loc);
  });
}

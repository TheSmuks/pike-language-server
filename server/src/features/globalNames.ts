/**
 * The tier Pike searches after a file's own, inherited and imported names:
 * constants added with add_constant(). With `add_constant("gname", gl)` Pike
 * 8.0.1116 answers `gname()` with the local, inherited or imported `gname`
 * when there is one, with the constant otherwise, and prefers the constant to
 * a module file of the same name.
 *
 * Two programs add constants that have Pike source: Pike's own master.pike,
 * for every file, and Roxen's loader, for Roxen files.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Declaration, SymbolTable } from "./symbolTable";
import type { ResolutionContext } from "./workspaceResolution";
import { liveSymbolTable } from "./liveSymbolTable";
import { PATH_KINDS } from "./includedName";
import { scopeDeclarationsNamed } from "./tableLookup";
import { synthesizeFileClassDecl } from "./inheritedClassTarget";
import {
  exportsRoxenPrototype, roxenLoaderGlobal, roxenPrototypesUri, seesRoxenGlobals, type RoxenGlobal,
} from "./roxenLoaderGlobals";
import { readSource } from "../util/sourceDecoder";

/** Where a global name leads, and how its value behaves. */
export interface GlobalTarget {
  uri: string;
  decl: Declaration;
  /** The target is a whole file, as an object rather than as a program. */
  isObject?: true;
  /** Calling the value returns the global of this name (`roxenp()` → `roxen`). */
  returns?: string;
}

/**
 * master.pike's `master_efuns`, which its create() registers with
 * add_constant(). `Function.defined()` in Pike 8.0.1116 places each of them in
 * lib/master.pike; every other builtin function is C code.
 */
const MASTER_FUNCTIONS: ReadonlySet<string> = new Set([
  "error", "basename", "dirname", "is_absolute_path", "explode_path", "compile_string",
  "compile_file", "add_include_path", "remove_include_path", "add_module_path",
  "remove_module_path", "add_program_path", "remove_program_path", "describe_backtrace",
  "describe_error", "get_backtrace", "normalize_path", "getenv", "putenv", "cd", "getcwd",
]);

/** The global constant `name` as `uri` sees it, or null. */
export async function resolveGlobalName(
  ctx: ResolutionContext,
  table: SymbolTable,
  uri: string,
  name: string,
): Promise<GlobalTarget | null> {
  if (ctx.roxenHome !== null && seesRoxenGlobals(ctx.roxenHome, table, uri)) {
    const global = roxenLoaderGlobal(ctx.roxenHome, name, uri);
    if (global) return await locateRoxenGlobal(ctx, global, uri);
    // `Roxen` is never exported, so it does not need prototypes.pike indexed.
    const prototype = exportsRoxenPrototype(name, undefined)
      ? await topLevelDeclaration(ctx, roxenPrototypesUri(ctx.roxenHome), name) : null;
    if (prototype && exportsRoxenPrototype(name, prototype.decl.modifiers)) return prototype;
  }
  if (!MASTER_FUNCTIONS.has(name)) return null;
  const masterUri = pikeMasterUri(ctx);
  return masterUri === null ? null : await topLevelDeclaration(ctx, masterUri, name);
}

/** What a file of Roxen registers as the global `name` with a value written in the call, or null. */
export async function registeredGlobal(ctx: ResolutionContext, uri: string, name: string): Promise<GlobalTarget | null> {
  const global = ctx.roxenHome === null ? null : roxenLoaderGlobal(ctx.roxenHome, name, uri);
  return global?.kind === "registration" && global.uri === uri ? await locateRegistration(global) : null;
}

function pikeMasterUri(ctx: ResolutionContext): string | null {
  const path = join(ctx.resolver.pikeHome, "lib", "master.pike");
  return existsSync(path) ? pathToFileURL(path).href : null;
}

/**
 * The files `master()` is an object of, most derived first. `master` is a C
 * function; what it returns is Pike's lib/master.pike, or in Roxen the
 * etc/roxen_master.pike that inherits it.
 */
export function masterProgramUris(ctx: ResolutionContext, table: SymbolTable, uri: string): string[] {
  const uris: string[] = [];
  if (ctx.roxenHome !== null && seesRoxenGlobals(ctx.roxenHome, table, uri)) {
    const path = join(ctx.roxenHome, "server", "etc", "roxen_master.pike");
    if (existsSync(path)) uris.push(pathToFileURL(path).href);
  }
  const pikeMaster = pikeMasterUri(ctx);
  return pikeMaster === null ? uris : [...uris, pikeMaster];
}

async function locateRoxenGlobal(
  ctx: ResolutionContext,
  global: RoxenGlobal,
  fromUri: string,
): Promise<GlobalTarget | null> {
  switch (global.kind) {
    case "declaration": return await topLevelDeclaration(ctx, global.uri, global.name);
    case "file": {
      if (!existsSync(fileURLToPath(global.uri))) return null;
      const file = synthesizeFileClassDecl(global.uri, global.uri);
      return global.isObject ? { ...file, isObject: true } : file;
    }
    case "module": return await moduleMember(ctx, global.path, fromUri);
    case "registration": return await locateRegistration(global);
  }
}

/**
 * A name declared at the top level of a file. Clones merged from an included
 * header are skipped, inherited and included paths are not names.
 */
async function topLevelDeclaration(
  ctx: ResolutionContext,
  uri: string,
  name: string,
): Promise<{ uri: string; decl: Declaration } | null> {
  const table = await liveSymbolTable(ctx, uri, name);
  const scope = table?.scopes.find(s => s.kind === "file");
  if (!table || !scope) return null;
  // A forward declaration or an #if branch can repeat a name; the first wins,
  // as it does everywhere else in the resolver.
  const decl = scopeDeclarationsNamed(table, scope, name)
    .find(d => d.sourceUri === undefined && !PATH_KINDS.has(d.kind));
  return decl ? { uri, decl } : null;
}

async function moduleMember(ctx: ResolutionContext, path: string, fromUri: string): Promise<GlobalTarget | null> {
  const [head, member] = path.split(".");
  const fromPath = fileURLToPath(fromUri);
  const file = await ctx.resolver.resolveModule(path, fromPath);
  if (file && !file.uri.endsWith("/")) return { ...synthesizeFileClassDecl(path, file.uri), isObject: true };
  const module = member === undefined ? null : await ctx.resolver.resolveModule(head, fromPath);
  return module ? await topLevelDeclaration(ctx, module.uri, member) : null;
}

/** The name inside `add_constant("name", …)`, for a value written in the call. */
async function locateRegistration(
  global: Extract<RoxenGlobal, { kind: "registration" }>,
): Promise<GlobalTarget | null> {
  const path = fileURLToPath(global.uri);
  if (!existsSync(path)) return null;
  const lines = (await readSource(path)).split("\n");
  const call = new RegExp(String.raw`\badd_constant\s*\(\s*"(${global.name})"`);
  for (let line = 0; line < lines.length; line++) {
    const match = call.exec(lines[line]);
    if (!match) continue;
    const character = match.index + match[0].length - 1 - global.name.length;
    const range = {
      start: { line, character },
      end: { line, character: character + global.name.length },
    };
    const decl: Declaration = {
      id: -1, name: global.name, kind: "constant", nameRange: range, range, scopeId: -1,
    };
    return { uri: global.uri, decl, ...(global.returns ? { returns: global.returns } : {}) };
  }
  return null;
}

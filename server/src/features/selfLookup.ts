/**
 * Classes that look their own members up by name.
 *
 * `glob("tag_*", indices(this_object()))` is how Roxen 6.1 finds the tags of a
 * module, and `this[name]` how it calls them. The members it finds are named
 * nowhere, so a rename has nothing to edit there, and the tag is gone. What
 * the function asks of the names, as in `has_prefix(name, "tag_")`, tells which
 * members it can mean; when it asks nothing, it can mean every one.
 *
 * `indices(x)` of another object is not seen: nothing in it says that the
 * names are used as names.
 */

import type { Declaration, Location, Scope, SymbolTable } from "./symbolTable";
import type { ResolutionContext } from "./workspaceResolution";
import type { ExpressionTyper } from "./expressionType";
import { ancestorsOf, programKey, type OverrideFamily, type Program } from "./overrideFamily";
import { isProgram, type SourceFile } from "./programPaths";
import { ReceiverSource } from "./receiverText";
import { holds } from "./scope-helpers";

const SELF = String.raw`\bthis(?:_object\s*\(\s*\))?`;
/** In code whose strings are zeros, so that `this["name"]` is `this[000000]`. */
const LOOKUP = new RegExp(String.raw`\b(?:indices|values)\s*\(\s*${SELF}\s*\)|${SELF}\s*(?:->)?\[(?!\s*0+\s*\])`, "g");
/** What a function asks of a name: a glob, a start or an end. Where the same is asked in a call's arguments, that begins anew. */
const ASKED = new RegExp([
  String.raw`\bglob\s*\(\s*"(?<glob>[\w*?]+)"`,
  String.raw`\bhas_prefix\s*\((?:(?!\bhas_prefix\b)[^;"])*,\s*"(?<start>\w+)"`,
  String.raw`\bhas_suffix\s*\((?:(?!\bhas_suffix\b)[^;"])*,\s*"(?<end>\w+)"`,
  String.raw`\bsscanf\s*\((?:(?!\bsscanf\b)[^;"])*,\s*"(?<scanned>\w+)%\w`,
  String.raw`${SELF}\s*(?:->)?\[\s*"(?<added>\w+)"\s*\+`,
].join("|"), "g");

export interface Lookup { uri: string; loc: Location }

/** The first place where a class that has one of the declarations looks up members that can be it, or null. */
export async function selfLookup(
  { ctx, typer }: { ctx: ResolutionContext; typer: ExpressionTyper },
  files: readonly SourceFile[], name: string, { declarations, ancestors }: OverrideFamily,
): Promise<Lookup | null> {
  const owners = new Set(declarations.flatMap(({ uri, decl }) => {
    const file = files.find(each => each.uri === uri);
    const scope = file?.table.scopeById.get(decl.scopeId);
    return file && isMember(decl, scope) ? [programKey({ file, scope: scope! })] : [];
  }));
  if (owners.size === 0) return null;
  for (const file of files) {
    for (const { loc, code, program } of await lookupsIn(typer, file)) {
      if (!canMean(code, name)) continue;
      const key = programKey(program);
      if (owners.has(key) || ancestors.has(key)) return { uri: file.uri, loc };
      const above = await ancestorsOf(ctx, program);
      if ([...owners].some(owner => above.has(owner))) return { uri: file.uri, loc };
    }
  }
  return null;
}

interface SelfLookup {
  loc: Location;
  /** The function it is in, or the file. */
  code: string;
  program: Program;
}

/** Few files have one, and finding them reads every file: once for each version of it. */
const lookupsByTable = new WeakMap<SymbolTable, Promise<SelfLookup[]>>();

function lookupsIn(typer: ExpressionTyper, file: SourceFile): Promise<SelfLookup[]> {
  let lookups = lookupsByTable.get(file.table);
  if (!lookups) lookupsByTable.set(file.table, lookups = findLookups(typer, file));
  return lookups;
}

async function findLookups(typer: ExpressionTyper, file: SourceFile): Promise<SelfLookup[]> {
  const text = await typer.sources.readText(file.uri);
  if (!text?.includes("this")) return [];
  const source = new ReceiverSource(text);
  return source.placesOf(LOOKUP).flatMap((loc) => {
    const around = file.table.scopes.filter(scope => scope.sourceUri === undefined && holds(scope.range, loc));
    const scope = around.filter(isProgram).pop();
    return scope ? [{ loc, code: source.textIn(functionAround(around)?.range), program: { file, scope } }] : [];
  });
}

/** `indices(this)` has no private members. */
function isMember({ kind, modifiers }: Declaration, scope: Scope | undefined): boolean {
  return isProgram(scope) && kind !== "macro" && !modifiers?.includes("private");
}

/** The outermost function of the innermost class: a lambda filters for the function it is in. */
function functionAround(around: readonly Scope[]): Scope | undefined {
  const program = around.map(isProgram).lastIndexOf(true);
  return around.slice(program + 1).find(({ kind }) => kind === "function" || kind === "lambda");
}

function canMean(code: string, name: string): boolean {
  const asked = [...code.matchAll(ASKED)].map(({ groups }) => groups!);
  return asked.length === 0 || asked.some(({ glob, start, end, scanned, added }) =>
    glob !== undefined ? globMatches(glob, name)
      : end !== undefined ? name.endsWith(end)
        : name.startsWith(start ?? scanned ?? added));
}

function globMatches(glob: string, name: string): boolean {
  return new RegExp(`^${glob.replaceAll("*", ".*").replaceAll("?", ".")}$`, "u").test(name);
}

/**
 * Places that find the members of an object by names that no text says.
 *
 * `foreach (indices(shape), string name) … shape[name]` finds every member of
 * `shape`, and `thing["get_" + key]` one that starts with "get_". Where the
 * object is `this`, `selfLookup.ts` asks; here it is another one, and its type
 * says whose members they are. Without a known type, `indices()` counts when the
 * object is made from the file of the member, as in `thing = (object)"lib.pike"`.
 * Any other is let be: most are mappings, and Roxen 6.1 has 643 places with
 * `indices(x)`; to count each `object` refused 60 of 141 renames there.
 */

import type { Location, SymbolTable } from "./symbolTable";
import type { ExpressionTyper } from "./expressionType";
import { PATH_KINDS } from "./includedName";
import { memberOf, placeOfReference, targetOf, type Place } from "./nameBinding";
import { classOf, keyOf, type OverrideFamily } from "./overrideFamily";
import { isProgram, type SourceFile } from "./programPaths";
import { hasWord } from "./identifierText";
import { programFileName } from "./nameInStrings";
import { receiverSourceOf, type ReceiverSource } from "./receiverText";
import { askedNames, canMean, type Lookup } from "./selfLookup";
import { declarationsNamed } from "./tableLookup";
import type { WorkspaceIndex } from "./workspaceIndex";
import type { ResolutionContext } from "./workspaceResolution";
import type { RequestTurn } from "../util/requestTurn";

/** `indices(shape)`, of a chain of names and calls without arguments. */
const LISTED = /\b(?:indices|values)\s*\(\s*(?!this\s*\)|this_object\b)([A-Za-z_]\w*(?:(?:->|\.)\w+|\(\))*)\s*\)/g;
/** `["get_" + key]`, `[what + "_max"]` and `[sprintf("get_%s", what)]`; the ends that a name must have. */
const PUT_TOGETHER = /\[\s*(?:sprintf\s*\(\s*)?"(?<start>\w+)(?:"\s*\+|%[sd](?<rest>\w*)")|\+\s*"(?<end>\w+)"\s*\]/g;

interface NameLookup {
  loc: Location;
  place: Place;
  /** The object whose members are found, as it is written. */
  receiver: string;
  canMean: (name: string) => boolean;
  /** By `indices()` or `values()`, not by a name that is put together. */
  isListed: boolean;
}

/**
 * The first place that finds one of the declarations by `name`, or null. That
 * can be a name they are to get: what they are called now says whose they are.
 */
export async function foundByName(
  { ctx, typer, turn }: { ctx: ResolutionContext; typer: ExpressionTyper; turn: RequestTurn },
  files: readonly SourceFile[], name: string, { declarations }: Pick<OverrideFamily, "declarations">,
): Promise<Lookup | null> {
  const family = new Set(declarations.map(keyOf));
  const current = declarations[0].decl.name;
  const ownFiles = declarations.filter(({ uri, decl }) =>
    files.find(file => file.uri === uri)?.table.scopeById.get(decl.scopeId)?.kind === "file").map(({ uri }) => programFileName(uri));
  for (const file of files) {
    for (const { loc, place, receiver, canMean, isListed } of await nameLookupsIn(typer, file)) {
      if (!canMean(name)) continue;
      await turn.next();
      typer.restart();
      const { programs, isComplete } = await typer.receivers(await typer.written(receiver, place));
      for (const program of programs) {
        const member = await memberOf(ctx, program, current);
        const target = member && targetOf(member, current);
        if (target && family.has(keyOf(target))) return { uri: file.uri, loc };
      }
      if (isComplete || programs.length > 0) continue;
      if (!isListed || isMadeFrom(receiver, ownFiles, await typer.sources.readText(file.uri) ?? "")) return { uri: file.uri, loc };
    }
  }
  return null;
}

/** Is a variable set to something with the path of one of the files, as in `(object)"lib.pike"`? `Lib()` has a type. */
function isMadeFrom(variable: string, programFiles: readonly string[], text: string): boolean {
  if (programFiles.length === 0 || !/^\w+$/.test(variable)) return false;
  return [...text.matchAll(new RegExp(String.raw`\b${variable}\s*=([^=;][^;]*)`, "g"))].some(([, value]) =>
    [...value.matchAll(/"(?:[^"\n]*\/)?(\w+)(?:\.p(?:ike|mod))?"/g)].some(([, file]) => programFiles.includes(file)));
}

/** Finding them reads every file: once for each version of it. */
const lookupsByTable = new WeakMap<SymbolTable, Promise<NameLookup[]>>();

function nameLookupsIn(typer: ExpressionTyper, file: SourceFile): Promise<NameLookup[]> {
  let lookups = lookupsByTable.get(file.table);
  if (!lookups) lookupsByTable.set(file.table, lookups = findLookups(typer, file));
  return lookups;
}

async function findLookups(typer: ExpressionTyper, file: SourceFile): Promise<NameLookup[]> {
  const text = await typer.sources.readText(file.uri);
  if (text === null) return [];
  const source = receiverSourceOf(file.uri, text);
  return [...listed(source, file), ...putTogether(source, file)];
}

function* listed(source: ReceiverSource, file: SourceFile): Generator<NameLookup> {
  const askedAt = askedNames(source, file.table);
  for (const { 1: receiver, index } of source.code.matchAll(LISTED)) {
    const loc = source.locationOf(index);
    const asked = askedAt(loc);
    yield { loc, receiver, place: placeAt(file, loc), canMean: name => canMean(asked, name), isListed: true };
  }
}

function* putTogether(source: ReceiverSource, file: SourceFile): Generator<NameLookup> {
  for (const { 0: text, index, groups } of source.text.matchAll(PUT_TOGETHER)) {
    const { start = "", rest = "", end = rest } = groups!;
    const open = text.startsWith("[") ? index : source.openBefore(index);
    if (open === null || source.code[open] !== "[") continue;
    const loc = source.locationOf(open + 1);
    const receiver = source.before(loc);
    if (receiver === null) continue;
    const fits = (name: string): boolean => name.length > start.length + end.length && name.startsWith(start) && name.endsWith(end);
    yield { loc, receiver, place: placeAt(file, loc), canMean: fits, isListed: false };
  }
}

/**
 * Which texts can find a member called `name` without spelling it: those that
 * list or put together names, and name a program that declares it. Such a file
 * has to be read before `foundByName` can ask it.
 */
export function findersOf(index: WorkspaceIndex, name: string): (text: string) => boolean {
  const owners = new Set<string>();
  for (const { uri, symbolTable } of index.getAllEntries()) {
    for (const { scopeId, kind } of symbolTable ? declarationsNamed(symbolTable, name) : []) {
      const scope = symbolTable!.scopeById.get(scopeId);
      // `indices()` does not list what a class inherits by that name.
      if (!isProgram(scope) || PATH_KINDS.has(kind)) continue;
      owners.add(programFileName(uri));
      const owner = classOf({ file: { table: symbolTable!, uri }, scope: scope! });
      if (owner) owners.add(owner.decl.name);
    }
  }
  return text => [...owners].some(owner => hasWord(text, owner)) && [LISTED, PUT_TOGETHER].some(pattern => text.search(pattern) >= 0);
}

const placeAt = ({ table, uri }: SourceFile, loc: Location): Place =>
  placeOfReference(table, uri, { name: "", loc, kind: "identifier", resolvesTo: null, confidence: "low" });

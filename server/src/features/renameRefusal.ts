/**
 * Why a rename is refused: the places and rules that the new name would not
 * reach. Each reason names the place, and the way out where there is one.
 */

import type { Location } from "./symbolTable";
import type { WorkspaceIndex } from "./workspaceIndex";
import { accessedMembers } from "./accessTarget";
import { readDocument } from "./accessResolver";
import { ExpressionTyper } from "./expressionType";
import { includedHeaders } from "./includedName";
import { isLibraryFile } from "./libraryFiles";
import { indexedSymbolTable } from "./liveSymbolTable";
import { hasProgram } from "./nameInStrings";
import { isHeader } from "./nameReach";
import { isCalledByPike } from "./namesPikeCalls";
import type { Doubt, Occurrences, Use } from "./occurrences";
import { isFile } from "./overrideFamily";
import { PIKE_KEYWORDS } from "./pikeKeywords";
import { isAccess } from "./query";
import { receiverSourceOf } from "./receiverText";
import { misspelledPlace, unrecordedSpelling, type Spelling } from "./renameText";
import { isLoaderGlobal } from "./roxenLoaderGlobals";
import { referencesAt } from "./tableLookup";
import { normalizeUri, uriToPath } from "../util/uri";
import { shownPath } from "../util/workspaceFolders";

/** Names that Pike and its library declare: the builtin functions and the modules. */
export type ProtectedNames = ReadonlySet<string>;

const NOTHING_CHANGED = "so nothing was changed.";
const DECLARE_TYPE = "Declaring the type of that variable makes the rename possible.";
/** Doubtful places that one message names. */
export const PLACES_MAX = 10;

export const DOUBTS: Record<Doubt, string> = {
  receiver: "the type of what it is a member of is not known",
  guessed: "the type of what it is a member of is not known",
  elsewhere: "the type of what it is a member of is not known",
  shared: "it can also reach a member of another class",
  string: "it is written in a string",
  header: "a header can use names of the file that includes it",
  path: "nothing declares it, and an inherit, import or include there leads nowhere",
  undeclared: "nothing the server finds declares it, and a program with another module path can find the file",
  link: "it leads to a symbolic link to the file, or to the file that the link leads to",
  macro: "it is written in or for a macro, and what it names depends on that",
};
const UNTYPED: ReadonlySet<Doubt> = new Set(["receiver", "guessed", "elsewhere"]);

/** Why the new name would not reach everything that needs it, or null. */
export async function refusal(
  index: WorkspaceIndex, found: Occurrences, places: readonly Spelling[], protectedNames: ProtectedNames, linesFollowFile: boolean,
): Promise<string | null> {
  return ruleRefusal(index, found, linesFollowFile) ?? await doubtRefusal(index, found, protectedNames) ??
    lookupRefusal(index, found) ?? await textRefusal(index, found, places);
}

/** What the declarations alone say. */
function ruleRefusal(index: WorkspaceIndex, found: Occurrences, linesFollowFile: boolean): string | null {
  const { name, declarations, library, tooDeep } = found;
  // What `add_constant("name", …)` declares is in no scope.
  if (declarations.some(({ decl }) => decl.scopeId === -1 && !isFile(decl)) || isRegistered(index, found)) {
    return `"${name}" is registered with add_constant(), and any program can look it up by that name.`;
  }
  const foreign = declarations.find(({ uri }) => isLibraryFile(index.resolutionCtx(), uri));
  if (foreign) return `"${name}" is declared outside the workspace, in ${uriToPath(foreign.uri)}.`;
  const file = declarations.find(({ decl }) => isFile(decl));
  if (file) {
    // Only an editor that asks before it renames a file gets the lines changed, and not for a folder (ADR 0066).
    const isUpdated = linesFollowFile && !file.uri.endsWith("/module.pmod");
    return `"${name}" is the name of a file. Rename the file instead${isUpdated ? ": the lines that name it are then updated" : ""}.`;
  }
  if (isCalledByPike(found.files, found)) {
    return `Pike itself calls "${name}" by this name, and would no longer find it.`;
  }
  if (library) return `"${name}" overrides the one in ${uriToPath(library.uri)}, which would no longer call it.`;
  if (tooDeep) {
    return `The chain of inherits up to "${tooDeep.decl.name}" in ${uriToPath(tooDeep.uri)} is too deep to follow, ` +
      `and a class above it can have a "${name}" that this one overrides.`;
  }
  return null;
}

/** Do other files reach the name through a string in Roxen's loader? */
function isRegistered(index: WorkspaceIndex, { name, declarations }: Occurrences): boolean {
  const { roxenHome } = index.resolutionCtx();
  if (roxenHome === null) return false;
  return declarations.some(({ uri, decl }) => {
    if (!isLoaderGlobal(roxenHome, name, uri, decl.name)) return false;
    // The loader is not read when it spells the name otherwise (`werror` is its `roxen_perror`).
    const scope = index.getSymbolTable(uri)?.scopeById.get(decl.scopeId);
    return !scope || scope.kind === "file";
  });
}

async function doubtRefusal(
  index: WorkspaceIndex, found: Occurrences, protectedNames: ProtectedNames,
): Promise<string | null> {
  const isBuiltin = protectedNames.has(found.name);
  const doubts: Occurrences["doubts"] = [];
  for (const doubt of found.doubts) if (!isBuiltin || !await isBuiltinUse(index, found, doubt)) doubts.push(doubt);
  if (doubts.length === 0) return null;
  return `${doubtfulPlaces(index, found.name, doubts)} ` +
    `Renaming could break ${doubts.length > 1 ? "these places" : "that place"}, ${NOTHING_CHANGED}`;
}

/** The places that may mean the name, and why that is not known. */
function doubtfulPlaces(index: WorkspaceIndex, name: string, [first, ...others]: Occurrences["doubts"]): string {
  const places = others.slice(0, PLACES_MAX - 1).map(({ uri, ref }) => placeOfUse(index, uri, ref.loc));
  const rest = others.length - places.length;
  return [
    `${placeOfUse(index, first.uri, first.ref.loc)} may name this "${name}" too: ${DOUBTS[first.doubt]}.`,
    ...(places.length > 0 ? [`So may ${places.join(", ")}${rest > 0 ? ` and ${rest} more` : ""}.`] : []),
    ...([first, ...others].every(({ doubt }) => UNTYPED.has(doubt)) ? [DECLARE_TYPE] : []),
  ].join(" ");
}

/**
 * An unknown `write` is the builtin. Unless it is in a header, and a file that
 * has our `write` includes that; or beside an inherit that leads nowhere, in a
 * file that names ours.
 */
async function isBuiltinUse(index: WorkspaceIndex, found: Occurrences, { doubt, uri }: Use & { doubt: Doubt }): Promise<boolean> {
  if (doubt !== "header" && doubt !== "path") return false;
  const search = { ctx: index.resolutionCtx(), declarations: found.declarations };
  for (const file of found.files) {
    if (doubt === "path") {
      if (file.uri === uri && await hasProgram(search, file, await readDocument(index, uri) ?? "")) return false;
      continue;
    }
    if (!await hasProgram(search, file)) continue;
    for (const header of await includedHeaders(search.ctx, file.table, file.uri)) if (header.uri === uri) return false;
  }
  return true;
}

function lookupRefusal(index: WorkspaceIndex, { name, lookup }: Occurrences): string | null {
  return lookup && `${placeOfUse(index, lookup.uri, lookup.loc)} looks its members up by name, and "${name}" can be ` +
    `one of them. Renaming could break that place, ${NOTHING_CHANGED}`;
}

/** The same, for what only the text tells. */
async function textRefusal(
  index: WorkspaceIndex, found: Occurrences, places: readonly Spelling[],
): Promise<string | null> {
  if (await misspelledPlace(index, found.name, places)) {
    return `"${found.name}" is a getter, a setter or an operator, which is written differently where it is used.`;
  }
  const spelling = await unrecordedSpelling(index, found);
  return spelling && `${placeOfUse(index, spelling.uri, spelling)} spells "${found.name}" in code that could not be read. ` +
    `Renaming could break that place, ${NOTHING_CHANGED}`;
}

/** `src/dog.pike:4:12`, as a message names it. */
export function placeOfUse({ workspaceRoot }: WorkspaceIndex, uri: string, { line, character }: Location): string {
  return `${shownPath(workspaceRoot, uriToPath(uri))}:${line + 1}:${character + 1}`;
}

/** Why a name that leads to no declaration cannot be renamed, or null for what is no name in code. */
export async function reasonForNothing(
  index: WorkspaceIndex, uri: string, at: Location, name: string, protectedNames: ProtectedNames,
): Promise<string | null> {
  if (PIKE_KEYWORDS.has(name) || name === "this") return `"${name}" is a keyword of Pike.`;
  const text = await readDocument(index, uri);
  const code = text === null ? undefined : receiverSourceOf(uri, text).code.split("\n")[at.line];
  if (!code?.startsWith(name, at.character)) return null;
  const ctx = index.resolutionCtx();
  const table = await indexedSymbolTable(ctx, normalizeUri(uri));
  const access = table && referencesAt(table, at.line, at.character).find(isAccess);
  if (access) {
    const typer = new ExpressionTyper(ctx, file => readDocument(index, file));
    try {
      const { isComplete } = await accessedMembers(ctx, typer, table, normalizeUri(uri), access);
      if (!isComplete) return `What "${name}" is a member of has a type that is not known. ${DECLARE_TYPE}`;
    } finally {
      typer.dispose();
    }
  }
  const isBuiltin = protectedNames.has(name) && !access;
  if (!access && isHeader(uri)) {
    return `Nothing here declares "${name}": it is ${isBuiltin ? "a builtin of Pike, or " : ""}a name of a file that ` +
      "includes this header. Rename it where it is declared.";
  }
  if (isBuiltin) return `"${name}" is a builtin of Pike.`;
  return `The workspace declares no "${name}" that this can be.`;
}

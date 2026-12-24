/**
 * Rename provider — workspace-wide symbol renaming.
 *
 * Decision 0016. A rename edits the declaration, the members that override it
 * or that it overrides, and every use of them: exactly the places
 * `occurrences.ts` finds and Find References lists. Where a place may be a use
 * and nothing says so, or something outside the workspace knows the name, it
 * refuses and says why. Half a rename leaves a program that does not run.
 */

import type { Declaration, Location, SymbolTable } from "./symbolTable";
import type { WorkspaceIndex } from "./workspaceIndex";
import { isLibraryFile } from "./libraryFiles";
import { occurrencesAt, type Doubt, type Occurrences } from "./occurrences";
import { isCalledByPike, isFile } from "./overrideFamily";
import { misspelledPlace, unrecordedSpelling } from "./renameText";
import { PIKE_KEYWORDS } from "./pikeKeywords";
import { isLoaderGlobal } from "./roxenLoaderGlobals";
import { normalizeUri, uriToPath } from "../util/uri";

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

const PIKE_IDENTIFIER_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

/**
 * Validate that a name is a legal Pike identifier and not a reserved word.
 * Returns an error message if invalid, or null if valid.
 */
export function validateRenameName(newName: string): string | null {
  if (!newName) {
    return "New name cannot be empty.";
  }
  if (!PIKE_IDENTIFIER_RE.test(newName)) {
    return `"${newName}" is not a valid Pike identifier.`;
  }
  if (PIKE_KEYWORDS.has(newName)) {
    return `"${newName}" is a Pike reserved word.`;
  }
  // Pike lexer treats any __foo__ pattern as reserved
  if (/^__[a-z].*__$/.test(newName)) {
    return `"${newName}" matches the Pike reserved pattern (__prefix__suffix__).`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** A single rename edit location. */
export interface RenameLocation {
  uri: string;
  line: number;
  character: number;
  /** Length of the old name (to build the replacement range). */
  length: number;
}

/** What a rename at a position would do. */
export type RenamePlan =
  /** Nothing there can have a new name: a keyword, white space, an unknown name. */
  | { kind: "none" }
  /** It would leave the program broken, or could. */
  | { kind: "refused"; reason: string }
  /** `line` and `character` are where the name under the cursor starts. */
  | { kind: "edits"; name: string; line: number; character: number; locations: RenameLocation[] };

/** Set of symbol short names that cannot be renamed (stdlib + predef). */
export type ProtectedNames = ReadonlySet<string>;

/**
 * Plan the rename of what a position names: every place references lists,
 * or the reason why that would not keep the program working.
 */
export async function planRename(
  index: WorkspaceIndex, uri: string, line: number, character: number, protectedNames?: ProtectedNames,
): Promise<RenamePlan> {
  const found = await occurrencesAt(index, uri, { line, character }, { inText: true });
  if (!found || PIKE_KEYWORDS.has(found.name)) return { kind: "none" };
  const locations = renameLocations(found);
  const home = normalizeUri(uri);
  // On `this` the target is the class, which is not what is written there.
  const occurrence = locations.find(place => place.uri === home && place.line === line &&
    character >= place.character && character < place.character + place.length);
  const reason = refusal(index, found, protectedNames) ?? await textRefusal(index, found, locations);
  if (reason !== null) return { kind: "refused", reason };
  if (!occurrence) return { kind: "none" };
  return { kind: "edits", name: found.name, line, character: occurrence.character, locations };
}

function renameLocations({ name, declarations, uses }: Occurrences): RenameLocation[] {
  const { length } = name;
  const all = [
    ...declarations.map(({ uri, decl }) => ({ uri, ...decl.nameRange.start, length })),
    ...uses.map(({ uri, ref }) => ({ uri, ...ref.loc, length })),
  ];
  // A declaration can be recorded as a use of itself. Overlapping edits are
  // rejected by clients, or applied twice.
  return [...new Map(all.map(place => [`${place.uri}#${place.line}:${place.character}`, place])).values()];
}

/** Why the new name would not reach everything that needs it, or null. */
function refusal(index: WorkspaceIndex, found: Occurrences, protectedNames?: ProtectedNames): string | null {
  const { name, declarations, doubts, library } = found;
  if (declarations.some(({ decl }) => isFile(decl))) return `"${name}" is the name of a file. Rename the file instead.`;
  if (declarations.some(({ decl }) => decl.scopeId === -1)) {
    return `"${name}" is registered with add_constant(), and any program can look it up by that name.`;
  }
  if (isRegistered(index, found)) {
    return `"${name}" is registered with add_constant(), and any program can look it up by that name.`;
  }
  const foreign = declarations.find(({ uri }) => isLibraryFile(index.resolutionCtx(), uri));
  if (foreign) return `"${name}" is declared outside the workspace, in ${uriToPath(foreign.uri)}.`;
  if (declarations.some(({ uri, decl }) => isCalledByPike(index.getSymbolTable(uri), uri, decl))) {
    return `Pike itself calls "${name}" by this name, and would no longer find it.`;
  }
  if (library) return `"${name}" overrides the one in ${uriToPath(library.uri)}, which would no longer call it.`;
  if (declarations.some(({ uri, decl }) => isProtectedFromRename(index.getSymbolTable(uri), decl, protectedNames))) {
    return `"${name}" is also a builtin function or module of Pike, and uses of the two cannot always be told apart.`;
  }
  // A builtin is what an unknown `write` in a header is.
  const [doubt] = doubts.filter(({ doubt }) => doubt !== "header" || !protectedNames?.has(name));
  return doubt ? `${placeOf(index, doubt.uri, doubt.ref.loc)} may name this "${name}" too: ${DOUBTS[doubt.doubt]}. ` +
    "Renaming could break that place, so nothing was changed." : null;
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

/** The same, for what only the text tells. */
async function textRefusal(index: WorkspaceIndex, found: Occurrences, locations: RenameLocation[]): Promise<string | null> {
  if (await misspelledPlace(index, found.name, locations)) {
    return `"${found.name}" is a getter, a setter or an operator, which is written differently where it is used.`;
  }
  const spelling = await unrecordedSpelling(index, found);
  return spelling ? `${placeOf(index, spelling.uri, spelling)} spells "${found.name}" in code that could not be read. ` +
    "Renaming could break that place, so nothing was changed." : null;
}

const DOUBTS: Record<Doubt, string> = {
  receiver: "the type of what it is a member of is not known",
  elsewhere: "the type of what it is a member of is not known",
  shared: "it can also reach a member of another class",
  string: "it is written in a string",
  header: "a header can use names of the file that includes it",
  macro: "it is written in or for a macro, and what it names depends on that",
};

function placeOf({ workspaceRoot }: WorkspaceIndex, uri: string, { line, character }: Location): string {
  const path = uriToPath(uri);
  const shown = workspaceRoot && path.startsWith(`${workspaceRoot}/`) ? path.slice(workspaceRoot.length + 1) : path;
  return `${shown}:${line + 1}:${character + 1}`;
}

/**
 * Does the name collide with a predef or stdlib module?
 *
 * Only *file-scope* declarations qualify. A file-scope symbol shadows the
 * predef of the same name, so a use that cannot be resolved may be the
 * predef's. Locals, parameters and class members cannot shadow a predef across
 * files, so a user variable called `name`, `count`, `size`, `data`, `index`…
 * must stay renameable. Roughly 3,700 names are in `protectedNames`.
 */
function isProtectedFromRename(
  table: SymbolTable | null, decl: Declaration, protectedNames?: ProtectedNames,
): boolean {
  if (!protectedNames?.has(decl.name)) return false;
  return table?.scopeById.get(decl.scopeId)?.kind === "file";
}

/**
 * Build a LSP WorkspaceEdit from rename locations.
 *
 * Groups locations by URI and creates TextEdits for each.
 */
export function buildWorkspaceEdit(
  locations: RenameLocation[],
  newName: string,
): { changes: Record<string, Array<{ range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string }>> } {
  const changes: Record<string, Array<{ range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string }>> = {};

  for (const loc of locations) {
    if (!changes[loc.uri]) {
      changes[loc.uri] = [];
    }
    changes[loc.uri].push({
      range: {
        start: { line: loc.line, character: loc.character },
        end: { line: loc.line, character: loc.character + loc.length },
      },
      newText: newName,
    });
  }

  return { changes };
}

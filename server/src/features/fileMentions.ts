/**
 * What names a file (ADR 0066): code by its name, as in `Dog()` and
 * `.Near.Box b;`, and strings by its path, as in `inherit "dog.pike";`.
 *
 * Each place that spells the name leads to the file, leads elsewhere, or
 * cannot be decided. For the last there is a reason, which names the place.
 */

import type { CancellationToken } from "vscode-jsonrpc";
import { basename, dirname, extname } from "node:path";
import type { Location, Reference } from "./symbolTable";
import type { WorkspaceIndex } from "./workspaceIndex";
import type { ResolutionContext } from "./workspaceResolution";
import { readDocument } from "./accessResolver";
import { workspaceFiles } from "./backgroundIndex";
import { getCSymbolPagesPath } from "./cachePaths";
import { isIdentifier, wordsIn } from "./identifierText";
import { isLibraryFile } from "./libraryFiles";
import { MacroPastes, type PastedPart } from "./macroPastes";
import { dottedPathTo } from "./modulePathText";
import { bindModulePath, targetOf } from "./nameBinding";
import { protectedNames } from "./navigationRefactoring";
import { occurrencesOfFile, type Doubt, type Occurrences, type Use } from "./occurrences";
import { addReach, FileName, pathsTo, type PathUse, type Reach, type WrittenPath } from "./pathsInText";
import type { SourceFile } from "./programPaths";
import { receiverSourceOf, type ReceiverSource } from "./receiverText";
import { DOUBTS, placeOfUse } from "./renameRefusal";
import { unrecordedSpelling, type Spelling } from "./renameText";
import { mayHide } from "./stringLiterals";
import { memoize } from "../util/memoize";
import { RequestTurn } from "../util/requestTurn";
import { canonicalUri, normalizeUri, pathToUri, uriToPath } from "../util/uri";
import { isInside } from "../util/workspaceFolders";

export interface PathMention extends WrittenPath { uri: string }

/** A place that can mean the file, with what is not known about it: ` has "dog" in a string, …`. */
export interface PlaceInDoubt { uri: string; at: Location; why: string }

export interface FileMentions {
  /** The uses in code, and where they were looked for. Null for a file that code cannot name. */
  found: Occurrences | null;
  /** The paths that lead to the file. */
  paths: PathMention[];
  /** The places that nobody can decide. */
  doubts: PlaceInDoubt[];
}

/** Only a member of a module folder is what such a place can mean. */
const OF_MEMBER: ReadonlySet<Doubt> = new Set(["receiver", "elsewhere", "string"]);
/** Nothing declares the name there: a builtin, if there is one. */
const OF_NOTHING: ReadonlySet<Doubt> = new Set(["header", "path", "undeclared"]);

/** Can `Dog` in code be the file? A dash makes it no name, and a header is no module. */
export function hasModuleName(path: string): boolean {
  return /\.(?:pike|pmod)$/.test(path) && isIdentifier(basename(path, extname(path)));
}

/** Everything that names the file at `path`, on an index that is prepared for its name. */
export async function mentionsOf(
  index: WorkspaceIndex, texts: WorkspaceTexts, path: string, token?: CancellationToken,
): Promise<FileMentions> {
  const { paths, doubts } = await inTexts(index, texts, path, token);
  if (!hasModuleName(path)) return { found: null, paths, doubts };
  const code = await usesInCode(index, canonicalUri(pathToUri(path)), path, token);
  return { found: code.found, paths, doubts: [...doubts, ...doubtsInCode(code)] };
}

export function namesFile({ found, paths, doubts }: FileMentions): boolean {
  return doubts.length > 0 || paths.length > 0 || (found !== null && found.uses.length > 0);
}

/** Unlike a refused rename, this one happens, and each place may have to be edited by hand. */
const SHOWN_PLACES_MAX = 100;

/** The places in doubt, as a message names them, and every one of them for the log when they are too many for it. */
export function shownDoubts(index: WorkspaceIndex, doubts: readonly PlaceInDoubt[]): { message: string; all: string | null } {
  const [first, ...others] = new Map(doubts.map(doubt => [placeOfUse(index, doubt.uri, doubt.at), doubt.why]));
  const places = others.map(([place]) => place);
  const rest = places.length - SHOWN_PLACES_MAX;
  const more = rest > 0 ? ` and ${rest} more, which the server's log lists,` : "";
  return {
    message: `${first[0]}${first[1]}${places.length > 0 ? ` Look at ${byFile(places.slice(0, SHOWN_PLACES_MAX))}${more} too.` : ""}`,
    all: rest > 0 ? byFile([first[0], ...places]) : null,
  };
}

/** `a.pike:1:5, 2:7, b.pike:3:1`: a file is named once for the places that follow each other in it. */
function byFile(places: readonly string[]): string {
  let last = "";
  return places.map((place) => {
    const file = place.replace(/:\d+:\d+$/, "");
    const shown = file === last ? place.slice(file.length + 1) : place;
    last = file;
    return shown;
  }).join(", ");
}

// ---------------------------------------------------------------------------
// In code
// ---------------------------------------------------------------------------

const stemOf = (path: string): string => basename(path, extname(path));
const keyOf = (uri: string, { line, character }: { line: number; character: number }): string => `${uri}#${line}:${character}`;

interface UsesInCode {
  found: Occurrences;
  /** The name in code that the parser could not read. */
  unread: Spelling | null;
}

/** The uses of the file by the name that `path` gives it, which can be its next one. */
export async function usesInCode(index: WorkspaceIndex, uri: string, path: string, token?: CancellationToken): Promise<UsesInCode> {
  const name = basename(path, extname(path));
  const all = await occurrencesOfFile(index, uri, name, token);
  const files = all.files.filter(file => !isSymbolPage(file.uri));
  const relative = await relativeNames(index, files, uri, name, new RequestTurn(token));
  const isMember = dirname(path).endsWith(".pmod");
  const isBuiltin = protectedNames.has(name);
  const doubts = all.doubts.filter(each => !isSymbolPage(each.uri) && !relative.has(keyOf(each.uri, each.ref.loc)) &&
    (isMember || !OF_MEMBER.has(each.doubt)) && !(isBuiltin && OF_NOTHING.has(each.doubt)));
  const relatives = [...relative.values()];
  const doubted = new Set(doubts.map(each => keyOf(each.uri, each.ref.loc)));
  const found: Occurrences = {
    ...all, files,
    uses: [...all.uses.filter(use => !isSymbolPage(use.uri) && !relative.has(keyOf(use.uri, use.ref.loc)) && !doubted.has(keyOf(use.uri, use.ref.loc))),
      ...relatives.filter(({ leads }) => leads === "yes")],
    doubts: [...doubts, ...relatives.filter(({ leads }) => leads === "link").map(use => ({ ...use, doubt: "link" as const }))],
  };
  return { found, unread: await unrecordedSpelling(index, found, place => relative.has(keyOf(place.uri, place))) };
}

function doubtsInCode({ found: { name, doubts }, unread }: UsesInCode): PlaceInDoubt[] {
  return [
    ...doubts.map(({ uri, ref: { loc }, doubt }) => ({ uri, at: loc, why: ` may name this "${name}" too: ${DOUBTS[doubt]}.` })),
    ...(unread ? [{ uri: unread.uri, at: unread, why: ` spells "${name}" in code that could not be read.` }] : []),
  ];
}

/**
 * The names that end a path with a dot in front, such as the `Near` of
 * `.Near.f()`: only the folder of the file they are in has them. No symbol
 * table says so, so they are read off the text, as Go to Definition does.
 */
async function relativeNames(
  index: WorkspaceIndex, files: readonly SourceFile[], uri: string, name: string, turn: RequestTurn,
): Promise<Map<string, Use & { leads: Leads }>> {
  const names = new Map<string, Use & { leads: Leads }>();
  const ctx = index.resolutionCtx();
  for (const file of files) {
    await turn.next();
    const text = await readDocument(index, file.uri);
    if (!text?.includes(name)) continue;
    const source = receiverSourceOf(file.uri, text);
    for (const offset of wordsIn(source.code, name)) {
      await turn.next();
      const path = dottedPathTo(source.code, offset, name);
      if (!path?.startsWith(".")) continue;
      const ref: Reference = { name, loc: source.locationOf(offset), kind: "dot_access", resolvesTo: null, confidence: "high" };
      const target = await moduleFile(ctx, path, file.uri, name);
      names.set(keyOf(file.uri, ref.loc), { uri: file.uri, ref, leads: target === null ? "no" : leadsTo(target, uriToPath(uri)) });
    }
  }
  return names;
}

/** The file a path leads to; null when it is something in a file. */
async function moduleFile(ctx: ResolutionContext, path: string, fromUri: string, name: string): Promise<string | null> {
  const entity = await bindModulePath(ctx, path, fromUri, new Map());
  if (entity?.kind !== "file") return null;
  return targetOf(entity, name)?.uri ?? null;
}

/** A page that the server wrote for a symbol of C is no program. */
function isSymbolPage(uri: string): boolean {
  return isInside(getCSymbolPagesPath(), uriToPath(uri));
}

// ---------------------------------------------------------------------------
// In strings and macros
// ---------------------------------------------------------------------------

/** The paths that lead to the file, and those of which nobody can tell. */
async function inTexts(
  index: WorkspaceIndex, texts: WorkspaceTexts, path: string, token: CancellationToken | undefined,
): Promise<{ paths: PathMention[]; doubts: PlaceInDoubt[] }> {
  const turn = new RequestTurn(token);
  const name = new FileName(stemOf(path), extname(path));
  const { files, reach, pasted } = await scanned(texts, path, name, turn);
  const paths: PathMention[] = [];
  const doubts: PlaceInDoubt[] = [];
  for (const uri of files) {
    await turn.next();
    const source = await texts.sourceOf(uri);
    for (const written of pathsTo(source, name, reach)) {
      await turn.next();
      if (!written) continue;
      const target = await fileAt(index, uri, written);
      const { at, isPlain } = written;
      if (target === null || (leadsTo(target, path) !== "no" && !isPlain)) doubts.push({ uri, at, why: whyUnknown(written, target !== null) });
      else if (leadsTo(target, path) === "yes") paths.push({ ...written, uri });
      else if (leadsTo(target, path) === "link") doubts.push({ uri, at, why: LINKED });
    }
  }
  for (const { uri, offset } of pasted) {
    const source = await texts.sourceOf(uri);
    if (source.code[offset] !== source.text[offset]) continue;
    doubts.push({ uri, at: source.locationOf(offset), why: ` has a part of "${name.stem}" for a macro that puts names together.` });
  }
  return { paths, doubts };
}

/** The files whose text can have the name, and what all of them do with strings. */
async function scanned(
  texts: WorkspaceTexts, path: string, name: FileName, turn: RequestTurn,
): Promise<{ files: string[]; reach: Reach; pasted: PastedPart[] }> {
  const reach: Reach = { loads: false, readsFiles: false, indexesFolder: false, includesMacro: false };
  const folder = /([^/\\]+)\.pmod$/.exec(dirname(path))?.[1];
  // `Zoo[name]`, `indices(Zoo)`, `object z = Zoo;`, and `this[name]` in the folder's own module.pmod.
  const folderAsValue = folder && isIdentifier(folder)
    ? new RegExp(`(?<!\\w)(?:${folder}(?!\\w|\\s*(?:\\.|->|::))|this(?:_object|_module)?(?:\\s*\\(\\s*\\))?\\s*\\[)`) : null;
  const pastes = hasModuleName(path) && /^\w+$/.test(name.stem) ? new MacroPastes(name.stem) : null;
  const files: string[] = [];
  for (const uri of texts.files) {
    await turn.next();
    const text = await texts.read(uri);
    if (text.includes(name.stem) || mayHide(text, name.stem)) files.push(uri);
    addReach(reach, text, folderAsValue);
    pastes?.add(uri, text);
  }
  return { files, reach, pasted: pastes?.places() ?? [] };
}

/** The files that can name one of the workspace, by name and so in the same order every time, each read once for a request. */
export interface WorkspaceTexts {
  files: readonly string[];
  /** Empty for a file that cannot be read. */
  read: (uri: string) => Promise<string>;
  sourceOf: (uri: string) => Promise<ReceiverSource>;
}

export async function textsOf(index: WorkspaceIndex): Promise<WorkspaceTexts> {
  const ctx = index.resolutionCtx();
  const listed = (await workspaceFiles(index)).map(path => index.filesOnDisk.uriOf(path));
  const uris = new Set([...listed, ...index.getAllEntries().map(({ uri }) => uri)]);
  const read = memoize(async (uri: string) => await readDocument(index, uri) ?? "");
  return {
    files: [...uris].filter(uri => !isLibraryFile(ctx, uri) && !isSymbolPage(uri)).sort(),
    read,
    sourceOf: async uri => receiverSourceOf(uri, await read(uri)),
  };
}

/** The file a path leads to from the file it is in, or null. */
export async function fileAt(index: WorkspaceIndex, fromUri: string, { path, use }: Pick<WrittenPath, "path" | "use">): Promise<string | null> {
  const { resolver } = index.resolutionCtx();
  const from = uriToPath(fromUri);
  const find: Record<PathUse, () => ReturnType<typeof resolver.resolveInclude>> = {
    beside: () => resolver.resolveInclude(path, false, from),
    system: () => resolver.resolveInclude(path, true, from),
    program: () => resolver.resolveInherit(`"${path}"`, true, from),
    unknown: async () => null,
    read: async () => null,
  };
  return (await find[use]())?.uri ?? null;
}

const LINKED = " names a symbolic link to the file, or the file that the link leads to.";

type Leads = "yes" | "link" | "no";

/** Is what a path or name leads to the file at `path`? Both can be the same through a link of which only one is renamed. */
function leadsTo(target: string, path: string): Leads {
  if (canonicalUri(target) === canonicalUri(pathToUri(path))) return "yes";
  return normalizeUri(target) === normalizeUri(pathToUri(path)) ? "link" : "no";
}

function whyUnknown({ path, use }: WrittenPath, isFound: boolean): string {
  if (use === "read") return ` has "${path}" in a string that becomes a program or a path when the program runs.`;
  if (use === "unknown") return ` has "${path}" in a string, and what the program does with it is not known.`;
  return isFound ? ` names "${path}" in pieces or with an escape.` : ` names "${path}", which leads nowhere that the server finds.`;
}

/** Where the name of the file stands, each place once. */
export function placesOf({ found, paths }: FileMentions): Spelling[] {
  const all = [...(found?.uses ?? []).map(({ uri, ref }) => ({ uri, ...ref.loc })), ...paths.map(({ uri, at }) => ({ uri, ...at }))];
  return [...new Map(all.map(place => [keyOf(place.uri, place), place])).values()];
}

/**
 * What names a file (ADR 0066): code by its name, as in `Dog()` and
 * `.Near.Box b;`, and strings by its path, as in `inherit "dog.pike";`.
 *
 * Each place that spells the name leads to the file, leads elsewhere, or
 * cannot be decided. For the last there is a reason, which names the place.
 */

import type { CancellationToken } from "vscode-jsonrpc";
import { basename, dirname, extname } from "node:path";
import type { Reference } from "./symbolTable";
import type { WorkspaceIndex } from "./workspaceIndex";
import type { ResolutionContext } from "./workspaceResolution";
import { readDocument } from "./accessResolver";
import { getCSymbolPagesPath } from "./cachePaths";
import { isIdentifier, isNameCharacter } from "./identifierText";
import { isLibraryFile } from "./libraryFiles";
import { modulePathAtPosition } from "./modulePathText";
import { bindModulePath, targetOf } from "./nameBinding";
import { protectedNames } from "./navigationRefactoring";
import { occurrencesOfFile, type Doubt, type Occurrences, type Use } from "./occurrences";
import { pathsTo, type PathUse, type WrittenPath } from "./pathsInText";
import type { SourceFile } from "./programPaths";
import { receiverSourceOf } from "./receiverText";
import { doubtfulPlaces, placeOfUse } from "./renameRefusal";
import { unrecordedSpelling, type Spelling } from "./renameText";
import { RequestTurn } from "../util/requestTurn";
import { normalizeUri, uriToPath } from "../util/uri";
import { isInside } from "../util/workspaceFolders";

export interface PathMention extends WrittenPath { uri: string }

export interface FileMentions {
  /** The uses in code, and where they were looked for. Null for a file that code cannot name. */
  found: Occurrences | null;
  /** The paths that lead to the file. */
  paths: PathMention[];
  /** Why one place more cannot be decided, or null. */
  doubt: string | null;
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
  index: WorkspaceIndex, path: string, token?: CancellationToken,
): Promise<FileMentions> {
  const uri = normalizeUri(index.filesOnDisk.uriOf(path));
  const { paths, doubt } = await inStrings(index, uri, path, token);
  // One doubt decides, and the code takes the longer search.
  if (doubt !== null || !hasModuleName(path)) return { found: null, paths, doubt };
  const code = await usesInCode(index, uri, path, token);
  return { found: code.found, paths, doubt: doubtInCode(index, code) };
}

export function namesFile({ found, paths, doubt }: FileMentions): boolean {
  return doubt !== null || paths.length > 0 || (found !== null && found.uses.length > 0);
}

// ---------------------------------------------------------------------------
// In code
// ---------------------------------------------------------------------------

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
  const relative = await relativeNames(index, files, uri, name);
  const isMember = dirname(path).endsWith(".pmod");
  const isBuiltin = protectedNames.has(name);
  const found: Occurrences = {
    ...all, files,
    uses: [...all.uses.filter(use => !isSymbolPage(use.uri) && !relative.has(keyOf(use.uri, use.ref.loc))),
      ...[...relative.values()].filter(({ isOurs }) => isOurs)],
    doubts: all.doubts.filter(each => !isSymbolPage(each.uri) && !relative.has(keyOf(each.uri, each.ref.loc)) &&
      (isMember || !OF_MEMBER.has(each.doubt)) && !(isBuiltin && OF_NOTHING.has(each.doubt))),
  };
  return { found, unread: await unrecordedSpelling(index, found, place => relative.has(keyOf(place.uri, place))) };
}

function doubtInCode(index: WorkspaceIndex, { found: { name, doubts }, unread }: UsesInCode): string | null {
  if (doubts.length > 0) return doubtfulPlaces(index, name, doubts);
  return unread && `${placeOfUse(index, unread.uri, unread)} spells "${name}" in code that could not be read.`;
}

/**
 * The names that end a path with a dot in front, such as the `Near` of
 * `.Near.f()`: only the folder of the file they are in has them. No symbol
 * table says so, so they are read off the text, as Go to Definition does.
 */
async function relativeNames(
  index: WorkspaceIndex, files: readonly SourceFile[], uri: string, name: string,
): Promise<Map<string, Use & { isOurs: boolean }>> {
  const names = new Map<string, Use & { isOurs: boolean }>();
  const ctx = index.resolutionCtx();
  for (const file of files) {
    const text = await readDocument(index, file.uri);
    if (!text?.includes(name)) continue;
    for (const [line, code] of receiverSourceOf(file.uri, text).code.split("\n").entries()) {
      for (const character of wordsIn(code, name)) {
        const path = modulePathAtPosition(code, character);
        if (!path?.startsWith(".")) continue;
        const ref: Reference = { name, loc: { line, character }, kind: "dot_access", resolvesTo: null, confidence: "high" };
        names.set(keyOf(file.uri, ref.loc), { uri: file.uri, ref, isOurs: await leadsTo(ctx, path, file.uri, name) === uri });
      }
    }
  }
  return names;
}

/** The file a path leads to; null when it is something in a file. */
async function leadsTo(ctx: ResolutionContext, path: string, fromUri: string, name: string): Promise<string | null> {
  const entity = await bindModulePath(ctx, path, fromUri, new Map());
  if (entity?.kind !== "file") return null;
  const target = targetOf(entity, name);
  return target && normalizeUri(target.uri);
}

function* wordsIn(code: string, name: string): Generator<number> {
  for (let at = code.indexOf(name); at >= 0; at = code.indexOf(name, at + 1)) {
    if (!isNameCharacter(code[at - 1] ?? " ") && !isNameCharacter(code[at + name.length] ?? " ")) yield at;
  }
}

/** A page that the server wrote for a symbol of C is no program. */
function isSymbolPage(uri: string): boolean {
  return isInside(getCSymbolPagesPath(), uriToPath(uri));
}

// ---------------------------------------------------------------------------
// In strings
// ---------------------------------------------------------------------------

/** The paths that lead to the file, and the first of which nobody can tell. */
async function inStrings(
  index: WorkspaceIndex, uri: string, path: string, token: CancellationToken | undefined,
): Promise<{ paths: PathMention[]; doubt: string | null }> {
  const extension = extname(path);
  const name = basename(path, extension);
  const turn = new RequestTurn(token);
  const paths: PathMention[] = [];
  let doubt: string | null = null;
  for (const file of filesOf(index)) {
    const text = await readDocument(index, file);
    if (!text?.includes(name)) continue;
    await turn.next();
    for (const written of pathsTo(receiverSourceOf(file, text), name, extension)) {
      const target = await fileAt(index, file, written);
      if (target === uri) paths.push({ ...written, uri: file });
      if (target === null) doubt ??= unknownPath(index, file, written, basename(path));
    }
  }
  return { paths, doubt };
}

/** The files that can name one of the workspace, by name: in the same order every time. */
export function filesOf(index: WorkspaceIndex): string[] {
  const ctx = index.resolutionCtx();
  return index.getAllEntries().map(({ uri }) => uri).filter(uri => !isLibraryFile(ctx, uri) && !isSymbolPage(uri)).sort();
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
  const target = await find[use]();
  return target && normalizeUri(target.uri);
}

function unknownPath(index: WorkspaceIndex, uri: string, { at, path, use }: WrittenPath, fileName: string): string {
  const place = placeOfUse(index, uri, at);
  if (use === "read") return `${place} has "${path}" in a string that becomes a program or a path when the program runs.`;
  return use === "unknown"
    ? `${place} has "${fileName}" in a string, and what the program does with it is not known.`
    : `${place} names "${path}", which leads nowhere that the server finds.`;
}

/** Where the name of the file stands, each place once. */
export function placesOf({ found, paths }: FileMentions): Spelling[] {
  const all = [...(found?.uses ?? []).map(({ uri, ref }) => ({ uri, ...ref.loc })), ...paths.map(({ uri, at }) => ({ uri, ...at }))];
  return [...new Map(all.map(place => [keyOf(place.uri, place), place])).values()];
}

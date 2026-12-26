/**
 * Why the new name of a file does not fit the workspace, or null (ADR 0066).
 *
 * Another file can have the name already, or something nearer than a module
 * can at a place that would get it. And a file on the module path is seen by
 * every program: a `Gmp.pmod` in a workspace breaks Pike's own modules, with
 * nothing that names it.
 */

import type { CancellationToken } from "vscode-jsonrpc";
import { existsSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import type { WorkspaceIndex } from "./workspaceIndex";
import { fileAt, hasModuleName, namesFile, usesInCode, type FileMentions, type PathMention, type WorkspaceTexts } from "./fileMentions";
import { dottedPathTo } from "./modulePathText";
import { bindName, fileEntity, memberOf, placeOfReference } from "./nameBinding";
import { wordsIn } from "./identifierText";
import { isHeader } from "./nameReach";
import { newNameRefusal } from "./newNameRefusal";
import { protectedNames, stdlibModules } from "./navigationRefactoring";
import type { Occurrences } from "./occurrences";
import { FileName, importsOf, pathsTo, type Reach } from "./pathsInText";
import { PIKE_KEYWORDS } from "./pikeKeywords";
import { isAccess } from "./query";
import { placeOfUse } from "./renameRefusal";
import type { Spelling } from "./renameText";
import { mayHide } from "./stringLiterals";
import { validateRenameName } from "./rename";
import { RequestTurn } from "../util/requestTurn";
import { canonicalUri, normalizeUri, pathToUri, uriToPath } from "../util/uri";
import { isInside, shownPath } from "../util/workspaceFolders";

interface Move { index: WorkspaceIndex; texts: WorkspaceTexts; from: string; to: string }
interface Check extends Move { mentions: FileMentions }

/** How far around a name an arrow or `::` stands. */
const AROUND_CHARS_MAX = 40;
/** How far before a label its `inherit` stands. */
const INHERIT_CHARS_MAX = 500;
/** Only what a string says where it is: `resolv("Lynx")`. */
const NO_REACH: Reach = { loads: false, readsFiles: false, indexesFolder: false, includesMacro: false };
const isMember = (path: string): boolean => dirname(path).endsWith(".pmod");
const isOnModulePath = ({ pikePaths }: WorkspaceIndex, path: string): boolean => pikePaths.modulePaths.some(each => resolve(each) === dirname(path));
const stemOf = (path: string): string => basename(path, extname(path));

export async function newFileNameRefusal(check: Check, token?: CancellationToken): Promise<string | null> {
  const { index, from, to, mentions: { found, paths } } = check;
  return takenBeside(check) ?? await takenOnPath(check) ??
    (namesFile(check.mentions) ? unreadable(check) : null) ??
    (found && found.uses.length > 0 ? await notInCode(check, found) : null) ??
    (found && hasModuleName(to) && (found.uses.length > 0 || isMember(from)) ? await newNameRefusal(index, found, stemOf(to), token) : null) ??
    await takenAsLabel(check, token) ?? await otherFileAt(check, paths) ?? await foundBySomething(check, token);
}

/** Why the place that a file or folder gets, which nothing names, does not fit: in another folder, or with another extension. */
export async function newPlaceRefusal(move: Move, token?: CancellationToken): Promise<string | null> {
  return takenBeside(move) ?? await takenOnPath(move) ?? await foundBySomething(move, token);
}

/** What would find the file by its new name, and found something else or nothing. */
async function foundBySomething(move: Move, token?: CancellationToken): Promise<string | null> {
  return await usedInCode(move, token) ?? await usedAroundFolder(move, token) ?? await pathsThatWouldLead(move, token);
}

/** `X.pmod` hides `X.pike`, and `inherit "x"` finds `x.pike` first. */
function takenBeside({ index, from, to }: Move): string | null {
  // On a disk that does not tell `Dog.pike` from `dog.pike`, both are the file itself.
  const isRespelled = to.toLowerCase() === from.toLowerCase();
  const besides = /\.(?:pike|pmod)$/.test(to) ? [".pike", ".pmod", ".so"].map(extension => join(dirname(to), stemOf(to) + extension)) : [to];
  const taken = besides.find(path => path !== from && existsSync(path) && !(isRespelled && path === to));
  return taken === undefined ? null : `There is ${shownPath(index.workspaceRoot, taken)} already.`;
}

/**
 * Pike ends a path at a quote or, in `<>`, at `>`, and reads `\` as an escape.
 * Letters outside ASCII reach the file only after the right `#charset`, and in
 * a cast only without it. And Pike adds no `.pike` to a path that ends in one.
 */
function unreadable({ from, to, mentions: { paths } }: Check): string | null {
  const name = stemOf(to);
  if (/\.(?:pike|so)$/.test(name) && paths.some(({ path }) => !path.endsWith(extname(from)))) {
    return `Pike does not find the file as "${name}", without the extension.`;
  }
  return /^[ !#-;=?-[\]-~]*$/.test(name) ? null : `Pike cannot read "${name}" in every line that names the file.`;
}

/** A module that programs find by the name now. */
async function takenOnPath({ index, from, to }: Move): Promise<string | null> {
  if (!hasModuleName(to)) return null;
  const name = stemOf(to);
  const directory = dirname(to);
  const ctx = index.resolutionCtx();
  const isOther = (uri: string | null | undefined): uri is string => uri != null && !isInside(from, uriToPath(uri));
  if (isMember(to)) {
    const module = await ctx.resolver.findDirectoryModulePmod(pathToUri(to));
    const member = module ? await memberOf(ctx, fileEntity(module), name) : null;
    const taken = member?.uri ?? await ctx.resolver.resolveSubModule(`${pathToUri(directory)}/`, name);
    return isOther(taken) ? `${basename(directory, ".pmod")} has a "${name}" already, in ${shownPath(index.workspaceRoot, uriToPath(taken))}.` : null;
  }
  if (!isOnModulePath(index, to)) return null;
  // Pike finds a `this.pike` where a program means itself, and takes a `class.pike` for nothing.
  const invalid = PIKE_KEYWORDS.has(name) ? null : validateRenameName(name);
  if (invalid) return invalid;
  if (stdlibModules.has(name)) return `"${name}" is a module of Pike.`;
  const module = (await ctx.resolver.resolveModule(name, from))?.uri;
  return isOther(module) ? `"${name}" is a module already, in ${shownPath(index.workspaceRoot, uriToPath(module))}.` : null;
}

/** Something nearer than the file at a place that would get the name. */
async function notInCode({ index, to }: Check, { files, uses }: Occurrences): Promise<string | null> {
  const name = stemOf(to);
  const invalid = validateRenameName(name);
  if (invalid) return `Code names the file, and ${invalid.replace(/^New name cannot/, "a name cannot")}`;
  if (protectedNames.has(name)) return `Code names the file, and "${name}" is a builtin of Pike.`;
  const tables = new Map(files.map(({ uri, table }) => [uri, table]));
  for (const { uri, ref } of uses) {
    const table = tables.get(uri);
    if (!table || isAccess(ref)) continue;
    const other = await bindName(index.resolutionCtx(), placeOfReference(table, uri, ref), name);
    if (other) return `"${name}" means something else at ${placeOfUse(index, uri, ref.loc)}, which names the file.`;
  }
  return null;
}

/**
 * `inherit "dog";` and `inherit Dog;` make the file `dog::` and `Dog::` too,
 * and Pike takes the last of two inherits with one label. So neither may the
 * file take a `cat::` that is asked for, nor another `cat` what `dog::` asks for.
 */
async function takenAsLabel(check: Check, token?: CancellationToken): Promise<string | null> {
  const { index, texts, from, to } = check;
  const turn = new RequestTurn(token);
  if (!hasModuleName(to) || !await isLabel(check, turn)) return null;
  const [old, name] = [stemOf(from), stemOf(to)];
  let isAsked = false;
  let other: Spelling | null = null;
  for (const uri of texts.files) {
    await turn.next();
    const text = await texts.read(uri);
    if (!text.includes(name) && !text.includes(old)) continue;
    const source = await texts.sourceOf(uri);
    const { code } = source;
    isAsked ||= isWordBefore(code, old, /^\s*::/);
    for (const offset of wordsIn(code, name)) {
      await turn.next();
      const place = { uri, ...source.locationOf(offset) };
      if (/^\s*::/.test(after(code, offset, name))) return usedAlready(index, to, place);
      if (/^\s*;/.test(after(code, offset, name)) && /\binherit\b[^;{}]*$/.test(code.slice(Math.max(0, offset - INHERIT_CHARS_MAX), offset))) other ??= place;
    }
  }
  return isAsked && other ? `"${name}" is the name of another inherit already, at ${placeOfUse(index, other.uri, other)}.` : null;
}

const after = (code: string, offset: number, name: string): string => code.slice(offset + name.length, offset + name.length + AROUND_CHARS_MAX);

function isWordBefore(code: string, name: string, what: RegExp): boolean {
  // Bounded: each word is a part of the text.
  for (const offset of wordsIn(code, name)) if (what.test(after(code, offset, name))) return true;
  return false;
}

/** Does an `inherit` give the file its own name as the label? One with another, `inherit Dog : d;`, does not; what a macro does is not known. */
async function isLabel({ texts, from, mentions: { found, paths } }: Check, turn: RequestTurn): Promise<boolean> {
  const name = stemOf(from);
  const uses = found?.uses ?? [];
  if (uses.some(({ ref }) => ref.inMacro)) return true;
  for (const { uri, at } of [...paths.filter(({ path }) => path === name), ...uses.map(({ uri, ref }) => ({ uri, at: ref.loc }))]) {
    await turn.next();
    const source = await texts.sourceOf(uri);
    // The quote after a path is masked with it.
    if (/^0?\s*;/.test(after(source.code, source.offsetOf(at), name))) return true;
  }
  return false;
}

/** Code that has the name already, where nothing declares it: `#if constant(Shapes)`. */
async function usedInCode({ index, from, to }: Move, token?: CancellationToken): Promise<string | null> {
  if (!hasModuleName(to) || !(isMember(to) || isOnModulePath(index, to))) return null;
  const { found: { doubts: [doubt] }, unread } = await usesInCode(index, canonicalUri(pathToUri(from)), to, token);
  const place = doubt ? { uri: doubt.uri, ...doubt.ref.loc } : unread;
  return place && usedAlready(index, to, place);
}

const usedAlready = (index: WorkspaceIndex, to: string, place: Spelling): string =>
  `"${stemOf(to)}" is already used at ${placeOfUse(index, place.uri, place)}, and could come to mean the file there.`;

/**
 * Code that looks in the file's folder for the name: `#if constant(.Lynx)`, or
 * `Lynx` in a file that imports the folder, where the import comes before a
 * builtin and before every other module.
 */
async function usedAroundFolder({ index, texts, to }: Move, token?: CancellationToken): Promise<string | null> {
  if (!hasModuleName(to)) return null;
  const name = stemOf(to);
  const turn = new RequestTurn(token);
  const importsFolder = await importersOf(index, texts, dirname(to), turn);
  for (const uri of texts.files) {
    await turn.next();
    if (!(await texts.read(uri)).includes(name)) continue;
    const source = await texts.sourceOf(uri);
    for (const offset of wordsIn(source.code, name)) {
      await turn.next();
      const path = dottedPathTo(source.code, offset, name);
      const isBare = !/(?:->\??|\?->|::|\.)\s*$/.test(source.code.slice(Math.max(0, offset - AROUND_CHARS_MAX), offset));
      const isUsed = path?.includes(".") ? await isFolder(index, uri, path.slice(0, -name.length - 1), dirname(to)) : isBare && importsFolder(uri);
      if (isUsed) return usedAlready(index, to, { uri, ...source.locationOf(offset) });
    }
  }
  return null;
}

/** Which files get the modules of a folder as names of their own. A header can be in any that does. */
async function importersOf(index: WorkspaceIndex, texts: WorkspaceTexts, folder: string, turn: RequestTurn): Promise<(uri: string) => boolean> {
  const importers = new Set<string>();
  for (const uri of texts.files) {
    await turn.next();
    if (!/\bimport\b/.test(await texts.read(uri))) continue;
    for (const path of new Set(importsOf(await texts.sourceOf(uri)))) {
      await turn.next();
      const found = path === "." ? pathToUri(dirname(uriToPath(uri))) : (await index.resolutionCtx().resolver.resolveImport(path, uriToPath(uri)))?.uri;
      // One that leads nowhere can be this one too, by a macro or another module path.
      if (found === undefined || isSameFolder(found, folder)) importers.add(uri);
    }
  }
  return uri => importers.has(uri) || (importers.size > 0 && isHeader(uri));
}

/** Does a module path, or nothing for the folder of the file itself, lead to the folder? */
async function isFolder(index: WorkspaceIndex, uri: string, path: string, folder: string): Promise<boolean> {
  if (path === "") return isSameFolder(pathToUri(dirname(uriToPath(uri))), folder);
  return isSameFolder((await index.resolutionCtx().resolver.resolveModule(path, uriToPath(uri)))?.uri, folder);
}

/** A module folder is its module.pmod, or ends in a slash when it has none. */
function isSameFolder(uri: string | undefined, folder: string): boolean {
  if (uri === undefined) return false;
  const real = normalizeUri(uri.replace(/\/(?:module\.pmod)?$/, ""));
  return real === normalizeUri(pathToUri(folder));
}

/** A path that would lead to another file than the renamed one: one of a search path. */
async function otherFileAt({ index, from, to }: Check, paths: readonly PathMention[]): Promise<string | null> {
  for (const mention of paths) {
    const path = respelled(mention.path, from, to);
    const other = await fileAt(index, mention.uri, { path, use: mention.use });
    if (other) return `${placeOfUse(index, mention.uri, mention.at)} would name ${shownPath(index.workspaceRoot, uriToPath(other))}.`;
  }
  return null;
}

function respelled(path: string, from: string, to: string): string {
  const extension = path.endsWith(extname(from)) ? extname(from) : "";
  return path.slice(0, path.length - extension.length - stemOf(from).length) + stemOf(to) + extension;
}

/** A path with the new name that leads elsewhere or nowhere now, and would find the renamed file. */
async function pathsThatWouldLead({ index, texts, to }: Move, token?: CancellationToken): Promise<string | null> {
  const { resolver, resolver: { includePaths } } = index.resolutionCtx();
  const extension = extname(to);
  const name = new FileName(stemOf(to), extension);
  const turn = new RequestTurn(token);
  for (const uri of texts.files) {
    await turn.next();
    const text = await texts.read(uri);
    if (!text.includes(name.stem) && !mayHide(text, name.stem)) continue;
    for (const written of pathsTo(await texts.sourceOf(uri), name, NO_REACH)) {
      await turn.next();
      if (!written || written.use === "unknown") continue;
      const { path, use, at } = written;
      if (use === "read") return usedAlready(index, to, { uri, ...at });
      const searched = [...(use === "system" ? [] : [dirname(uriToPath(uri))]),
        ...(use === "program" ? index.pikePaths.programPaths : use === "system" ? includePaths : []), ...resolver.workspaceRoot];
      const file = path.endsWith(extension) ? path : path + extension;
      if (use !== "system" && existsSync(resolve(dirname(uriToPath(uri)), file))) continue;
      if (searched.some(directory => resolve(directory, file) === to)) {
        return `${placeOfUse(index, uri, at)} names "${path}", and would find this file.`;
      }
    }
  }
  return null;
}

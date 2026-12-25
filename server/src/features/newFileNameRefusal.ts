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
import { readDocument } from "./accessResolver";
import { fileAt, filesOf, hasModuleName, namesFile, usesInCode, type FileMentions, type PathMention } from "./fileMentions";
import { bindName, placeOfReference } from "./nameBinding";
import { newNameRefusal } from "./newNameRefusal";
import { protectedNames, stdlibModules } from "./navigationRefactoring";
import type { Occurrences } from "./occurrences";
import { pathsTo } from "./pathsInText";
import { PIKE_KEYWORDS } from "./pikeKeywords";
import { isAccess } from "./query";
import { receiverSourceOf } from "./receiverText";
import { placeOfUse } from "./renameRefusal";
import { validateRenameName } from "./rename";
import { normalizeUri, pathToUri, uriToPath } from "../util/uri";
import { shownPath } from "../util/workspaceFolders";

interface Check { index: WorkspaceIndex; from: string; to: string; mentions: FileMentions }

const isMember = (path: string): boolean => dirname(path).endsWith(".pmod");
const isOnModulePath = ({ pikePaths }: WorkspaceIndex, path: string): boolean => pikePaths.modulePaths.some(each => resolve(each) === dirname(path));
const stemOf = (path: string): string => basename(path, extname(path));

export async function newFileNameRefusal(check: Check, token?: CancellationToken): Promise<string | null> {
  const { index, from, to, mentions: { found, paths } } = check;
  return takenBeside(check) ?? await takenOnPath(check) ??
    (namesFile(check.mentions) ? unreadable(stemOf(to)) : null) ??
    (found && found.uses.length > 0 ? await notInCode(check, found) : null) ??
    (found && hasModuleName(to) && (found.uses.length > 0 || isMember(from)) ? await newNameRefusal(index, found, stemOf(to), token) : null) ??
    await usedInCode(check, token) ??
    await otherFileAt(check, paths) ?? await pathsThatWouldLead(check);
}

/** `X.pmod` hides `X.pike`, and `inherit "x"` finds `x.pike` first. */
function takenBeside({ index, from, to }: Check): string | null {
  // On a disk that does not tell `Dog.pike` from `dog.pike`, both are the file itself.
  const isRespelled = to.toLowerCase() === from.toLowerCase();
  const besides = /\.(?:pike|pmod)$/.test(to) ? [".pike", ".pmod", ".so"].map(extension => join(dirname(to), stemOf(to) + extension)) : [to];
  const taken = besides.find(path => existsSync(path) && !(isRespelled && path === to));
  return taken === undefined ? null : `There is ${shownPath(index.workspaceRoot, taken)} already.`;
}

/**
 * Pike ends a path at a quote or, in `<>`, at `>`, and reads `\` as an escape.
 * Letters outside ASCII reach the file only after the right `#charset`, and in
 * a cast only without it.
 */
function unreadable(name: string): string | null {
  return /^[ !#-;=?-[\]-~]*$/.test(name) ? null : `Pike cannot read "${name}" in every line that names the file.`;
}

/** A module that programs find by the name now. */
async function takenOnPath({ index, from, to }: Check): Promise<string | null> {
  if (!hasModuleName(to)) return null;
  const name = stemOf(to);
  const directory = dirname(from);
  const { resolver } = index.resolutionCtx();
  if (isMember(from)) {
    const member = await resolver.resolveSubModule(`${pathToUri(directory)}/`, name);
    return member && `${basename(directory, ".pmod")} has a "${name}" already, in ${shownPath(index.workspaceRoot, uriToPath(member))}.`;
  }
  if (!isOnModulePath(index, from)) return null;
  // Pike finds a `this.pike` where a program means itself, and takes a `class.pike` for nothing.
  const invalid = PIKE_KEYWORDS.has(name) ? null : validateRenameName(name);
  if (invalid) return invalid;
  if (stdlibModules.has(name)) return `"${name}" is a module of Pike.`;
  const module = await resolver.resolveModule(name, from);
  return module && `"${name}" is a module already, in ${shownPath(index.workspaceRoot, uriToPath(module.uri))}.`;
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

/** Code that has the name already, where nothing declares it: `#if constant(Shapes)`. */
async function usedInCode({ index, from, to }: Check, token?: CancellationToken): Promise<string | null> {
  if (!hasModuleName(to) || !(isMember(from) || isOnModulePath(index, from))) return null;
  const { found: { doubts: [doubt] }, unread } = await usesInCode(index, normalizeUri(index.filesOnDisk.uriOf(from)), to, token);
  const place = doubt ? { uri: doubt.uri, ...doubt.ref.loc } : unread;
  return place && `"${stemOf(to)}" is already used at ${placeOfUse(index, place.uri, place)}, and could come to mean the file there.`;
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
async function pathsThatWouldLead({ index, to }: Check): Promise<string | null> {
  const { resolver, resolver: { includePaths } } = index.resolutionCtx();
  const [name, extension] = [stemOf(to), extname(to)];
  for (const uri of filesOf(index)) {
    const text = await readDocument(index, uri);
    if (!text?.includes(name)) continue;
    for (const { path, use, at } of pathsTo(receiverSourceOf(uri, text), name, extension)) {
      if (use === "unknown" || use === "read") continue;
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

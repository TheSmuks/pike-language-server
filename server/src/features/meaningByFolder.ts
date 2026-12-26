/**
 * Names that mean one file for a program of one workspace folder and another
 * file for a program of the next (ADR 0062).
 *
 * Pike looks names up on the paths of the program it runs, in every file that
 * the program uses. The index looks them up as the folder of the file they are
 * written in does. The two part where folders have a module, header or program
 * of the same name: with a `Util.pmod` in `a` and in `b`, the `Util` written in
 * `a/Foo.pmod` is `a/Util.pmod` for a program in `a`, and `b/Util.pmod` for one
 * in `b` that uses `Foo`. No set of edits is right for both, so a rename that
 * can meet such a name is refused.
 *
 * Read from the text, which errs towards refusing: a name in code that a module
 * path has counts as that module, whatever it is there.
 */

import type { CancellationToken } from "vscode-jsonrpc";
import { readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import type { Occurrences } from "./occurrences";
import type { WorkspaceIndex } from "./workspaceIndex";
import { workspaceFiles } from "./backgroundIndex";
import { readDocument } from "./accessResolver";
import { NAME_CHARACTER } from "./identifierText";
import { isLibraryFile } from "./libraryFiles";
import { isHeader } from "./nameReach";
import { BEFORE_PATH, BEFORE_PATH_CHARS_MAX, INCLUDE, stringsOf } from "./pathsInText";
import { receiverSourceOf } from "./receiverText";
import type { ResolutionContext } from "./workspaceResolution";
import { memoize } from "../util/memoize";
import { RequestTurn } from "../util/requestTurn";
import { normalizeUri, uriToPath } from "../util/uri";
import { folderOf, foldersOf, isInside, shownPath } from "../util/workspaceFolders";

/** A module path in code: `Util.Box`, `.Near`. Not what stands after `->`, `.` or `::`. */
const MODULE_PATH = /(?=[.\p{L}_])(?<![\p{L}\p{M}\p{N}_.:]|->\s*)\.?[\p{L}_][\p{L}\p{M}\p{N}_]*(?:\s*\.\s*[\p{L}_][\p{L}\p{M}\p{N}_]*)*/gu;

/** A name in `file` that leads to a file for programs of the file's own folder, and to a file for those of `folder`. */
interface Meaning { file: string; inOwnFolder: string | null; forOthers: string | null; folder: string }

/** Why programs of another folder could take the renamed name for something else, or null. */
export async function otherFolderRefusal(index: WorkspaceIndex, found: Occurrences, newName?: string): Promise<string | null> {
  if (foldersOf(index.workspaceRoot).length < 2) return null;
  const reader = new FolderReader(index, await moduleNames(index), new RequestTurn(undefined));
  const words = new RegExp(`(?<!${NAME_CHARACTER})(?:${[found.name, newName ?? found.name].join("|")})(?!${NAME_CHARACTER})`, "u");
  for (const folder of await reader.folders()) {
    for (const [meaning, users] of await reader.ambiguousFor(folder)) {
      // The name has to be both in what the two meanings lead to and where such a meaning can be used.
      const declaring = await reader.behind(meaning);
      const isPossible = await reader.anySpells(found.isOwnText ? declaring.filter(isHeader) : declaring, words) &&
        await reader.anySpells(users, words);
      if (isPossible) return messageFor(index, found.name, meaning);
    }
  }
  return null;
}

/** Why programs of two folders take a name for two files of which `uri` is one, or null. */
export async function fileOfOneFolder(index: WorkspaceIndex, uri: string, token?: CancellationToken): Promise<string | null> {
  if (foldersOf(index.workspaceRoot).length < 2) return null;
  const reader = new FolderReader(index, await moduleNames(index), new RequestTurn(token));
  for (const folder of await reader.folders()) {
    for (const meaning of (await reader.ambiguousFor(folder)).keys()) {
      if (meaning.inOwnFolder === uri || meaning.forOthers === uri) return twoMeanings(index, meaning);
    }
  }
  return null;
}

function messageFor(index: WorkspaceIndex, name: string, meaning: Meaning): string {
  return `${twoMeanings(index, meaning)} "${name}" can be the one or the other there, so nothing was changed. Rename one of these files first.`;
}

function twoMeanings({ workspaceRoot }: WorkspaceIndex, { file, inOwnFolder, forOthers, folder }: Meaning): string {
  const shown = (uri: string | null): string => uri === null ? "nothing" : shownPath(workspaceRoot, uriToPath(uri));
  const programs = (of: string): string => of === "" ? "programs outside the workspace" : `programs in ${basename(of)}`;
  return `Folders of the workspace have files of the same name: what ${shown(file)} names is ${shown(inOwnFolder)} for ` +
    `${programs(folderOf(workspaceRoot, uriToPath(file)) ?? "")}, and ${shown(forOthers)} for ${programs(folder)}.`;
}

/** The first part of every module that is not Pike's own. */
async function moduleNames({ pikePaths: { pikeHome, modulePaths } }: WorkspaceIndex): Promise<Set<string>> {
  const names = new Set<string>();
  for (const path of modulePaths) {
    if (pikeHome && isInside(pikeHome, path)) continue;
    // A path of the settings need not exist.
    const entries = await readdir(path).catch(() => []);
    for (const entry of entries) {
      const stem = /^(.+)\.(?:pmod|pike)$/.exec(entry)?.[1];
      if (stem) names.add(stem).add(stem.replaceAll("-", "_"));
    }
  }
  return names;
}

/** What the files of the workspace name, as a program of each folder sees it. For one query. */
class FolderReader {
  private readonly ctx: ResolutionContext;

  constructor(private readonly index: WorkspaceIndex, private readonly modules: ReadonlySet<string>, private readonly turn: RequestTurn) {
    this.ctx = index.resolutionCtx();
  }

  private readonly files = memoize(async (): Promise<string[]> => [...new Set([
    ...(await workspaceFiles(this.index)).map(path => this.index.filesOnDisk.uriOf(path)),
    ...this.index.getAllEntries().map(({ uri }) => uri),
  ])].filter(uri => !isLibraryFile(this.ctx, uri)));

  /** `""` for what lies in no folder. */
  private folderOf(uri: string): string { return folderOf(this.index.workspaceRoot, uriToPath(uri)) ?? ""; }

  async folders(): Promise<Set<string>> {
    return new Set((await this.files()).map(uri => this.folderOf(uri)));
  }

  private readonly source = memoize(async (uri: string) => {
    const text = isLibraryFile(this.ctx, uri) || uri.endsWith("/") ? null : await readDocument(this.index, uri);
    return receiverSourceOf(uri, text ?? "");
  });

  /** Does the code or a string of one of the files have one of the words? */
  async anySpells(uris: Iterable<string>, words: RegExp): Promise<boolean> {
    for (const uri of uris) {
      await this.turn.next();
      const source = await this.source(uri);
      if (!words.test(source.text)) continue;
      if (words.test(source.code) || stringsOf(source).some(({ string }) => words.test(string))) return true;
    }
    return false;
  }

  /** What a file names, for programs of a folder. */
  private readonly named = memoize(async (uri: string, folder: string): Promise<Meaning[]> => {
    await this.turn.next();
    const { resolver } = this.ctx;
    const path = uriToPath(uri);
    // A file of that folder, which has the folder's own paths first.
    const other = folder === this.folderOf(uri) ? path : join(folder || "/", "_");
    const meanings: Meaning[] = [];
    const add = (inOwnFolder: string | null, forOthers: string | null): void => {
      const [own, others] = [inOwnFolder, forOthers ?? inOwnFolder].map(target => target && normalizeUri(target));
      if (own !== null || others !== null) meanings.push({ file: uri, inOwnFolder: own, forOthers: others, folder });
    };
    const source = await this.source(uri);
    const { text, code } = source;
    for (const module of this.modulesIn(code)) {
      const isRelative = module.startsWith(".");
      const [own, others] = await Promise.all([path, isRelative ? path : other].map(async from => (await resolver.resolveInherit(module, false, from))?.uri ?? null));
      add(own, others);
      // `import Net;` makes all its modules names of the file.
      for (const each of await this.childrenOf(own, others)) add(...each);
    }
    for (const { index: at, 1: system, 2: beside } of text.matchAll(INCLUDE)) {
      if (code[at + text.slice(at).indexOf("#")] !== "#") continue;
      const [own, others] = await Promise.all([path, beside ? path : other].map(async from => (await resolver.resolveInclude(system ?? beside, !beside, from))?.uri ?? null));
      add(own, others);
    }
    for (const { at, quoted, string } of stringsOf(source)) {
      const before = code.slice(Math.max(0, at - BEFORE_PATH_CHARS_MAX), at);
      if (!/\.(?:pike|pmod)$/.test(string) && !BEFORE_PATH.test(before)) continue;
      const own = await resolver.resolveInherit(quoted, true, path);
      add(own?.uri ?? null, own?.source === "relative" ? own.uri : (await resolver.resolveInherit(quoted, true, other))?.uri ?? null);
      const directory = await resolver.resolveImport(quoted, path);
      for (const each of await this.childrenOf(directory?.uri ?? null, directory?.uri ?? null)) add(...each);
    }
    const around = await resolver.findDirectoryModulePmod(uri);
    add(around, around);
    return meanings;
  });

  private modulesIn(code: string): Set<string> {
    const paths = [...code.matchAll(MODULE_PATH)].map(([path]) => path.replace(/\s+/g, ""));
    return new Set(paths.filter(path => path.startsWith(".") || this.modules.has(path.split(".", 1)[0])));
  }

  /** The modules of a module folder, as each of the two sees it. */
  private async childrenOf(own: string | null, others: string | null): Promise<Array<[string | null, string | null]>> {
    const { resolver } = this.ctx;
    const isFolder = (uri: string | null): uri is string => uri !== null && /\/(?:module\.pmod)?$/.test(uri);
    const parents = [own, others].map(uri => isFolder(uri) ? uri : null);
    const names = new Set((await Promise.all(parents.map(uri => uri ? resolver.subModuleNames(uri) : []))).flat());
    return await Promise.all([...names].map(async name =>
      await Promise.all(parents.map(uri => uri && resolver.resolveSubModule(uri, name))) as [string | null, string | null]));
  }

  /** The files, and all that they use for a program of the folder. */
  private async closure(folder: string, starts: readonly string[]): Promise<Set<string>> {
    const reached = new Set(starts);
    // Bounded: a set holds each file once, and the files are those on disk.
    for (const uri of reached) for (const { forOthers } of await this.named(uri, folder)) if (forOthers) reached.add(forOthers);
    return reached;
  }

  /** Names in files that programs of the folder use and that mean something else there, each with the files that can meet it. */
  async ambiguousFor(folder: string): Promise<Map<Meaning, Set<string>>> {
    const programs = (await this.files()).filter(uri => this.folderOf(uri) === folder);
    const usersOf = new Map<string, Set<string>>();
    const ambiguous: Meaning[] = [];
    for (const uri of await this.closure(folder, programs)) {
      for (const meaning of await this.named(uri, folder)) {
        if (meaning.inOwnFolder !== meaning.forOthers) ambiguous.push(meaning);
        if (meaning.forOthers) usersOf.set(meaning.forOthers, (usersOf.get(meaning.forOthers) ?? new Set()).add(uri));
      }
    }
    return new Map(ambiguous.map(meaning => {
      const users = new Set([meaning.file]);
      // Bounded: a set holds each file once.
      for (const uri of users) for (const user of usersOf.get(uri) ?? []) users.add(user);
      return [meaning, users];
    }));
  }

  /** What both meanings of a name lead to. */
  async behind({ file, inOwnFolder, forOthers, folder }: Meaning): Promise<string[]> {
    return [
      ...await this.closure(this.folderOf(file), inOwnFolder ? [inOwnFolder] : []),
      ...await this.closure(folder, forOthers ? [forOthers] : []),
    ];
  }
}

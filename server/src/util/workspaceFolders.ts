/**
 * The folders the client works in: one list, in the client's order, that the
 * index holds and every search goes through (ADR 0062).
 */

import { basename, isAbsolute, relative, resolve } from "node:path";
import type { InitializeParams, WorkspaceFolder, WorkspaceFoldersChangeEvent } from "vscode-languageserver-protocol";
import { normalizeUri, pathToUri, uriToPath } from "./uri";

/** One folder, or several in the client's order. `""` is a session without one, as is a list of `""`. */
export type WorkspaceRoot = string | readonly string[];

/**
 * Folders that are searched, at most. Each one is three more paths in every
 * request to Pike, and one more place to look for every name.
 */
export const WORKSPACE_FOLDERS_MAX = 32;

export function foldersOf(root: WorkspaceRoot): readonly string[] {
  return typeof root === "object" ? root : [root];
}

export function hasFolder(root: WorkspaceRoot): boolean {
  return foldersOf(root).some(Boolean);
}

/** Whether `path` is below `folder`, or is the folder. `/x/ws2` is not below `/x/ws`. */
export function isInside(folder: string, path: string): boolean {
  const below = relative(folder, path);
  return below === "" || (!/^\.\.(?:[\\/]|$)/.test(below) && !isAbsolute(below));
}

/**
 * The folder a file belongs to: the innermost, where one lies in another. The
 * index names files by their real path, so a folder that is a link counts too.
 */
export function folderOf(root: WorkspaceRoot, path: string): string | undefined {
  const folders = foldersOf(root);
  const holds = (folder: string): boolean =>
    isInside(folder, path) || (folders.length > 1 && isInside(uriToPath(normalizeUri(pathToUri(folder))), path));
  return folders.filter(holds).sort((a, b) => b.length - a.length)[0];
}

/**
 * Search paths as a file sees them: those in its own folder first, then the
 * others in their order. Two projects open side by side may each have a
 * `Util.pmod`, and each means its own (ADR 0062). Of one folder, the same list.
 */
export function ownFolderFirst(root: WorkspaceRoot, file: string, paths: string[]): string[] {
  if (foldersOf(root).length < 2) return paths;
  const own = folderOf(root, file);
  if (own === undefined) return paths;
  // A path in a folder that lies in this one is that folder's.
  const isOwn = (path: string): boolean => folderOf(root, path) === own;
  return [...paths.filter(isOwn), ...paths.filter((path) => !isOwn(path))];
}

/** `src/dog.pike` as a message names it; with several folders, `project/src/dog.pike`. */
export function shownPath(root: WorkspaceRoot, path: string): string {
  const folder = hasFolder(root) ? folderOf(root, path) : undefined;
  if (folder === undefined || path === folder) return path;
  const real = isInside(folder, path) ? folder : uriToPath(normalizeUri(pathToUri(folder)));
  const below = relative(real, path);
  return foldersOf(root).length > 1 ? `${basename(folder)}/${below}` : below;
}

/** Where a folder is on disk. One such as `vscode-vfs:` is nowhere, nor is `file://host/share` on Linux. */
function pathOf({ uri }: Pick<WorkspaceFolder, "uri">): string | undefined {
  if (!uri.startsWith("file:")) return undefined;
  try {
    return uriToPath(uri);
  } catch {
    // Said to the user by who asks for `foldersNowhere`.
    return undefined;
  }
}

function pathsOf(folders: readonly WorkspaceFolder[]): string[] {
  return folders.flatMap((folder) => pathOf(folder) ?? []);
}

/** The URIs of folders that cannot be searched, for the log. */
export function foldersNowhere(folders: readonly WorkspaceFolder[]): string[] {
  return folders.filter((folder) => pathOf(folder) === undefined).map(({ uri }) => uri);
}

/**
 * `workspaceFolders` first: LSP 3.17 deprecates `rootUri` in favour of it, and
 * `rootPath` in favour of `rootUri`. Every one of them may be missing or null.
 */
export function initialFolders({ workspaceFolders, rootUri, rootPath }: InitializeParams): string[] {
  const folders = pathsOf(workspaceFolders ?? []);
  if (folders.length > 0) return folders;
  const root = uriToPath(rootUri ?? rootPath ?? "");
  return root === "" ? [] : [root];
}

/** The client's list after `workspace/didChangeWorkspaceFolders`. */
export function changedFolders(before: readonly string[], { added, removed }: WorkspaceFoldersChangeEvent): string[] {
  const gone = new Set(pathsOf(removed).map((path) => resolve(path)));
  return [...before.filter((folder) => !gone.has(resolve(folder))), ...pathsOf(added)];
}

/** The folders to search: each once, and no more than the limit. `[""]` when there is none. */
export function searchedFolders(ofClient: readonly string[]): string[] {
  const once = new Map(ofClient.map((folder) => [resolve(folder), folder]));
  if (once.size === 0) return [""];
  // Without the slash that a client may write at the end: they are compared. One is as the client has it.
  return [...once.size > 1 ? once.keys() : once.values()].slice(0, WORKSPACE_FOLDERS_MAX);
}

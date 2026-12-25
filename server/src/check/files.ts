/** Which files a check is about. Nothing is left out without a word. */

import { readdirSync, statSync, type Dirent, type Stats } from "node:fs";
import { extname, isAbsolute, join, relative, sep } from "node:path";
import { minimatch } from "minimatch";
import { PROGRAM_EXTENSIONS } from "../features/backgroundIndex";
import type { NotChecked } from "./notChecked";
import { CannotCheck } from "./options";

export interface FilesToCheck {
  /** Absolute, sorted, each once. */
  files: string[];
  /** Found in a folder under the name of Pike code, and passed by. */
  notChecked: NotChecked[];
}

export interface Selection {
  paths: readonly string[];
  root: string;
  filesMax: number;
  /** `indexing.ignoreGlobs`, below the root. They are about what is found in a folder, not about a named file. */
  ignoreGlobs: readonly string[];
}

/** Folders a walk goes into, at most. Reached only by a tree that is no Pike project. */
const FOLDERS_MAX = 200_000;

/** The files named, and the Pike programs and modules in the folders named. */
export function filesToCheck({ paths, root, filesMax, ignoreGlobs }: Selection): FilesToCheck {
  const files = new Set<string>();
  const folders: string[] = [];
  for (const path of paths) {
    assertInRoot(path, root);
    const stats = statsOf(path);
    if (stats.isDirectory()) folders.push(path);
    else if (stats.isFile()) files.add(path);
    else throw new CannotCheck(`${path} is not a regular file.`);
  }

  const isIgnored = (path: string): boolean =>
    ignoreGlobs.some((glob) => minimatch(relative(root, path).split(sep).join("/"), glob));
  const notChecked: NotChecked[] = [];
  for (let at = 0; at < folders.length && at < FOLDERS_MAX; at++) {
    for (const entry of entriesOf(folders[at])) {
      const path = join(folders[at], entry.name);
      if (entry.name.startsWith(".") || isIgnored(path)) continue;
      if (entry.isDirectory()) folders.push(path);
      else if (entry.isSymbolicLink()) notChecked.push(...passedByLink(path));
      else if (!hasPikeName(path)) continue;
      else if (entry.isFile()) files.add(path);
      else notChecked.push({ path, kind: "not-a-file", reason: "not a regular file" });
    }
    if (files.size + notChecked.length > filesMax) break;
  }

  if (files.size + notChecked.length > filesMax) {
    throw new CannotCheck(`More than ${filesMax} Pike files, the limit. Name fewer, or raise it with --max-files.`);
  }
  if (folders.length > FOLDERS_MAX) throw new CannotCheck(`More than ${FOLDERS_MAX} folders. Name the ones with Pike code.`);
  if (files.size === 0) {
    const passedBy = notChecked.map(({ path, reason }) => `\n  not checked: ${path}: ${reason}`).join("");
    throw new CannotCheck(`No Pike files (${PROGRAM_EXTENSIONS.join(", ")}) in ${paths.join(", ")}.${passedBy}`);
  }
  // A file that is also named is checked.
  return { files: [...files].sort(), notChecked: notChecked.filter(({ path }) => !files.has(path)).sort((a, b) => a.path < b.path ? -1 : 1) };
}

const hasPikeName = (path: string): boolean => PROGRAM_EXTENSIONS.includes(extname(path));

function leadsToFolder(link: string): boolean {
  try {
    return statSync(link).isDirectory();
  } catch {
    // It leads nowhere, or in a circle: there is no code behind it.
    return false;
  }
}

/** Not followed: a link can lead out of the tree, or in a circle. One to something else than Pike code or a folder is no loss. */
function passedByLink(path: string): NotChecked[] {
  return hasPikeName(path) || leadsToFolder(path) ? [{ path, kind: "link", reason: "a symbolic link, which is not followed" }] : [];
}

/** Pike looks for modules from the root on, so a file outside it would get errors that nobody sees in an editor. */
function assertInRoot(path: string, root: string): void {
  const below = relative(root, path);
  if (below === ".." || below.startsWith(`..${sep}`) || isAbsolute(below)) {
    throw new CannotCheck(`${path} is not in ${root}. Name the project's folder with --root.`);
  }
}

function statsOf(path: string): Stats {
  try {
    return statSync(path);
  } catch (error) {
    throw new CannotCheck((error as Error).message);
  }
}

function entriesOf(folder: string): Dirent[] {
  try {
    return readdirSync(folder, { withFileTypes: true });
  } catch (error) {
    throw new CannotCheck((error as Error).message);
  }
}

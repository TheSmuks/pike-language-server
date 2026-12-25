/** Which files a check is about. Nothing is left out without a word. */

import { readdirSync, statSync, type Dirent, type Stats } from "node:fs";
import { basename, dirname, extname, join, relative, sep } from "node:path";
import { minimatch } from "minimatch";
import { PROGRAM_EXTENSIONS } from "../features/backgroundIndex";
import { isInside } from "../util/workspaceFolders";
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

export class TooManyFiles extends CannotCheck {}

/** As `findFiles`. None at all is a mistake: whoever runs a check in the wrong folder must not read that all is well. */
export function filesToCheck(selection: Selection): FilesToCheck {
  const found = findFiles(selection);
  if (found.files.length === 0) {
    const passedBy = found.notChecked.map(({ path, reason }) => `\n  not checked: ${path}: ${reason}`).join("");
    throw new CannotCheck(`No Pike files (${PROGRAM_EXTENSIONS.join(", ")}) in ${selection.paths.join(", ")}.${passedBy}`);
  }
  return found;
}

/** The files named, and the Pike programs and modules in the folders named. */
export function findFiles({ paths, root, filesMax, ignoreGlobs }: Selection): FilesToCheck {
  const files = new Set<string>();
  const folders: string[] = [];
  for (const path of paths) {
    assertInRoot(path, root);
    const stats = statsOf(path);
    if (stats.isDirectory()) folders.push(path);
    else if (stats.isFile()) files.add(path);
    else throw new CannotCheck(`${path} is not a regular file.`);
  }

  const notChecked: NotChecked[] = [];
  for (let at = 0; at < folders.length && at < FOLDERS_MAX; at++) {
    for (const entry of entriesOf(folders[at])) {
      const path = join(folders[at], entry.name);
      if (isPassedOver(path, root, ignoreGlobs)) continue;
      if (entry.isDirectory()) folders.push(path);
      else if (entry.isSymbolicLink()) notChecked.push(...passedByLink(path));
      else if (!hasPikeName(path)) continue;
      else if (entry.isFile()) files.add(path);
      else notChecked.push({ path, kind: "not-a-file", reason: "not a regular file" });
    }
    if (files.size + notChecked.length > filesMax) break;
  }

  if (files.size + notChecked.length > filesMax) {
    throw new TooManyFiles(`More than ${filesMax} Pike files, the limit. Name fewer, or raise it with --max-files.`);
  }
  if (folders.length > FOLDERS_MAX) throw new CannotCheck(`More than ${FOLDERS_MAX} folders. Name the ones with Pike code.`);
  // A file that is also named is checked.
  return { files: [...files].sort(), notChecked: notChecked.filter(({ path }) => !files.has(path)).sort((a, b) => a.path < b.path ? -1 : 1) };
}

/** Said by nobody: hidden, or in the user's own list of what to leave out. */
function isPassedOver(path: string, root: string, ignoreGlobs: readonly string[]): boolean {
  return basename(path).startsWith(".") || ignoreGlobs.some((glob) => minimatch(relative(root, path).split(sep).join("/"), glob));
}

/** Whether `findFiles` would come to the file on its way from `root`. */
export function isFoundFrom(root: string, path: string, ignoreGlobs: readonly string[]): boolean {
  if (!isInside(root, path) || !hasPikeName(path)) return false;
  // Bounded: each step is one folder up, and ends at the root.
  for (let at = path; at !== root && at !== dirname(at); at = dirname(at)) {
    if (isPassedOver(at, root, ignoreGlobs)) return false;
  }
  return true;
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
  if (!isInside(root, path)) {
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

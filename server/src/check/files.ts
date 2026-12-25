/** Which files a check is about. Nothing is left out without a word. */

import { readdirSync, statSync, type Dirent } from "node:fs";
import { extname, isAbsolute, join, relative, sep } from "node:path";
import { minimatch } from "minimatch";
import { PROGRAM_EXTENSIONS } from "../features/backgroundIndex";
import { CannotCheck } from "./options";

export interface FilesToCheck {
  /** Absolute, sorted, each once. */
  files: string[];
  /** Links found in a folder. They are not followed: they can lead out of the tree, or in a circle. */
  links: number;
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
    if (isFolder(path)) folders.push(path);
    else files.add(path);
  }

  const isIgnored = (path: string): boolean =>
    ignoreGlobs.some((glob) => minimatch(relative(root, path).split(sep).join("/"), glob));
  let links = 0;
  for (let at = 0; at < folders.length && at < FOLDERS_MAX; at++) {
    for (const entry of entriesOf(folders[at])) {
      const path = join(folders[at], entry.name);
      if (entry.name.startsWith(".") || isIgnored(path)) continue;
      if (entry.isDirectory()) folders.push(path);
      else if (entry.isSymbolicLink()) links++;
      else if (entry.isFile() && PROGRAM_EXTENSIONS.includes(extname(entry.name))) files.add(path);
    }
    if (files.size > filesMax) break;
  }

  if (files.size > filesMax) {
    throw new CannotCheck(`More than ${filesMax} Pike files, the limit. Name fewer, or raise it with --max-files.`);
  }
  if (folders.length > FOLDERS_MAX) throw new CannotCheck(`More than ${FOLDERS_MAX} folders. Name the ones with Pike code.`);
  if (files.size === 0) throw new CannotCheck(`No Pike files (${PROGRAM_EXTENSIONS.join(", ")}) in ${paths.join(", ")}.`);
  return { files: [...files].sort(), links };
}

/** Pike looks for modules from the root on, so a file outside it would get errors that nobody sees in an editor. */
function assertInRoot(path: string, root: string): void {
  const below = relative(root, path);
  if (below === ".." || below.startsWith(`..${sep}`) || isAbsolute(below)) {
    throw new CannotCheck(`${path} is not in ${root}. Name the project's folder with --root.`);
  }
}

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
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

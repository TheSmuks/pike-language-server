/**
 * Paths as they may stand in a public issue: without the home directory, the
 * user's name or the names of the workspace's folders.
 *
 * What is shown is chosen, not what is hidden: a path is replaced unless it lies
 * in a place that says nothing about the user. The name of the index cache goes
 * too, because its hash is that of the workspace's path, which can be guessed.
 */

import { homedir, userInfo } from "node:os";
import { basename, isAbsolute, relative } from "node:path";

export interface PrivatePaths {
  folders: readonly string[];
  pikeHome: string;
  home: string;
  user: string;
}

/** Where programs are installed for everyone. */
const PUBLIC_PLACES = ["/usr", "/opt"];
/** A shorter name is part of many words, so it counts only as a whole one. */
const NAME_LENGTH_MIN = 3;

/** The rest of `path` below `folder`, or null. */
function below(folder: string, path: string): string | null {
  if (!folder) return null;
  const rest = relative(folder, path);
  return /^\.\.(?:[\\/]|$)/.test(rest) || isAbsolute(rest) ? null : rest;
}

export function pathRedactor({ folders, pikeHome, home, user }: PrivatePaths): (path: string) => string {
  const names = [user, basename(home), ...folders.map((folder) => basename(folder))]
    .filter(Boolean).map((name) => name.toLowerCase());
  const isPrivate = (part: string): boolean => names.some((name) =>
    part === name || (name.length >= NAME_LENGTH_MIN && part.includes(name)));
  /** `place` and what follows it, except the parts that hold a private name. */
  const shown = (place: string, rest: string): string =>
    [place, ...rest.split(/[\\/]/).filter(Boolean).map((part) => isPrivate(part.toLowerCase()) ? "<name>" : part)].join("/");

  return (path) => {
    // The name of a program, which is looked up on PATH.
    if (/^[\w.+-]+$/.test(path)) return isPrivate(path.toLowerCase()) ? "<name>" : path;
    for (const [index, folder] of folders.entries()) {
      const rest = below(folder, path);
      if (rest !== null) return shown(folders.length > 1 ? `<workspace ${index + 1}>` : "<workspace>", rest);
    }
    const isInHome = below(home, path) !== null;
    const place = isInHome ? undefined : PUBLIC_PLACES.find((folder) => below(folder, path) !== null);
    if (place !== undefined) return shown(place, relative(place, path));
    const inPike = below(pikeHome, path);
    if (inPike !== null) return shown("<Pike>", inPike);
    return isInHome ? "~/<path>" : "<path>";
  };
}

export function currentUser(): Pick<PrivatePaths, "home" | "user"> {
  try {
    return { home: homedir(), user: userInfo().username };
  } catch {
    // An account without an entry, as in some containers, has no name to hide.
    return { home: homedir(), user: "" };
  }
}

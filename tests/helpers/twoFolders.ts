/**
 * The workspace of two folders in tests/fixtures/rename/two-folders, and Pike's
 * word on it. Each folder has a program that uses everything the other one has:
 * its header, its modules, its programs, and its part of a module folder that
 * both have.
 */

import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PIKE_BINARY } from "./pikeAvailable";

const FIXTURE = join(import.meta.dir, "../fixtures/rename/two-folders");

/** Both directions: the program, whose folder is `own`, uses what `other` declares under names with `prefix`. */
export const DIRECTIONS = [
  { own: "ws", other: "ws2", program: "ws/use_beta.pike", prefix: "beta" },
  { own: "ws2", other: "ws", program: "ws2/use_alpha.pike", prefix: "alpha" },
] as const;

/** A copy of the fixture below a fresh directory, which is returned. */
export function twoFolders(): string {
  const root = mkdtempSync(join(tmpdir(), "folders-"));
  cpSync(FIXTURE, root, { recursive: true });
  return root;
}

export const uriOf = (root: string, file: string): string => pathToFileURL(join(root, file)).href;
export const fileOf = (root: string, uri: string): string => relative(root, fileURLToPath(uri));
export const textOf = (root: string, file: string): string => readFileSync(join(root, file), "utf8");

/** What a program prints with these folders on its module, include and program paths, in this order. */
export function pikeRuns(folders: readonly string[], program: string): { status: number | null; output: string; error: string } {
  const paths = folders.flatMap((folder) => [`-M${folder}`, `-I${folder}`, `-P${folder}`]);
  const { status, stdout, stderr } = spawnSync(PIKE_BINARY, [...paths, program], { encoding: "utf8", cwd: tmpdir() });
  return { status, output: stdout, error: stderr };
}

/** The place of the `nth` whole word `word` in a text. */
export function placeOf(text: string, word: string, nth = 0): { line: number; character: number } {
  const found = [...text.matchAll(new RegExp(`(?<![\\w])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!\\w)`, "g"))][nth];
  if (!found) throw new Error(`no ${word} number ${nth}`);
  const before = text.slice(0, found.index).split("\n");
  return { line: before.length - 1, character: before[before.length - 1].length };
}

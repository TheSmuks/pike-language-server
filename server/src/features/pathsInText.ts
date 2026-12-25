/**
 * Paths of files that a Pike text writes: `inherit "dog.pike"`, `#include
 * <defs.h>`, `(program)"dog.pike"`. Read from the text, because a cast is in no
 * symbol table and an include there has lost its quotes' place.
 */

import type { Location } from "./symbolTable";
import { isNameCharacter } from "./identifierText";
import type { ReceiverSource } from "./receiverText";

/** `#include` with its path in `<>` or quotes. */
export const INCLUDE = /^[ \t]*#[ \t]*include[ \t]*(?:<([^>\n]+)>|"([^"\n]+)")/gm;
/** What makes the string after it the path of a program or folder, whatever its extension. */
export const BEFORE_PATH = /(?:\binherit|\bimport|\(\s*program\s*\))\s*$/;
export const BEFORE_PATH_CHARS_MAX = 40;

/** `inherit` and a cast take a program; the strings of an import are folders. */
const BEFORE_PROGRAM = /(?:\binherit|\(\s*program\s*\))\s*$/;
const FILE_DIRECTIVE = /^[ \t]*#[ \t]*(?:include|string)[ \t]*$/;

/** What makes a program or path of the string in it. */
const READS_STRING = /\b(?:compile_string|compile_file|compile|resolv|cpp|cast_to_program)\s*\(|\(\s*program\s*\)/;
/** What makes a program of any string of the file. */
const COMPILES = /\b(?:compile_string|compile|cpp)\s*\(/;
/** The name in a string that is code: `inherit Dog;`, `Dog()`, `Dog.age`. */
const CODE_BEFORE = /\b(?:inherit|import)\b[^;]*$/;
const CODE_AFTER = /^\s*(?:\(|\.\s*\w|::|->)/;
/** How far around a name its string and statement are read. */
const AROUND_CHARS_MAX = 500;

/** How the text uses a string that has the name of a file. */
export type PathUse =
  /** `#include "x"` or `#string "x"`. */
  | "beside"
  /** `#include <x>`. */
  | "system"
  /** `inherit "x"` or `(program)"x"`. */
  | "program"
  /** What the program does with it is not said. */
  | "unknown"
  /** It is read as a program or path that is not only this: `resolv("Zoo.Cat")`, `compile_string("Dog d;")`. */
  | "read";

export interface WrittenPath {
  /** Where the name of the file starts. */
  at: Location;
  /** The whole path, as it is written; of what is read, the name. */
  path: string;
  use: PathUse;
}

/**
 * The places outside comments that write `stem` as the last part of a path,
 * with the extension or, where only a program can be meant, without it. And
 * those in strings that become a program or path when the program runs.
 */
export function pathsTo(source: ReceiverSource, stem: string, extension: string): WrittenPath[] {
  const { text } = source;
  const found: WrittenPath[] = [];
  let [line, lineStart] = [0, 0];
  for (let start = text.indexOf(stem); start >= 0; start = text.indexOf(stem, start + 1)) {
    const end = start + stem.length;
    for (let next = text.indexOf("\n", lineStart); next >= 0 && next < start; next = text.indexOf("\n", lineStart)) [line, lineStart] = [line + 1, next + 1];
    const known = pathAround(source, lineStart, start, end, extension) ?? (isRead(source, start, end) ? { path: stem, use: "read" as const } : null);
    if (known) found.push({ at: { line, character: start - lineStart }, ...known });
  }
  return found;
}

function pathAround(
  source: ReceiverSource, lineStart: number, start: number, end: number, extension: string,
): Pick<WrittenPath, "path" | "use"> | null {
  const { text } = source;
  const [, open, before] = /(["<])([^"<>\\\n]*)$/.exec(text.slice(lineStart, start)) ?? [];
  const after = /^([^">\\\n]*)[">]/.exec(text.slice(end, end + extension.length + 2))?.[1];
  if (open === undefined || before === undefined || (before !== "" && !before.endsWith("/"))) return null;
  if (after !== extension && after !== "") return null;
  const use = useOf(source, lineStart, start - before.length - 1, end + after.length + 1);
  return use === null || (after === "" && use !== "program") ? null : { path: text.slice(start - before.length, end) + after, use };
}

/** Is the name in a string that a call around it makes a program or path of, or in one that is code in a file that compiles strings? */
function isRead(source: ReceiverSource, start: number, end: number): boolean {
  const { text, code } = source;
  if (code[start] !== "0" || isNameCharacter(text[start - 1] ?? " ") || isNameCharacter(text[end] ?? " ")) return false;
  const from = Math.max(0, start - AROUND_CHARS_MAX);
  if (READS_STRING.test(/[^;{}]*$/.exec(code.slice(from, start))![0])) return true;
  const isCode = CODE_BEFORE.test(text.slice(from, start)) || CODE_AFTER.test(text.slice(end, end + AROUND_CHARS_MAX));
  return isCode && source.hasCode(COMPILES);
}

/** Null for what is no path: a comment, or `a < old` in code. */
function useOf({ text, code }: Pick<ReceiverSource, "text" | "code">, lineStart: number, opening: number, end: number): PathUse | null {
  const before = code.slice(lineStart, opening);
  if (text[opening] === "<") return FILE_DIRECTIVE.test(before) ? "system" : null;
  // In a comment the code is blank; a string is masked with zeros.
  if (code[opening] !== "0") return null;
  if (FILE_DIRECTIVE.test(before)) return "beside";
  // `"lib/" "dog.pike"` is one string to Pike.
  const isWhole = !/^\s*0/.test(code.slice(end, end + BEFORE_PATH_CHARS_MAX));
  return isWhole && BEFORE_PROGRAM.test(code.slice(Math.max(0, opening - BEFORE_PATH_CHARS_MAX), opening)) ? "program" : "unknown";
}

const STRING = /"((?:\\.|[^"\\])*)"/g;

/** Every string on one line, with its quotes, and where it starts. The masked code tells it from quotes in a comment. */
export function stringsOf({ text, code }: ReceiverSource): Array<{ at: number; quoted: string; string: string }> {
  return [...code.matchAll(/0+/g)].flatMap(({ index: start, 0: { length } }) =>
    [...text.slice(start, start + length).matchAll(STRING)].map(({ index, 0: quoted, 1: string }) => ({ at: start + index, quoted, string })));
}

/** Does a text name a file by where it lies itself? */
export function namesBeside({ text, code }: ReceiverSource): boolean {
  return /^[ \t]*#[ \t]*(?:include|string)[ \t]*"/m.test(text) || /\b(?:inherit|import)\s*[.0]|\(\s*program\s*\)\s*0/.test(code) ||
    /(?:^|[^\w)\].\s])\s*\.[A-Za-z_]/m.test(code);
}

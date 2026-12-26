/**
 * Paths of files that a Pike text writes: `inherit "dog.pike"`, `#include
 * <defs.h>`, `(program)"dog.pike"`. Read from the text, because a cast is in no
 * symbol table and an include there has lost its quotes' place.
 *
 * A string that Pike does not make a path of itself can still become one while
 * the program runs: `load("dog")`. Which ones is a question of what the
 * workspace does with strings (`Reach`) and of what happens to this one.
 */

import type { Location } from "./symbolTable";
import { wordsIn } from "./identifierText";
import type { ReceiverSource } from "./receiverText";
import { stringLiterals, type StringLiteral } from "./stringLiterals";

/** `#include` with its path in `<>` or quotes. */
export const INCLUDE = /^[ \t]*#[ \t]*include[ \t]*(?:<([^>\n]+)>|"([^"\n]+)")/gm;
/** What makes the string after it the path of a program or folder, whatever its extension. */
export const BEFORE_PATH = /(?:\binherit|\bimport|\(\s*program\s*\))\s*$/;
export const BEFORE_PATH_CHARS_MAX = 40;

/** What takes a program: Pike finds the one of `(object)"dog"` as that of `(program)"dog"`. */
const BEFORE_PROGRAM = /(?:\binherit|\(\s*(?:program|object)\s*\))\s*#?$/;
const BEFORE_FOLDER = /\bimport\s*$/;
const FILE_DIRECTIVE = /^[ \t]*#[ \t]*(?:include|string)[ \t]*#?$/;
const DEFINE = /^[ \t]*#[ \t]*define\b/;
/** Its words are text: `#error dog.pike is gone`. */
const MESSAGE_DIRECTIVE = /^[ \t]*#[ \t]*(?:error|warning|pragma|charset|pike|line)\b/;
/** The path in `<>` of a directive. */
const ANGLE = /^[ \t]*#[ \t]*(include|string|define)\b([^\n<]*)<([^<>\n]*)>/gm;
const MACRO_BODY = /^[ \t]*#[ \t]*define[ \t]+\w+[ \t]+(?=\S)([^\n]*)/gm;

/** What makes a program or path of the string in it. */
const READS_STRING = /\b(?:compile_string|compile_file|compile|resolv|cpp|(?:low_)?cast_to_(?:program|object))\s*\(|\(\s*(?:program|object)\s*\)/;
/** What makes a program of any string of the file. */
const COMPILES = /\b(?:compile_string|compile|cpp)\s*\(/;
/** How far around a string its statement is read. */
const AROUND_CHARS_MAX = 500;
/** An argument of a call. What is in more brackets is something else: `write((program)("dog"))`. */
const argumentOf = (functions: string): RegExp => new RegExp(String.raw`(?<![\w>.:])(?:${functions})\s*\((?:[^()[\]{}]|\([^()]*\))*$`);
/** Functions of Pike and Roxen that show a string to somebody. */
const PRINTS = String.raw`write|w?error|report_\w+`;
/** Functions that look for a string and return nothing that has it. */
const LOOKS = "search|has_(?:value|index|prefix|suffix)|m_delete|zero_type";
const PRINTED = argumentOf(PRINTS);
const LOOKED_FOR = argumentOf(LOOKS);
/** The file has a function of its own by such a name. */
const DECLARES_ONE = new RegExp(String.raw`(?<![\w>.:])(?:${PRINTS}|${LOOKS})\s*\([^()]*\)\s*\{`);
/** Where the names of files come from while a program runs: `foreach (get_dir("."), string f) if (f == "dog.pike") …`. */
const LISTS_FILES = /\b(?:get_dir|basename|__FILE__|__DIR__|Traversion|glob)\b/;
const COMPARED_BEFORE = /(?:[=!]=|\bcase)\s*$/;
const COMPARED_AFTER = /^\s*[=!]=/;
/** A module path is short, and a string of data can be long. */
const MODULE_PATH_CHARS_MAX = 500;
/** Two names and more, and nothing else: `cow, dog`. */
const NAMES = /^\s*[\w./-]+(?:[\s,:;|]+[\w./-]+)+\s*$/;
/** `x / ","`, in code whose strings are zeros. */
const SPLITS = /[\w)\]]\s*\/\s*00/;
/** Doubts looked for in one file. Nobody reads more, and the paths to edit are all found. */
const DOUBTS_MAX = 1000;
/** `x["dog"]`, but not `x["dog"] = 1`, which makes a key that a loop can take. */
const INDEX_BEFORE = /[\w)\]]\s*\[\s*$/;
/** `master()->root_module["Dog"]`: every module on the path is a member of it. */
const MODULES_BEFORE = /\broot_module\s*(?:->)?\[\s*$/;
const INDEX_AFTER = /^\s*\](?!\s*=(?!=))/;
/** `"dog"::f()` asks the program of `inherit "dog";`. */
const LABEL_AFTER = /^\s*::/;
/** How the text uses what has the name of a file. */
export type PathUse =
  /** `#include "x"` or `#string "x"`. */
  | "beside"
  /** `#include <x>`. */
  | "system"
  /** `inherit "x"`, `(program)"x"` or `(object)"x"`. */
  | "program"
  /** What the program does with it is not said. */
  | "unknown"
  /** It is read as a program or path that is not only this: `resolv("Zoo.Cat")`, `compile_string("Dog d;")`. */
  | "read";

export interface WrittenPath {
  /** Where the name of the file starts, or what stands for it. */
  at: Location;
  /** The whole path, as Pike reads it; of what is unknown or read, the name. */
  path: string;
  use: PathUse;
  /** The name is written there letter by letter: not `"d\157g"` or `"do" "g"`. */
  isPlain: boolean;
}

/** What the programs of a workspace do with strings. */
export interface Reach {
  /** One makes a program of a string that is not written there: `(program)name`. */
  loads: boolean;
  /** One takes a member of the module folder that the file is in, by a string: `Zoo[name]`. */
  indexesFolder: boolean;
  /** One reads or runs a file whose path is not written there. */
  readsFiles: boolean;
  /** One includes what a macro says: `#include HEADER`. */
  includesMacro: boolean;
}

const LOADS = [
  /\(\s*(?:program|object)\s*\)\s*[^\s"#]/,
  /\b(?:resolv|(?:low_)?cast_to_program|cast_to_object|compile_file|compile_string)\b(?!\s*\(\s*"[^"\n]*"\s*[,)])/,
  /\broot_module\s*(?:->)?\[/,
  /^[ \t]*#[ \t]*define\b.*\b(?:inherit|import)\b/m,
];
/** What reads, asks for or runs the file of a path that is put together: `file_stat("plugins/" + n + ".pike")`. */
const READS_FILES = /\b(?:read_(?:file|bytes)|file_stat|exist|is_(?:file|dir|link)|(?:create_)?process|popen|spawn(?:e|_pike)?)\s*\((?!\s*"[^"\n]*"\s*[,)])|\bProcess\s*\.\s*\w+\s*\(/;
const INCLUDES_MACRO = /^[ \t]*#[ \t]*(?:include|string)[ \t]+[A-Za-z_]/m;

/** Add what one text does. A comment can say it too: that only makes more doubts. */
export function addReach(reach: Reach, text: string, folderAsValue: RegExp | null): void {
  reach.loads ||= LOADS.some(pattern => pattern.test(text));
  reach.readsFiles ||= READS_FILES.test(text);
  reach.includesMacro ||= INCLUDES_MACRO.test(text);
  reach.indexesFolder ||= folderAsValue?.test(text) === true;
}

/** The name of a file, and how to find it in a string. */
export class FileName {
  /** Only a program can be meant without its extension. */
  readonly isProgram: boolean;
  private readonly word: string;

  constructor(readonly stem: string, readonly extension: string) {
    this.isProgram = /^\.(?:pike|pmod)$/.test(extension);
    this.word = stem.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  }

  /** `dog.pike` as a word: not that of `hotdog.pike` or `dog.pike2`. */
  readonly whole = lazy(() => new RegExp(`(?<![\\w.-])${this.word}\\${this.extension}(?![\\w-])`));
  /** `Dog` in a string that is a module path and nothing else: `Zoo.Dog.Klass`. */
  readonly modulePath = lazy(() => new RegExp(`(?<=^(?:\\w*\\.)*)${this.word}(?=(?:\\.\\w+)*$)`));
  readonly listed = lazy(() => new RegExp(`(?<![\\w.-])${this.word}(?![\\w.-])`));

  /** Where the name starts in a path that ends in the file, or -1. `inherit "dog"` finds `dog.pike`. */
  endOf(path: string, isProgramPath: boolean): number {
    const end = path.endsWith(this.stem + this.extension) ? path.length - this.extension.length
      : isProgramPath && this.isProgram && path.endsWith(this.stem) ? path.length : -1;
    const start = end - this.stem.length;
    return end >= 0 && (start === 0 || path[start - 1] === "/") ? start : -1;
  }
}

function lazy<T>(make: () => T): () => T {
  let made: T | undefined;
  return () => made ??= make();
}

/**
 * The places outside comments that write the name of a file as a path, and
 * those that can become its path when the program runs. Null is one step of
 * work that found nothing: a line can have a hundred thousand strings.
 */
export function* pathsTo(source: ReceiverSource, name: FileName, reach: Reach): Generator<WrittenPath | null> {
  let doubts = 0;
  for (const literal of stringLiterals(source)) {
    const written = inLiteral(source, literal, name, doubts < DOUBTS_MAX ? reach : null);
    if (written?.use === "unknown" || written?.use === "read") doubts++;
    yield written;
  }
  yield* inDirectives(source, name, reach);
}

function inLiteral(source: ReceiverSource, literal: StringLiteral, name: FileName, reach: Reach | null): WrittenPath | null {
  const { value } = literal;
  if (!value.includes(name.stem)) return null;
  const line = source.lineBefore(literal.start);
  const written = (from: number, path: string, use: PathUse): WrittenPath => {
    const { offset, isPlain } = literal.placeOf(from, from + name.stem.length);
    return { at: source.locationOf(offset), path, use, isPlain };
  };
  const before = source.code.slice(Math.max(0, literal.start - BEFORE_PATH_CHARS_MAX), literal.start);
  if (!literal.isSum) {
    if (BEFORE_FOLDER.test(before) || MESSAGE_DIRECTIVE.test(line)) return null;
    const use = FILE_DIRECTIVE.test(line) ? "beside" : BEFORE_PROGRAM.test(before) ? "program" : null;
    if (use) {
      const from = name.endOf(value, use === "program");
      return from < 0 ? null : written(from, value, use);
    }
  }
  if (reach === null) return null;
  const label = LABEL_AFTER.test(source.code.slice(literal.end, literal.end + BEFORE_PATH_CHARS_MAX)) ? name.endOf(value, true) : -1;
  if (label >= 0) return written(label, value, "unknown");
  const whole = name.whole().exec(value);
  if (isNoPath(source, literal, whole !== null || reach.indexesFolder)) return null;
  if (whole) return written(whole.index, whole[0], "unknown");
  if (!name.isProgram) {
    const from = reach.readsFiles && isKept(source, literal) && (value === name.stem || value.endsWith(`/${name.stem}`)) ? value.length - name.stem.length : -1;
    return from < 0 ? null : written(from, value, "unknown");
  }
  const statement = statementBefore(source, literal.start);
  const read = readIn(source, literal, name, statement);
  if (read >= 0) return written(read, name.stem, "read");
  if (!(reach.loads || reach.readsFiles || reach.indexesFolder || DEFINE.test(line) || /\binherit\b/.test(statement))) return null;
  const possible = possiblePath(source, literal, name);
  return possible < 0 ? null : written(possible, name.stem, "unknown");
}

/** The code of the statement that a place is in, up to it. */
function statementBefore({ code }: ReceiverSource, offset: number): string {
  const before = code.slice(Math.max(0, offset - AROUND_CHARS_MAX), offset);
  return before.slice(Math.max(before.lastIndexOf(";"), before.lastIndexOf("{"), before.lastIndexOf("}")) + 1);
}

/** Where a string can be the file's name for something the program does with it, or -1. */
function possiblePath(source: ReceiverSource, literal: StringLiteral, name: FileName): number {
  const { code } = source;
  const { value, end } = literal;
  const path = name.endOf(value, true);
  if (path >= 0) return path;
  const module = value.length > MODULE_PATH_CHARS_MAX ? null : name.modulePath().exec(value);
  if (module) return module.index;
  // `"dog cat" / " "` is a list of names, and `PLUGINS / " "` one of those that stand elsewhere in the file.
  const isList = /^\s*\/(?![/*])/.test(code.slice(end, end + BEFORE_PATH_CHARS_MAX)) || (source.hasCode(SPLITS) && isKept(source, literal) && NAMES.test(value));
  return isList ? name.listed().exec(value)?.index ?? -1 : -1;
}

/** Is the string all that a variable or constant is set to: `string n = "dog";`? In a list or call it is mostly something to read. */
function isKept({ code }: ReceiverSource, { start, end }: StringLiteral): boolean {
  return /[^=!<>]=\s*$/.test(code.slice(Math.max(0, start - BEFORE_PATH_CHARS_MAX), start)) && /^\s*;/.test(code.slice(end, end + BEFORE_PATH_CHARS_MAX));
}

/**
 * Where the name is in a string that a call around it makes a program or path
 * of, or in any string of a file that compiles strings; or -1. Every word of it
 * counts: code can name a module anywhere, as in `array(Dog) all;`.
 */
function readIn(source: ReceiverSource, { value }: StringLiteral, name: FileName, statement: string): number {
  if (!READS_STRING.test(statement) && !source.hasCode(COMPILES)) return -1;
  return wordsIn(value, name.stem).next().value ?? -1;
}

/** Is the string only printed, or compared with or looked up in what names no file? Then it is certainly no path. */
function isNoPath(source: ReceiverSource, { start, end }: StringLiteral, canBeFile: boolean): boolean {
  const before = source.code.slice(Math.max(0, start - AROUND_CHARS_MAX), start);
  if (PRINTED.test(before)) return !source.hasCode(DECLARES_ONE);
  if (canBeFile || source.hasCode(LISTS_FILES)) return false;
  const near = before.slice(-BEFORE_PATH_CHARS_MAX);
  const after = source.code.slice(end, end + BEFORE_PATH_CHARS_MAX);
  return COMPARED_BEFORE.test(near) || COMPARED_AFTER.test(after) || (INDEX_BEFORE.test(near) && INDEX_AFTER.test(after) && !MODULES_BEFORE.test(near)) ||
    (LOOKED_FOR.test(before) && !source.hasCode(DECLARES_ONE));
}

/** Paths in `<>`, and what a macro says that a directive may take: `#define H <dog.h>`, `#define N dog`. */
function* inDirectives(source: ReceiverSource, name: FileName, reach: Reach): Generator<WrittenPath | null> {
  const { text, code } = source;
  for (const { index, 0: all, 1: directive, 2: before, 3: path } of text.matchAll(ANGLE)) {
    yield null;
    const from = name.endOf(path, false);
    if (from < 0 || code[index + all.indexOf("#")] !== "#") continue;
    const start = index + all.length - 1 - path.length;
    if (directive !== "define" && code.slice(start - 1 - before.length, start - 1).trim() !== "") continue;
    yield { at: source.locationOf(start + from), path, use: directive === "define" ? "unknown" : "system", isPlain: true };
  }
  if (name.isProgram || !reach.includesMacro) return;
  for (const { index, 0: all, 1: body } of code.matchAll(MACRO_BODY)) {
    yield null;
    const word = name.listed().exec(body);
    if (word) yield { at: source.locationOf(index + all.length - body.length + word.index), path: name.stem, use: "unknown", isPlain: true };
  }
}

/** What the text imports: the paths of strings with quotes, as Pike reads them, and those of modules. */
export function importsOf(source: ReceiverSource): string[] {
  const { code } = source;
  const folders = [...stringLiterals(source)].filter(({ start }) => BEFORE_FOLDER.test(code.slice(Math.max(0, start - BEFORE_PATH_CHARS_MAX), start)));
  const modules = [...code.matchAll(/\bimport\b\s*([.A-Za-z_][.\w\s]*)/g)].map(([, path]) => path.replace(/\s+/g, ""));
  return [...folders.map(({ value }) => `"${value}"`), ...modules];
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
    /(?:^[^\S\n\r]*|[^\w)\].\s]\s*)\.[A-Za-z_]/m.test(code);
}

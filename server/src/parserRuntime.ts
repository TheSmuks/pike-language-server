/**
 * The tree-sitter runtime, with a limit on what one text can cost.
 *
 * The server is one thread, so a parse that does not end stops every answer.
 * Three things make one long (ADR 0069):
 *
 *  - The lexer reads to the end of the text for each comment, string or
 *    `#include <` that nothing ends, and then again from the next character.
 *  - Where the grammar allows two readings, both are kept and compared: a chain
 *    of 4,000 calls takes seconds.
 *  - To free its stack, tree-sitter calls itself once for each level of it. The
 *    64 KB that web-tree-sitter has for C calls are full after some 2,500, and
 *    behind them lie its static data: from then on every parse failed.
 *
 * A text over a limit is refused with an `UnreadableText`, which says why.
 */

import { existsSync, readFileSync } from "node:fs";
import nodeModule from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Language, Parser, type Tree } from "web-tree-sitter";

/** Characters of a text that the parser takes at once, as web-tree-sitter does. */
const CHUNK_CHARS = 5_120;
/**
 * How often each character is read, and how many are read in any case. No file
 * of Roxen 6.1 or of Pike's library is read more than twice. Reading 2,000,000
 * characters takes 60 ms.
 */
const READS_MAX = 20;
const READ_CHARS_MIN = 2_000_000;
/**
 * CPU time for a text: enough for a table of 90,000 numbers, which are the
 * slowest text for their length (36 µs each), and never more than 2 s. The
 * slowest file of Roxen and Pike, FIPS10_4.pmod with its 3,900 levels, takes
 * 383 ms.
 */
const CPU_MS_MIN = 500;
const CPU_MS_PER_CHAR = 0.02;
const CPU_MS_MAX = 2_000;
/**
 * A text that takes more of its time than this is not parsed a second time for
 * one request. A chain of 2,000 calls (38 KB) takes 0.7 of it, a table of
 * 30,000 numbers and 300 lines of 63 arguments about 0.4, FIPS10_4.pmod 0.2.
 */
const SLOW_PART = 0.6;
/** The room for C calls. V8 gives up between 5,000 and 10,000 levels, JavaScriptCore between 20,000 and 40,000: long before this is full. */
const STACK_BYTES = 8 * 1024 * 1024;
/** Each overflow leaves up to 17 MB behind that nothing can free. */
const OVERFLOWS_MAX = 20;
/** A text that overflowed the stack is tried again when it is this much less deep. */
const NESTING_LESS = 0.9;
/** Fewer open brackets and directives than this do not explain an overflow. Then a text must be this many characters shorter: thousands of levels have more. */
const NESTING_MIN = 1_000;

/** A text that the parser refuses, with the reason for the user. */
export class UnreadableText extends Error {}

const REFUSALS = {
  reads: "This file takes too long to read, so the server has no answers for it. Something in it has no end: a comment, a string or an #include.",
  time: "This file takes too long to read, so the server has no answers for it. A statement in it is too long, such as a chain of thousands of calls.",
  depth: "This file is nested too deeply to be read, so the server has no answers for it. It has thousands of brackets inside each other, or of directives behind each other.",
  broken: "The parser has stopped, so the server has no answers. Restart the language server.",
};

interface Runtime {
  instantiateWasm(imports: { env: { __stack_pointer: WebAssembly.Global } }, done: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void): object;
  _malloc(bytes: number): number;
}

let language: Language;
let parser: Parser;
let stackPointer: WebAssembly.Global | undefined;
let stackTop = 0;
let isBroken = false;
/** Their memory is not in order, so that the garbage collector must not find them and free it. Bounded by OVERFLOWS_MAX. */
const abandoned: Parser[] = [];
/** The size of the text of a file that overflowed the stack. Bounded: a file that is in it adds nothing, and few files are so deep. */
const overflowed = new Map<string, Size>();
interface Size { nesting: number; chars: number }

/** Load the runtime, from the bytes given or from its file. */
export async function initRuntime(bytes?: BufferSource): Promise<void> {
  const compiled = await WebAssembly.compile(bytes ?? readFileSync(runtimePath()));
  const runtime: Partial<Runtime> = {
    instantiateWasm: (imports, done) => {
      stackPointer = imports.env.__stack_pointer;
      done(new WebAssembly.Instance(compiled, imports as unknown as WebAssembly.Imports), compiled);
      return {};
    },
  };
  await Parser.init(runtime);
  // The package loads it once. Only a test can have done that before, and then the stack stays small.
  if (stackTop > 0 || !stackPointer) return;
  stackTop = ((runtime as Runtime)._malloc(STACK_BYTES) + STACK_BYTES) & ~15;
  stackPointer.value = stackTop;
}

/** Beside the bundle, or in the package. The bundle has a `createRequire` of its own, so that name cannot be imported. */
function runtimePath(): string {
  const beside = resolve(dirname(fileURLToPath(import.meta.url)), "web-tree-sitter.wasm");
  return existsSync(beside) ? beside : nodeModule.createRequire(import.meta.url).resolve("web-tree-sitter/web-tree-sitter.wasm");
}

/** Parse with this language from now on. */
export function useLanguage(loaded: Language): void {
  language = loaded;
  parser = newParser();
}

function newParser(): Parser {
  return new Parser().setLanguage(language);
}

/** A tree, and whether it took so much of its time that the text should not be parsed again in another form. */
export interface Parsed { tree: Tree; isSlow: boolean }

/** Parse a text, or throw an `UnreadableText`. `file` is what an overflow is remembered for. */
export function parseWithinLimits(source: string, file: string): Parsed {
  if (isBroken) throw new UnreadableText(REFUSALS.broken);
  const known = overflowed.get(file);
  if (known && (abandoned.length >= OVERFLOWS_MAX || !isMuchSmaller(sizeOf(source), known))) throw new UnreadableText(REFUSALS.depth);
  const limits = limitsFor(source);
  let tree: Tree | null;
  try {
    tree = parser.parse(limits.read, null, { progressCallback: limits.isOver });
  } catch (error) {
    replaceParser(error);
    overflowed.set(file, sizeOf(source));
    throw new UnreadableText(REFUSALS.depth, { cause: error });
  }
  const refusal = limits.end();
  if (refusal === null && tree) return { tree, isSlow: limits.isUsed(SLOW_PART) };
  tree?.delete();
  parser.reset();
  if (refusal === null) throw new Error("Parse returned null: is a language set?");
  throw new UnreadableText(refusal);
}

interface Limits {
  read: (index: number) => string;
  isOver: () => boolean;
  /** Is this part of the CPU time used up? */
  isUsed: (part: number) => boolean;
  /** To be called after the parse: why the text is refused, or null. */
  end: () => string | null;
}

function limitsFor(source: string): Limits {
  let refusal: string | null = null;
  let isParsing = true;
  let unread = READ_CHARS_MIN + READS_MAX * source.length;
  const cpuMsMax = Math.min(CPU_MS_MIN + CPU_MS_PER_CHAR * source.length, CPU_MS_MAX);
  const started = performance.now();
  const before = process.cpuUsage();
  const isUsed = (part: number): boolean => {
    // The clock is asked first, because it costs a tenth of the other. Other programs slow it down, and must not decide.
    if (performance.now() - started <= part * cpuMsMax) return false;
    const { user, system } = process.cpuUsage(before);
    return (user + system) / 1000 > part * cpuMsMax;
  };
  return {
    isUsed,
    read: index => {
      // The tree keeps this function, and `node.text` reads with it for as long as the tree lives.
      if (!isParsing) return source.slice(index);
      const chunk = source.slice(index, index + CHUNK_CHARS);
      unread -= chunk.length;
      if (unread < 0) refusal ??= REFUSALS.reads;
      // The end of the text, so that the lexer stops where it is.
      return refusal === null ? chunk : "";
    },
    isOver: () => {
      if (refusal === null && isUsed(1)) refusal = REFUSALS.time;
      return refusal !== null;
    },
    end: () => {
      isParsing = false;
      return refusal;
    },
  };
}

/** After an overflow. The trees of other files are whole; the parser is not. */
function replaceParser(error: unknown): void {
  abandoned.push(parser);
  // V8 and JavaScriptCore throw this one before the C stack is full. After anything else its memory cannot be trusted.
  isBroken = !(error instanceof RangeError);
  if (stackPointer) stackPointer.value = stackTop;
  if (!isBroken) parser = newParser();
}

function isMuchSmaller(size: Size, than: Size): boolean {
  if (than.nesting >= NESTING_MIN) return size.nesting < than.nesting * NESTING_LESS;
  return size.chars < than.chars - NESTING_MIN;
}

/** The nesting: open brackets at the deepest place, and directives in the longest row. */
function sizeOf(source: string): Size {
  let [open, deepest, row, longest] = [0, 0, 0, 0];
  for (const [token] of source.matchAll(/[([{]|[)\]}]|^[ \t]*(?:#|\S)/gm)) {
    const last = token[token.length - 1];
    if ("([{".includes(last)) deepest = Math.max(deepest, ++open);
    else if (")]}".includes(last)) open = Math.max(0, open - 1);
    else longest = Math.max(longest, row = last === "#" ? row + 1 : 0);
  }
  return { nesting: deepest + longest, chars: source.length };
}

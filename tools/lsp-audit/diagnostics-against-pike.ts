/**
 * Is every line that `pike` prints in a published diagnostic (ADR 0053)?
 *
 * A separate `pike` process compiles each file. The server may join a line to
 * another message, but it must still be there, in the text or in the related
 * information, and at the line that Pike gives. Each published line stands for
 * one printed line: two mistakes with the same words need two. The exception
 * is what Pike repeats while it compares types, see TYPE_STEP.
 */

import { readFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { Diagnostic } from "vscode-languageserver/node";
import { runPike, type PikeMessage } from "../../tests/helpers/liveQuickFixes";
import { compilerCode } from "../../server/src/features/diagnosticCodes";
import { decodeSource } from "../../server/src/util/sourceDecoder";
import { pikeFiles } from "./definition-judge";

/** A line that Pike printed about the file, with the file's path below the root. */
export interface PrintedLine { file: string; line: number; message: string }

export interface Comparison {
  printed: number;
  /** In no diagnostic. */
  lost: PrintedLine[];
  /** Published at a line other than Pike's. */
  moved: PrintedLine[];
  /** Printed more often than published, at that line. */
  repeated: PrintedLine[];
}

/** One line of a message or of its related information. Lines from another file name it. */
interface ShownLine { text: string; from: number; to: number; path: string | null; used: boolean }

/** Pike's words without its padding: `Got     : int.` is published as `Got: int`. */
const words = (message: string): string => message.trim()
  .replace(/^(Got) +: /, "$1: ").replace(/^((?:Expected|Got): .*)\.$/s, "$1");

/** The heading over the `Got:` that shows the type of a function. It says nothing itself. */
const HEADING = "Function type:";
/** What follows is the call stack of the process that compiled, not about the program. */
const withoutStack = (message: string): string => /^Cast ".*" to program failed in /.test(message) ? message.split("\n")[0] : message;

/** Printed for each step of comparing a type with the mark (program.c, push_type_attribute), not for each use. */
export const TYPE_STEP = /^Using deprecated .+ value\.$/s;

const textOf = ({ message }: Diagnostic): string => typeof message === "string" ? message : message.value;

/** How the server begins a message about another file: `broken.h:3: `. Pike calls the text it compiles `-` at times. */
const ELSEWHERE = /^([^\s:]+\.\w+|-):(\d+): /;

/** A published text with the place it is about. */
function placed(text: string, { start, end }: Diagnostic["range"], path: string | null): ShownLine {
  const [quoted, name, line] = ELSEWHERE.exec(text) ?? [];
  if (quoted === undefined) return { text, from: start.line, to: end.line, path, used: false };
  return { text: text.slice(quoted.length), from: Number(line) - 1, to: Number(line) - 1, path: name, used: false };
}

function shownLines(diagnostics: Diagnostic[], path: string): ShownLine[] {
  return diagnostics.flatMap(diagnostic => [
    placed(textOf(diagnostic), diagnostic.range, null),
    ...(diagnostic.relatedInformation ?? []).map(({ message, location: { uri, range } }) => {
      const other = fileURLToPath(uri);
      return placed(message, range, other === path ? null : other);
    }),
  ]).flatMap(({ text, ...place }) => blocks(text).map(block => ({ ...place, text: block })));
}

/** A published text as the lines Pike printed; the message itself may have line breaks. */
const blocks = (text: string): string[] => text.split(/\n(?=Expected: |Got: )/)
  .map(block => block.trim().replace(FAILED_FILE, "$1"));
/** The server adds the name of the file. */
const FAILED_FILE = /^(Compilation failed\.|Cpp\(\) failed) \([^()]+\)$/;

/** The published line for a printed one: at Pike's line if there is one, unused if there is one. */
function findShown(shown: ShownLine[], file: string, path: string, line: number, text: string): { shown: ShownLine; there: boolean } | null {
  const from = file === path ? null : basename(file);
  const same = shown.filter(({ text: said, path: other }) => said === text && (other && basename(other)) === from);
  const isThere = (candidate: ShownLine): boolean => candidate.from <= line - 1 && line - 1 <= candidate.to;
  const best = same.find(candidate => !candidate.used && isThere(candidate))
    ?? (TYPE_STEP.test(text) ? same.find(isThere) : undefined)
    ?? same.find(candidate => !candidate.used) ?? same.find(isThere) ?? same[0];
  return best ? { shown: best, there: isThere(best) } : null;
}

/** What a `pike` process of its own prints about each Pike file under `root`, by path. */
export async function pikeOutput(root: string, jobs: number): Promise<Map<string, PikeMessage[]>> {
  const output = new Map<string, PikeMessage[]>();
  const queue = pikeFiles(root);
  const work = async (): Promise<void> => {
    for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
      const [{ messages }] = await runPike([{ source: decodeSource(readFileSync(path)).text, file: path, modules: root }]);
      output.set(path, messages);
    }
  };
  await Promise.all(Array.from({ length: jobs }, work));
  return output;
}

/** A published diagnostic, and the code that was switched off meanwhile. */
export type PublishedRow = { file: string; off?: string } & Diagnostic;

/** What Pike prints below a message and as a part of it. */
export const CONTINUES = /^(?:Expected: |Got +: |Index +: |Indexed module was: |Opening '|\(You probably have a cyclic|Error in (?:constant|enum) definition\.)/;

/** What `pike` prints with the code of each line. A line that continues a message has the code of the message. */
function withCodes(messages: PikeMessage[]): (PikeMessage & { code: string })[] {
  const above: Partial<Record<PikeMessage["severity"], string>> = {};
  return messages.filter(({ message }) => words(message) !== HEADING).map(message => {
    const { severity } = message;
    const own = compilerCode(withoutStack(message.message), severity);
    const code = CONTINUES.test(message.message) ? above[severity] ?? own : own;
    above[severity] = code;
    return { ...message, code };
  });
}

/** The codes of what `pike` prints about a file. */
export const codesOf = (messages: PikeMessage[]): string[] => [...new Set(withCodes(messages).map(({ code }) => code))].sort();

export interface SwitchedOff extends Comparison {
  /** How often one code of one file was off. */
  runs: number;
  /** Lines of a code that was off. Only these may be absent. */
  suppressed: number;
  /** Diagnostics with the code that was off. */
  still: PrintedLine[];
}

/**
 * The same while one code of a file is off, for each of `codesOff`: every line
 * with another code must still be published. `rows` has one set for each code.
 */
export function compareSwitchedOff(
  root: string, rows: PublishedRow[], output: Map<string, PikeMessage[]>, codesOff: (path: string) => string[],
): SwitchedOff {
  const total: SwitchedOff = { runs: 0, suppressed: 0, printed: 0, lost: [], moved: [], repeated: [], still: [] };
  for (const [path, messages] of output) {
    const file = relative(root, path);
    for (const off of codesOff(path)) {
      const lines = withCodes(messages);
      const left = lines.filter(({ code }) => code !== off);
      const published = rows.filter(row => row.file === file && row.off === off);
      const { printed, lost, moved, repeated } = compareWithPike(root, published, new Map([[path, left]]));
      total.still.push(...published.filter(({ code }) => code === off).map(row => ({ file, line: row.range.start.line + 1, message: textOf(row) })));
      total.runs++;
      total.suppressed += lines.length - left.length;
      total.printed += printed;
      const say = (line: PrintedLine): PrintedLine => ({ ...line, message: `${line.message} [without ${off}]` });
      total.lost.push(...lost.map(say));
      total.moved.push(...moved.map(say));
      total.repeated.push(...repeated.map(say));
    }
  }
  return total;
}

/**
 * Compare what was published about the files under `root` with what `pike` printed.
 * `unprinted` gets the published lines that stand for none: the server's own among them.
 */
export function compareWithPike(
  root: string, rows: PublishedRow[], output: Map<string, PikeMessage[]>, unprinted: PrintedLine[] = [],
): Comparison {
  const comparison: Comparison = { printed: 0, lost: [], moved: [], repeated: [] };
  for (const [path, messages] of output) {
    const file = relative(root, path);
    const shown = shownLines(rows.filter(row => row.file === file), path);
    for (const { file: from, line, message } of messages) {
      const text = words(withoutStack(message));
      if (text === HEADING) continue;
      comparison.printed++;
      const found = findShown(shown, from, path, line, text);
      const printed = { file, line, message: text };
      if (!found) comparison.lost.push(printed);
      else if (found.shown.used && !TYPE_STEP.test(text)) comparison.repeated.push(printed);
      else if (!found.there) comparison.moved.push(printed);
      if (found) found.shown.used = true;
    }
    unprinted.push(...shown.filter(({ used }) => !used).map(({ text, from }) => ({ file, line: from + 1, message: text })));
  }
  return comparison;
}

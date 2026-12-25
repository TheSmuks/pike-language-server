/**
 * Does the strict types preview show what `pike` prints more when the file
 * really begins with `#pragma strict_types` (ADR 0061)?
 *
 * A `pike` process of its own compiles each file as it is, and another one the
 * file with the pragma as an added first line. What only the second prints
 * must be in the preview, one line higher, and the preview may have nothing
 * else. Lines about headers and inherited files stay where they are. The
 * other diagnostics must be the same with the preview on and off.
 *
 * The server puts a few messages on the name they are about, away from Pike's
 * line. So each one in the preview is also compared with what the server says
 * when the pragma really is the first line: the same range, one line higher.
 *
 * A file that has the pragma is read without it: most of `corpus/files` has
 * one, and would show nothing. What the preview does with the pragma in place
 * is counted apart: it must add nothing.
 */

import { basename, join, relative } from "node:path";
import type { Diagnostic } from "vscode-languageserver/node";
import { PREVIEW_SOURCE } from "../../server/src/features/diagnosticFindings";
import { PREVIEW_START } from "../../server/src/features/strictTypesPreview";
import { runPike, type PikeMessage } from "../../tests/helpers/liveQuickFixes";
import { pikeFiles } from "./definition-judge";
import { compareWithPike, CONTINUES, TYPE_STEP, type Comparison, type PrintedLine } from "./diagnostics-against-pike";
import { sweepDiagnostics, textOnDisk, type Row } from "./diagnostics-sweep";

export interface StrictTypesAudit extends Comparison {
  files: number;
  /** Files with more lines than the preview surely holds. They are not compared. */
  tooMany: number;
  /** Files for which the pragma changes nothing. */
  clean: number;
  /** Files opened with the pragma they have. */
  declared: number;
  /** In another place than with the pragma in the file. */
  misplaced: PrintedLine[];
  /** In the preview, and not printed by `pike`. */
  invented: PrintedLine[];
  /** Files whose other diagnostics are not the same with the preview on. */
  changed: string[];
}

const PRAGMA_LINE = "#pragma strict_types\n";
const PRAGMA = /^[ \t]*#[ \t]*pragma[ \t]+strict_types\b.*$/gm;
/** An empty line for the pragma, so that everything stays on its line. */
export const withoutPragma = (text: string): string => text.replace(PRAGMA, "");

/** Each message with the lines that continue it, as one text. */
function groups(messages: PikeMessage[]): Map<string, PikeMessage[][]> {
  const lastOf: Partial<Record<PikeMessage["severity"], PikeMessage[]>> = {};
  const all: PikeMessage[][] = [];
  for (const message of messages) {
    const above = lastOf[message.severity];
    if (above && (CONTINUES.test(message.message) || message.message === "Function type:" || above.at(-1)?.message === "Function type:")) above.push(message);
    else all.push(lastOf[message.severity] = [message]);
  }
  const byText = new Map<string, PikeMessage[][]>();
  for (const group of all) {
    // Pike writes the fields in an order that changes from process to process.
    const key = JSON.stringify(group.map(({ severity, file, line, message }) => [severity, file, line, message]));
    byText.set(key, [...byText.get(key) ?? [], group]);
  }
  return byText;
}

/** Pike's name for the text it compiles, in what it says at the end of a class. */
const UNNAMED = "-";

/**
 * The numbers of lines of the file itself in a message, one lower: a type can
 * name the line of a class. Two messages count in the file they are about: one
 * in lines, one in characters from the start.
 */
function linesUp(text: string, path: string, isOwn: boolean): string {
  const named = text.replace(new RegExp(`(?<=^${UNNAMED}:|${RegExp.escape(path)}:)\\d+`, "g"), line => String(Number(line) - 1));
  if (!isOwn) return named;
  return named.replace(/(?<=previous declaration on line )\d+/, line => String(Number(line) - 1))
    .replace(/(?<=directive character at )\d+/, at => String(Number(at) - PRAGMA_LINE.length));
}

/** What is said about the file without the added first line. */
function oneLineUp(message: PikeMessage, path: string): PikeMessage {
  const isOwn = message.file === path || message.file === UNNAMED;
  return { ...message, line: isOwn ? message.line - 1 : message.line, message: linesUp(message.message, path, isOwn) };
}

/** The types of a message are published with it, also when Pike gives the place of the declaration for them. */
function withTypes(group: PikeMessage[]): PikeMessage[] {
  const [{ file, line }] = group;
  return group.map(message => /^(?:Expected|Got +): /.test(message.message) ? { ...message, file, line } : message);
}

/** What `pike` prints more about `text` below the pragma, on the lines of `text`. */
export async function addedByPragma(root: string, path: string, text: string): Promise<PikeMessage[]> {
  const compile = async (source: string): Promise<PikeMessage[]> => (await runPike([{ source, file: path, modules: root }]))[0].messages;
  const [plain, strict] = await Promise.all([compile(text), compile(PRAGMA_LINE + text)]);
  const known = groups(plain);
  return [...groups(strict.map(message => oneLineUp(message, path)))]
    // A repeat of what stands there already is left out, see TYPE_STEP.
    .filter(([key, [[{ message }]]]) => !(known.has(key) && TYPE_STEP.test(message)))
    .flatMap(([key, same]) => same.slice(known.get(key)?.length ?? 0).flatMap(withTypes));
}

const unmarked = (row: Row): Row => ({ ...row, message: String(row.message).replace(PREVIEW_START, "") });
/** The place and the words of a diagnostic, as they are without an added first line. */
function placeOf({ file, range: { start, end }, code, message }: Row, root: string, isLower: boolean): string {
  // What has no place in the file stands on the first line with the pragma too.
  const up = isLower && start.line > 0 ? 1 : 0;
  // A message about another file covers the line it stands on, which is another text there.
  const isElsewhere = /^\S+:\d+: /.test(String(message));
  const text = isLower ? linesUp(String(message), join(root, file), !isElsewhere) : String(message);
  return JSON.stringify([file, start.line - up, start.character, end.line - up, isElsewhere || end.character, code, text]);
}
const isPreview = ({ source }: Diagnostic): boolean => source === PREVIEW_SOURCE;

/** PREVIEW_MAX of worker.pike, in messages, of which each has a line at least. */
const LINES_MAX = 900;

export interface StrictTypesOptions {
  /** Some of the files under the root. */
  files?: string[];
  /** For files without the pragma: `withoutPragma` also takes one out of a comment or a string. */
  asTheyAre?: boolean;
}

/** What the preview shows about the files under `root`, against `pike`. */
export async function auditStrictTypes(
  root: string, jobs: number, level: string, { files: all = pikeFiles(root), asTheyAre = false }: StrictTypesOptions = {},
): Promise<StrictTypesAudit> {
  const textOf = asTheyAre ? textOnDisk : (path: string): string => withoutPragma(textOnDisk(path));
  const added = new Map<string, PikeMessage[]>();
  const queue = [...all];
  const work = async (): Promise<void> => {
    for (let path = queue.shift(); path !== undefined; path = queue.shift()) added.set(path, await addedByPragma(root, path, textOf(path)));
  };
  await Promise.all(Array.from({ length: jobs }, work));

  const files = all.filter(path => added.get(path)!.length <= LINES_MAX);
  for (const path of all) if (!files.includes(path)) added.delete(path);
  const declaring = files.filter(path => textOf(path) !== textOnDisk(path));
  const initializationOptions = { strictTypesPreview: level };
  const off = await sweepDiagnostics(root, jobs, { files, textOf });
  const on = await sweepDiagnostics(root, jobs, { files, textOf, initializationOptions });
  const real = await sweepDiagnostics(root, jobs, { files, textOf: path => PRAGMA_LINE + textOf(path) });
  const declared = await sweepDiagnostics(root, jobs, { files: declaring, initializationOptions });

  const invented: PrintedLine[] = [];
  const comparison = compareWithPike(root, on.filter(isPreview).map(unmarked), added, invented);
  invented.push(...declared.filter(isPreview).map(({ file, range, message }) => ({ file, line: range.start.line + 1, message: `${String(message)} [declared]` })));
  // A message about a header stands on the #include, which is a line lower too.
  const places = new Set(real.map(row => placeOf(row, root, true)));
  const misplaced = on.filter(isPreview).map(unmarked).filter(row => !places.has(placeOf(row, root, false)))
    .map(({ file, range, message }) => ({ file, line: range.start.line + 1, message: String(message) }));
  const plain = (rows: Row[], file: string): string => JSON.stringify(rows.filter(row => row.file === file && row.source === "pike"));
  return {
    ...comparison, files: files.length, tooMany: all.length - files.length, clean: [...added.values()].filter(messages => messages.length === 0).length,
    declared: declaring.length, misplaced, invented,
    changed: files.map(path => relative(root, path)).filter(file => plain(on, file) !== plain(off, file)),
  };
}

export const mistakesOf = ({ lost, misplaced, repeated, invented, changed }: StrictTypesAudit): number =>
  lost.length + misplaced.length + repeated.length + invented.length + changed.length;

export function strictTypesReport(audit: StrictTypesAudit): string {
  const { printed, lost, moved, misplaced, repeated, invented, changed } = audit;
  const lines = Object.entries({ lost, misplaced, repeated, invented }).flatMap(([name, found]) =>
    found.map(({ file, line, message }) => `strict ${name}\t${basename(file)}:${line}\t${message.replaceAll("\n", " ")}`));
  return [...lines, ...changed.map(file => `strict changed\t${file}`),
    `strict_types: ${printed} lines that only the pragma brings, in ${audit.files - audit.clean} of ${audit.files} files: `
    + `${printed - lost.length - repeated.length} shown, ${lost.length} lost, ${repeated.length} repeated and shown once, ${invented.length} invented`,
    `${misplaced.length} in another place than with the pragma in the file; ${moved.length} on a name away from Pike's line, as with the pragma`,
    `${changed.length} files whose other diagnostics changed; ${audit.declared} files opened with their own pragma; ${audit.tooMany} files with too many messages to compare`].join("\n");
}

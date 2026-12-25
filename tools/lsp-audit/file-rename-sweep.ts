#!/usr/bin/env bun
/**
 * Rename every file of a workspace and let Pike judge the result.
 *
 * As an editor does: ask `workspace/willRenameFiles`, apply the edits of the
 * answer, rename the file. Then every program must do what it did before. The
 * question is asked in four server states: those of `audit-session.ts`, and
 * `closed`, with no file open and no cache.
 *
 * Every distinct answer is applied to a copy of the workspace. There the
 * programs run that ran before, and Pike compiles the other files that it
 * compiled before. `--all` takes all of them each time; without it, those that
 * are built from an edited file, from the renamed one, or, as they are written
 * afterwards, from one of its new name.
 *
 * - `broken`: a program behaves differently, and the server had said nothing.
 *   Listed in known-failures/file-rename-*.json, and there is none.
 * - `flagged`: the server gave the edits it is sure of, if any, and named the
 *   places that it is not sure of. Not counted as followed.
 * - `declined`: the server gave no edits and said why. This list and the one
 *   before it say also what breaks then, or that nothing does.
 * - `disagrees`: another answer in another state.
 *
 * `--no-edits` asks nobody and renames only: what a file rename breaks without
 * the server. `--used` gives each file names that the workspace has already,
 * every one of them or, with `--sample n`, n over all files.
 *
 * Usage: bun tools/lsp-audit/file-rename-sweep.ts [--root dir | --fixtures dir]
 *          [--server server.mjs] [--no-edits] [--used [--sample n]] [--all]
 *          [--out sweep.json] [--write-known file.json]
 */

import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { flag, inParallel, readWorkspace, sessionsIn, useOwnCache, type AuditSession, type ServerState, type Workspace } from "./audit-session";
import { writeKnownFailures, type Failures } from "./known-failures";
import { NEW_NAME, type TextEdit } from "./rename-answers";
import {
  benchOf, compileFile, complaint, editedFiles, inCopies, isSameRun, programFiles, runProgram, type Bench, type Outcome,
} from "./rename-run-sweep";
import { initParser } from "../../server/src/parser";

const JOBS_MAX = 8;
const FIXTURES_MAX = 6;
export const FILE_RENAME_STATES = ["open", "first", "later", "closed"] as const;
type State = typeof FILE_RENAME_STATES[number];

export type Renames = ReadonlyArray<readonly [from: string, to: string]>;

/** One rename as an editor would do it, and what the server answered. */
export interface FileRename {
  /** One file as a rule. */
  renames: Renames;
  edits: ReadonlyMap<string, TextEdit[]>;
  /** What the server told the user, when it did. */
  message: string | null;
  states: State[];
}

export interface FileRenameSweep {
  /** Programs that run, and other files that compile, before any rename. */
  programs: number;
  compiles: number;
  /** Renames asked for, over all states. */
  asked: number;
  /** Distinct answers over all states, by what they were. */
  edited: number;
  untouched: number;
  flaggedCount: number;
  declinedCount: number;
  /** Programs that a rename broke without a word, each counted for each rename. */
  brokenPrograms: number;
  pikeRuns: number;
  /** Edited or untouched, with no program that Pike accepts to judge them. */
  unjudged: string[];
  /** Milliseconds the slowest answer took, per state. */
  slowestMs: Record<State, number>;
  failures: { broken: Failures; flagged: Failures; declined: Failures; disagrees: Failures };
}

const stemOf = (file: string): string => basename(file, extname(file));
const inPlace = (file: string, stem: string): string => join(dirname(file), stem + extname(file));

/** The new names to ask for, for each file. */
function targets(workspace: Workspace, isUsed: boolean, sample: number): Array<[from: string, to: string]> {
  const files = [...workspace.texts.keys()];
  if (!isUsed) return files.map(file => [file, inPlace(file, NEW_NAME)]);
  const stems = [...workspace.texts.values()].flatMap(text => text.match(/(?<![\p{L}\p{N}_])[\p{L}_][\p{L}\p{N}_-]*/gu) ?? []);
  const names = [...new Set([...files.map(stemOf), ...stems, "Gmp", "Stdio", "write"])].sort();
  const pairs = files.flatMap(file => names.map((name): [string, string] => [file, inPlace(file, name)]))
    // An editor asks before it overwrites a file or folder, and that is another matter.
    .filter(([from, to]) => from !== to && !files.some(file => file === to || file.startsWith(`${to}/`)));
  const step = sample > 0 ? Math.max(1, pairs.length / sample) : 1;
  return Array.from({ length: Math.min(sample || pairs.length, pairs.length) }, (_, index) => pairs[Math.floor(index * step)]);
}

/** With the edits the server is sure of, or instead of any, it names the places that it is not sure of. */
const FLAG = "Lines that may name ";
export type Outcomes = "edited" | "untouched" | "flagged" | "declined";
export const outcomeOf = ({ edits, message }: FileRename): Outcomes =>
  message === null ? edits.size > 0 ? "edited" : "untouched" : message.startsWith(FLAG) ? "flagged" : "declined";

async function answer(session: AuditSession, renames: Renames): Promise<Omit<FileRename, "states">> {
  const said = await session.willRename(renames);
  const [[from]] = renames;
  const { changes = {} } = (said?.edit ?? {}) as { changes?: Record<string, TextEdit[]> };
  const edits = new Map(Object.entries(changes).map(([uri, list]) => [session.fileOf(uri) ?? uri, list]));
  if (said && said.messages.length > 1) throw new Error(`${from}: more than one message: ${said.messages.join(" | ")}`);
  if (said && said.messages.length > 0 && edits.size > 0 && !said.messages[0].startsWith(FLAG)) throw new Error(`${from}: edits and a refusal: ${said.messages[0]}`);
  return { renames, edits, message: said?.messages[0] ?? null };
}

const signature = ({ renames, edits, message }: Omit<FileRename, "states">): string => JSON.stringify([
  renames, message, [...edits].map(([file, list]) => [file, list.map(({ range: { start } }) => `${start.line}:${start.character}`).sort()]).sort()]);

interface Options { serverPath?: string; isAsked: boolean; isUsed: boolean; sample: number; isAll: boolean; jobs: number }

/** The distinct answers of all states. */
export async function askForFileRenames(
  workspace: Workspace, asked: Renames[], { serverPath, isAsked }: Pick<Options, "serverPath" | "isAsked">, slowestMs: Record<State, number>,
): Promise<FileRename[]> {
  if (!isAsked) return asked.map(renames => ({ renames, edits: new Map(), message: null, states: ["open"] }));
  const answers = new Map<string, FileRename>();
  for (const state of FILE_RENAME_STATES) {
    const kept: ServerState = state === "closed" ? "first" : state;
    const sessions = await sessionsIn(kept, workspace, serverPath);
    for (const renames of asked) {
      // A folder or a link has no text to open.
      const [file = null] = [renames[0][0], ...workspace.texts.keys()].filter(each => workspace.texts.has(each));
      const session = await sessions.open(state === "closed" ? null : file);
      const start = performance.now();
      const given = await answer(session, renames);
      slowestMs[state] = Math.max(slowestMs[state], Math.round(performance.now() - start));
      await session.close();
      const known = answers.get(signature(given));
      if (known) known.states.push(state);
      else answers.set(signature(given), { ...given, states: [state] });
    }
    await sessions.dispose();
  }
  return [...answers.values()];
}

/** The texts of the workspace after the rename. */
function textsAfter(bench: Bench, edited: ReadonlyMap<string, Buffer>, { renames }: FileRename): Map<string, string> {
  return new Map([...bench.texts].map(([file, text]) => [placeAfter(renames, file), edited.get(file)?.toString("utf8") ?? text]));
}

/** Where a file is after the renames. */
function placeAfter(renames: Renames, file: string): string {
  for (const [from, to] of renames) if (file === from || file.startsWith(`${from}/`)) return to + file.slice(from.length);
  return file;
}

/** Each program and file that the rename can change, by what Pike has to do with it. */
function judges(bench: Bench, edited: ReadonlyMap<string, Buffer>, rename: FileRename, isAll: boolean): Array<[string, Outcome, typeof runProgram]> {
  const every = [
    ...[...bench.stable].map(([file, before]): [string, Outcome, typeof runProgram] => [file, before, runProgram]),
    ...[...bench.compiles].map(([file, before]): [string, Outcome, typeof runProgram] => [file, before, compileFile]),
  ];
  if (isAll) return every;
  const after = programFiles(textsAfter(bench, edited, rename));
  const [[from, to]] = rename.renames;
  const touched = [from, ...edited.keys()];
  return every.filter(([file]) => touched.some(each => bench.builtFrom.get(file)?.has(each)) || after.get(placeAfter(rename.renames, file))?.has(to));
}

/** Apply a rename in a copy, and say what every program that it changes does then. */
export async function judge(bench: Bench, directory: string, rename: FileRename, isAll: boolean): Promise<{ broken: string[]; runs: number }> {
  if (directory === bench.root) throw new Error("the judge needs a copy: it takes the files as they were from the workspace");
  const { renames } = rename;
  const [[from, to]] = renames;
  const [old, stem] = [stemOf(from), stemOf(to)];
  const edited = editedFiles(bench, { key: from, name: old, edits: rename.edits, states: [] });
  if (typeof edited === "string") return { broken: [edited], runs: 0 };
  for (const [file, bytes] of edited) writeFileSync(join(directory, file), bytes);
  const files = judges(bench, edited, rename, isAll);
  const broken: string[] = [];
  const done: Array<readonly [string, string]> = [];
  try {
    for (const [source, target] of renames) {
      if (existsSync(join(directory, target))) throw new Error(`${target} exists`);
      mkdirSync(dirname(join(directory, target)), { recursive: true });
      renameSync(join(directory, source), join(directory, target));
      done.unshift([source, target]);
    }
    for (const [file, before, run] of files) {
      const after = await run(directory, placeAfter(renames, file));
      // A program can print its own name, and Pike that of a class.
      const output = after.output.replaceAll(stem, old);
      if (isSameRun({ ...before, output: before.output.replaceAll(stem, old) }, { ...after, output })) continue;
      broken.push(`${file}: ${complaint(before, after, directory)}`);
    }
    return { broken, runs: files.length };
  } finally {
    for (const [source, target] of done) renameSync(join(directory, target), join(directory, source));
    for (const file of edited.keys()) cpSync(join(bench.root, file), join(directory, file));
  }
}

const keyOf = ({ renames: [[from, to]], states }: FileRename): string =>
  `${from}${stemOf(to) === NEW_NAME ? "" : ` to ${basename(to)}`}${states.includes("open") ? "" : ` ${states[0]}`}`;

export function emptySweep(): FileRenameSweep {
  return {
    programs: 0, compiles: 0, asked: 0, edited: 0, untouched: 0, flaggedCount: 0, declinedCount: 0, brokenPrograms: 0, pikeRuns: 0, unjudged: [],
    slowestMs: { open: 0, first: 0, later: 0, closed: 0 }, failures: { broken: {}, flagged: {}, declined: {}, disagrees: {} },
  };
}

export async function runFileRenameSweep(workspace: Workspace, options: Options): Promise<FileRenameSweep> {
  const sweep = emptySweep();
  const pairs = targets(workspace, options.isUsed, options.sample).map((pair): Renames => [pair]);
  const answers = await askForFileRenames(workspace, pairs, options, sweep.slowestMs);
  const bench = await benchOf(workspace, options.jobs);
  Object.assign(sweep, { programs: bench.stable.size, compiles: bench.compiles.size, asked: options.isAsked ? pairs.length * FILE_RENAME_STATES.length : 0 });
  const { failures } = sweep;
  for (const each of answers) {
    if (options.isAsked && each.states.length < FILE_RENAME_STATES.length) {
      failures.disagrees[keyOf(each)] = `in ${each.states.join(", ")}: ${each.message ?? `edits ${[...each.edits.keys()].join(" ") || "nothing"}`}`;
    }
  }
  await inCopies(workspace.root, options.jobs, answers, async (directory, rename) => {
    const { broken, runs } = await judge(bench, directory, rename, options.isAll);
    sweep.pikeRuns += runs;
    const key = keyOf(rename);
    const outcome = outcomeOf(rename);
    if (outcome === "flagged" || outcome === "declined") {
      sweep[`${outcome}Count`]++;
      failures[outcome][key] = `${rename.message} [${broken.length === 0 ? "nothing breaks" : `breaks ${broken.length}`}]`;
      return;
    }
    sweep[outcome]++;
    if (runs === 0) sweep.unjudged.push(key);
    sweep.brokenPrograms += broken.length;
    if (broken.length > 0) failures.broken[key] = broken.join("; ");
  });
  return sweep;
}

/** The sweep of each workspace in a directory, as one: places are `workspace/file`. */
export async function sweepFileFixtures(directory: string, options: Options): Promise<FileRenameSweep> {
  const total = emptySweep();
  await inParallel(readdirSync(directory).sort(), FIXTURES_MAX, async (name) => {
    const sweep = await runFileRenameSweep(readWorkspace(join(directory, name)), { ...options, jobs: 2 });
    for (const count of ["programs", "compiles", "asked", "edited", "untouched", "flaggedCount", "declinedCount", "brokenPrograms", "pikeRuns"] as const) total[count] += sweep[count];
    total.unjudged.push(...sweep.unjudged.map(each => `${name}/${each}`));
    for (const state of FILE_RENAME_STATES) total.slowestMs[state] = Math.max(total.slowestMs[state], sweep.slowestMs[state]);
    for (const list of ["broken", "flagged", "declined", "disagrees"] as const) {
      for (const [key, why] of Object.entries(sweep.failures[list])) total.failures[list][`${name}/${key}`] = why;
    }
  });
  return total;
}

async function main(): Promise<void> {
  useOwnCache();
  await initParser();
  const start = performance.now();
  const has = (name: string): boolean => process.argv.includes(`--${name}`);
  const options: Options = {
    serverPath: flag("server"), isAsked: !has("no-edits"), isUsed: has("used"), sample: Number(flag("sample") ?? 0), isAll: has("all"),
    jobs: Math.min(JOBS_MAX, availableParallelism()),
  };
  const fixtures = flag("fixtures");
  const sweep = fixtures ? await sweepFileFixtures(resolve(fixtures), options)
    : await runFileRenameSweep(readWorkspace(resolve(flag("root") ?? join(import.meta.dir, "../../corpus/files"))), options);
  const { failures, unjudged, ...counts } = sweep;
  console.log(JSON.stringify({
    ...counts, unjudged: unjudged.length, brokenRenames: Object.keys(failures.broken).length,
    disagrees: Object.keys(failures.disagrees).length, ms: Math.round(performance.now() - start),
  }));
  const out = flag("out");
  if (out) { mkdirSync(dirname(resolve(out)), { recursive: true }); writeFileSync(out, JSON.stringify(sweep, null, 1)); }
  const known = flag("write-known");
  if (known) writeKnownFailures(known, { ...failures });
}

if (import.meta.main) {
  await main();
  process.exit(0);
}

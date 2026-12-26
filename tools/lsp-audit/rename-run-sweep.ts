#!/usr/bin/env bun
/**
 * Rename every name of a workspace and let Pike judge the result.
 *
 * A rename changes no program: each one must exit with the same status and
 * print the same output as before. The sweep asks the server for the rename of
 * every name, at declarations and at uses, in three server states
 * (`audit-session.ts`), applies each distinct set of edits to a copy of the
 * workspace, runs the programs that depend on an edited file, and restores the
 * copy. When no program runs an edited file, Pike compiles it and the files
 * that depend on it: a weaker judge, which does not see a member that is
 * missing at run time. What neither can judge is counted apart.
 *
 * What counts as a failure, each with its own list in
 * known-failures/rename-*.json:
 * - `broken`: a program behaves differently, or an edit replaces other text.
 * - `refused`: the server declined. Listed so that refusing everything is not
 *   a way to pass.
 * - `unexplained`: it declined with a reason that is none (a timeout).
 * - `disagrees`: rename edits other places than references lists, or answers
 *   something else in another state or from another place of the same name.
 *
 * A program that prints the time is not counted: programs run twice, at least
 * RERUN_GAP_MS apart, before any rename, and one that seems to break is run
 * again unedited.
 *
 * Usage: bun tools/lsp-audit/rename-run-sweep.ts [--root dir | --fixtures dir]
 *          [--server server.mjs] [--jobs N] [--out sweep.json] [--write-known file.json]
 *
 * `--fixtures` takes a directory of workspaces, one per case, and gives every
 * name of every file its own server; `--root` one per file.
 */

import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { flag, foldersIn, inParallel, readWorkspace, SERVER_STATES, useOwnCache, type Position, type ServerState, type Workspace } from "./audit-session";
import { writeKnownFailures, type Failures } from "./known-failures";
import {
  askForNewNames, askInEveryState, askInProcesses, disagreements, editedPlaces, isExplained, NEW_NAME, refusals, said,
  type RenameAnswer, type StateAnswers, type TextEdit,
} from "./rename-answers";
import { initParser } from "../../server/src/parser";

/** More than the second a clock is usually printed to. */
const RERUN_GAP_MS = 1_100;
const PROGRAM_TIMEOUT_MS = 10_000;
const JOBS_MAX = 8;
/** Fixture workspaces swept at the same time: most of a question is waiting for a server to start or stop. */
const FIXTURES_MAX = 8;
/** `pike -e` with a file to compile; what it says about the file goes to stderr. */
const COMPILE = "mixed err = catch(compile_file(argv[-1])); exit(!!err);";

export interface Outcome { status: number | null; output: string; error: string }

/** One distinct set of edits, and the states that gave it. */
export interface Rename {
  key: string;
  name: string;
  edits: ReadonlyMap<string, TextEdit[]>;
  states: ServerState[];
  /** What the edits write, when it is not `NEW_NAME`. */
  newName?: string;
}

export const FAILURE_LISTS = ["broken", "refused", "unexplained", "disagrees"] as const;

export interface RenameSweep {
  programs: number;
  /** Programs whose output differs from run to run. */
  unstable: string[];
  /** Per state: names asked, how many of them were refused, distinct edits, and distinct edits that break a program. */
  states: Record<ServerState, { asked: number; refused: number; renames: number; broken: number }>;
  /** Distinct sets of edits over all states, by who judged them. */
  renames: number;
  ran: number;
  compiled: number;
  unjudged: string[];
  pikeRuns: number;
  failures: Record<typeof FAILURE_LISTS[number], Failures>;
}

const place = ({ line, character }: Position): string => `${line + 1}:${character + 1}`;

/** The distinct renames of all states, each under the first place it was asked at. */
export function distinctRenames(answers: Record<ServerState, StateAnswers>): Rename[] {
  const renames = new Map<string, Rename>();
  const keys = new Set<string>();
  for (const state of SERVER_STATES) {
    for (const answer of answers[state].values()) {
      if (answer.refusal !== null) continue;
      const known = renames.get(signature(answer));
      if (!known) {
        // Another state can answer something else at the same place.
        const key = keys.has(answer.key) ? `${answer.key} ${state}` : answer.key;
        keys.add(key);
        renames.set(signature(answer), { key, name: answer.name, edits: answer.edits, states: [state] });
      }
      else if (!known.states.includes(state)) known.states.push(state);
    }
  }
  return [...renames.values()];
}

const signature = (answer: RenameAnswer): string => `${answer.name} ${editedPlaces(answer).join(" ")}`;

/** The same edits, with another new name. */
export function renamedTo({ edits, ...rename }: Rename, newName: string): Rename {
  return {
    ...rename, newName,
    edits: new Map([...edits].map(([file, list]) => [file, list.map(edit => ({ ...edit, newText: newName }))])),
  };
}

/** `text` with the edits applied, or what is wrong with them. */
function applyEdits(text: string, edits: TextEdit[], name: string): { text: string } | { problem: string } {
  const lines = text.split("\n");
  const lastFirst = [...edits].sort((a, b) =>
    b.range.start.line - a.range.start.line || b.range.start.character - a.range.start.character);
  for (const { range: { start, end }, newText } of lastFirst) {
    const line = lines[start.line] ?? "";
    const replaced = line.slice(start.character, end.character);
    if (start.line !== end.line || replaced !== name) return { problem: `edit at ${place(start)} replaces ${JSON.stringify(replaced)}` };
    lines[start.line] = line.slice(0, start.character) + newText + line.slice(end.character);
  }
  return { text: lines.join("\n") };
}

/** The paths Pike needs: of several folders, those of the file's own first, as the server has them (ADR 0062). */
function pathsFor(directory: string, file: string): string[] {
  const folders = foldersIn(directory);
  const ofFile = folders.filter(folder => join(directory, file).startsWith(`${folder}/`));
  return [...new Set([...ofFile, ...folders])].flatMap(folder => [`-M${folder}`, `-I${folder}`, `-P${folder}`]);
}

function runPike(directory: string, file: string, args: string[] = []): Promise<Outcome> {
  return new Promise((done, fail) => {
    const pike = spawn(process.env.PIKE_BINARY ?? "pike", [...pathsFor(directory, file), ...args, join(directory, file)], {
      cwd: directory, timeout: PROGRAM_TIMEOUT_MS, stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let error = "";
    pike.stdout.on("data", chunk => { output += chunk; });
    pike.stderr.on("data", chunk => { error += chunk; });
    pike.once("error", fail);
    pike.once("close", status => done({ status, output, error }));
  });
}

export const runProgram = (directory: string, file: string): Promise<Outcome> => runPike(directory, file);
export const compileFile = (directory: string, file: string): Promise<Outcome> => runPike(directory, file, ["-e", COMPILE]);

/**
 * What each program is built from: the files its text names, and theirs. A
 * name in a comment counts too, so this errs towards running too much.
 */
export function programFiles(texts: ReadonlyMap<string, string>): Map<string, Set<string>> {
  const named = new Map<string, string[]>();
  for (const [file, text] of texts) {
    const words = new Set(text.match(/\w+/g) ?? []);
    named.set(file, [...texts.keys()].filter(other => text.includes(basename(other)) ||
      other.split("/").some(part => words.has(part.replace(/\.\w+$/, "")))));
  }
  const closures = new Map<string, Set<string>>();
  for (const file of texts.keys()) {
    const closure = new Set([file]);
    // A Set iterates over what is added on the way, and holds each file once.
    for (const member of closure) for (const other of named.get(member) ?? []) closure.add(other);
    closures.set(file, closure);
  }
  return closures;
}

/** Run `task` on every item, `jobs` at a time, each worker with its own copy of the workspace. */
export async function inCopies<T>(
  root: string, jobs: number, items: readonly T[], task: (directory: string, item: T) => Promise<void>,
): Promise<void> {
  const scratch = mkdtempSync(join(tmpdir(), "pike-rename-run-"));
  const directories = Array.from({ length: Math.min(jobs, items.length) }, (_, worker) => join(scratch, `${worker}`));
  for (const directory of directories) cpSync(root, directory, { recursive: true, verbatimSymlinks: true });
  try {
    await inParallel(items, jobs, (item, worker) => task(directories[worker], item));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export const isSameRun = (a: Outcome, b: Outcome): boolean => a.status === b.status && a.output === b.output;

/** Each program that exits with 0 and prints the same twice; the others that exit with 0. */
async function runUnedited(
  root: string, jobs: number, files: string[],
): Promise<{ stable: Map<string, Outcome>; unstable: string[] }> {
  const first = new Map<string, Outcome>();
  const second = new Map<string, Outcome>();
  await inCopies(root, jobs, files, async (directory, file) => { first.set(file, await runProgram(directory, file)); });
  const runnable = files.filter(file => first.get(file)?.status === 0);
  await new Promise(done => setTimeout(done, RERUN_GAP_MS));
  await inCopies(root, jobs, runnable, async (directory, file) => { second.set(file, await runProgram(directory, file)); });
  const stable = new Map<string, Outcome>();
  const unstable: string[] = [];
  for (const file of runnable) {
    const [before, again] = [first.get(file), second.get(file)];
    if (before && again && isSameRun(before, again)) stable.set(file, before);
    else unstable.push(file);
  }
  return { stable, unstable };
}

/** Pike's own words for what went wrong, without the warnings an unedited run has too. */
export function complaint(before: Outcome, after: Outcome, directory: string): string {
  const known = new Set(before.error.split("\n"));
  const lines = after.error.replaceAll(`${directory}/`, "").split("\n");
  const line = lines.find(text => text.trim() !== "" && !known.has(text) && !text.includes("Warning:"));
  return `exit ${after.status}: ${line?.trim() ?? "other output"}`;
}

export interface Bench {
  root: string;
  texts: ReadonlyMap<string, string>;
  /** What each stable program did before any rename. */
  stable: ReadonlyMap<string, Outcome>;
  /** The files Pike compiles as they are, without those a program runs. */
  compiles: ReadonlyMap<string, Outcome>;
  builtFrom: ReadonlyMap<string, ReadonlySet<string>>;
}

/** What a judged rename did: who judged it, and what went wrong. */
interface Verdict { ran: number; compiled: number; why: string | null; unstable?: string }

/** The edited files as bytes, in the encoding they had, or what is wrong with the edits. */
export function editedFiles({ root, texts }: Bench, { edits, name }: Rename): Map<string, Buffer> | string {
  const edited = new Map<string, Buffer>();
  for (const [file, list] of edits) {
    const text = texts.get(file);
    if (text === undefined) return `edits ${file}, which is not in the workspace`;
    const result = applyEdits(text, list, name);
    if ("problem" in result) return `${file}: ${result.problem}`;
    const before = readFileSync(join(root, file));
    const encoding = (["utf8", "latin1"] as const).find(each => Buffer.from(text, each).equals(before));
    if (!encoding) return `${file} is in an encoding this sweep cannot write`;
    edited.set(file, Buffer.from(result.text, encoding));
  }
  return edited;
}

/** Apply a rename in `directory`, and run or compile what is built from an edited file. */
async function judge(bench: Bench, directory: string, rename: Rename): Promise<Verdict> {
  const edited = editedFiles(bench, rename);
  const unused = editedFiles(bench, renamedTo(rename, NEW_NAME));
  if (typeof edited === "string") return { ran: 0, compiled: 0, why: edited };
  if (typeof unused === "string") return { ran: 0, compiled: 0, why: unused };
  const write = (files: Map<string, Buffer>): void => { for (const [file, bytes] of files) writeFileSync(join(directory, file), bytes); };
  const restore = (): void => { for (const file of edited.keys()) cpSync(join(bench.root, file), join(directory, file)); };
  const isBuiltFromEdited = (file: string): boolean => [...edited.keys()].some(each => bench.builtFrom.get(file)?.has(each));
  const programs = [...bench.stable].filter(([file]) => isBuiltFromEdited(file));
  const judges = programs.length > 0 ? programs : [...bench.compiles].filter(([file]) => isBuiltFromEdited(file));
  const run = programs.length > 0 ? runProgram : compileFile;
  const verdict: Verdict = { ran: programs.length, compiled: programs.length > 0 ? 0 : judges.length, why: null };
  write(edited);
  try {
    for (const [program, before] of judges) {
      const after = await run(directory, program);
      if (isSameRun(before, { ...after, output: after.output.replaceAll(NEW_NAME, rename.name) })) continue;
      if (rename.newName !== undefined) {
        // It may print its names, so compare with what it prints when nothing else has the new one.
        write(unused);
        const { output, ...outcome } = await run(directory, program);
        if (isSameRun(after, { ...outcome, output: output.replaceAll(NEW_NAME, rename.newName) })) { write(edited); continue; }
      }
      restore();
      // Unedited, it may print something else by now too.
      if (!isSameRun(before, await run(directory, program))) return { ...verdict, unstable: program };
      return { ...verdict, why: `${program}: ${complaint(before, after, directory)}` };
    }
    return verdict;
  } finally {
    restore();
  }
}

export async function benchOf({ root, texts }: Workspace, jobs: number): Promise<Bench & { unstable: string[] }> {
  const { stable, unstable } = await runUnedited(root, jobs, [...texts.keys()].filter(file => file.endsWith(".pike")));
  const compiles = new Map<string, Outcome>();
  const others = [...texts.keys()].filter(file => !stable.has(file) && !file.endsWith(".h"));
  await inCopies(root, jobs, others, async (directory, file) => {
    const outcome = await compileFile(directory, file);
    if (outcome.status === 0) compiles.set(file, outcome);
  });
  return { root, texts, stable, compiles, builtFrom: programFiles(texts), unstable };
}

/** Judge what the server answered in every state. */
export async function runRenameSweep(
  workspace: Workspace, answers: Record<ServerState, StateAnswers>, jobs = Math.min(JOBS_MAX, availableParallelism()),
): Promise<RenameSweep> {
  const renames = distinctRenames(answers);
  const sweep = await judgeRenames(workspace, renames, jobs);
  Object.assign(sweep.failures, refusals(answers), { disagrees: disagreements(answers) });
  for (const state of SERVER_STATES) {
    const all = [...answers[state].values()];
    const given = renames.filter(({ states }) => states.includes(state));
    sweep.states[state] = {
      asked: all.length, refused: all.filter(({ refusal }) => refusal !== null).length, renames: given.length,
      broken: given.filter(({ key }) => key in sweep.failures.broken).length,
    };
  }
  return sweep;
}

export async function judgeRenames(workspace: Workspace, renames: Rename[], jobs: number): Promise<RenameSweep> {
  const { unstable, ...bench } = await benchOf(workspace, jobs);
  const sweep: RenameSweep = { ...emptySweep(), programs: bench.stable.size, unstable, renames: renames.length };
  await inCopies(workspace.root, jobs, renames, async (directory, rename) => {
    const { ran, compiled, why, unstable: program } = await judge(bench, directory, rename);
    sweep.pikeRuns += ran + compiled;
    if (ran > 0) sweep.ran++;
    else if (compiled > 0) sweep.compiled++;
    else if (why === null) sweep.unjudged.push(rename.key);
    if (program) unstable.push(program);
    if (why !== null) sweep.failures.broken[rename.key] = why;
  });
  return sweep;
}

/** The new names that a fixture lists, judged: added to the failures of its sweep. */
async function sweepNewNames(workspace: Workspace, sweep: RenameSweep, serverPath?: string): Promise<void> {
  const answers = await askForNewNames(workspace, serverPath);
  const renames: Rename[] = [];
  for (const state of SERVER_STATES) {
    for (const [index, answer] of answers[state].entries()) {
      const { key, name, edits, newName, refusal } = answer;
      const open = answers.open[index];
      if (state !== "open" && said(answer) === said(open)) continue;
      if (state !== "open") sweep.failures.disagrees[`${key} ${state}`] = `${said(answer)}; with every file open: ${said(open)}`;
      if (refusal === null) renames.push({ key: state === "open" ? key : `${key} ${state}`, name, edits, states: [state], newName });
      else sweep.failures[isExplained(refusal) ? "refused" : "unexplained"][key] = refusal;
    }
  }
  if (renames.length === 0) return;
  const { failures: { broken }, ran, pikeRuns, unjudged } = await judgeRenames(workspace, renames, 1);
  Object.assign(sweep.failures.broken, broken);
  sweep.unjudged.push(...unjudged);
  sweep.renames += renames.length;
  sweep.ran += ran;
  sweep.pikeRuns += pikeRuns;
}

function emptySweep(): RenameSweep {
  const none = (): RenameSweep["states"][ServerState] => ({ asked: 0, refused: 0, renames: 0, broken: 0 });
  return {
    programs: 0, unstable: [], states: { open: none(), first: none(), later: none() },
    renames: 0, ran: 0, compiled: 0, unjudged: [], pikeRuns: 0,
    failures: { broken: {}, refused: {}, unexplained: {}, disagrees: {} },
  };
}

/** The sweep of each workspace in a directory, as one: places are `workspace/file:…`. */
export async function sweepFixtures(directory: string, serverPath?: string): Promise<RenameSweep> {
  const names = readdirSync(directory).sort();
  const total = emptySweep();
  await inParallel(names, FIXTURES_MAX, async (name) => {
    const workspace = readWorkspace(join(directory, name));
    const sweep = await runRenameSweep(workspace, await askInEveryState(workspace, serverPath), 1);
    await sweepNewNames(workspace, sweep, serverPath);
    for (const count of ["programs", "renames", "ran", "compiled", "pikeRuns"] as const) total[count] += sweep[count];
    for (const list of ["unstable", "unjudged"] as const) total[list].push(...sweep[list].map(each => `${name}/${each}`));
    for (const state of SERVER_STATES) {
      for (const count of ["asked", "refused", "renames", "broken"] as const) total.states[state][count] += sweep.states[state][count];
    }
    for (const list of FAILURE_LISTS) {
      for (const [key, why] of Object.entries(sweep.failures[list])) total.failures[list][`${name}/${key}`] = why;
    }
  });
  return total;
}

async function main(): Promise<void> {
  useOwnCache();
  await initParser();
  const start = performance.now();
  const fixtures = flag("fixtures");
  const workspace = readWorkspace(resolve(flag("root") ?? join(import.meta.dir, "../../corpus/files")));
  const serverPath = flag("server");
  const sweep = fixtures ? await sweepFixtures(resolve(fixtures), serverPath)
    : await runRenameSweep(workspace, await askInProcesses(workspace.root, serverPath), Number(flag("jobs") ?? 0) || undefined);
  const { failures, unjudged, ...counts } = sweep;
  const lengths = Object.entries(failures).map(([list, entries]) => [list, Object.keys(entries).length]);
  console.log(JSON.stringify({ ...counts, unjudged: unjudged.length, ...Object.fromEntries(lengths), ms: Math.round(performance.now() - start) }));
  const out = flag("out");
  if (out) writeFileSync(out, JSON.stringify(sweep));
  const known = flag("write-known");
  if (known) writeKnownFailures(known, failures);
}

if (import.meta.main) {
  await main();
  process.exit(0);
}

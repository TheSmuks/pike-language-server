#!/usr/bin/env bun
/**
 * Rename every declaration of a workspace and let Pike judge the result.
 *
 * A rename changes no program: each one must exit with the same status and
 * print the same output as before. The sweep asks the server for every rename,
 * applies each to a copy of the workspace, runs the programs that depend on an
 * edited file, and restores the copy.
 *
 * Three things count as a failure, each with its own list in
 * known-failures/rename-run.json:
 * - `broken`: a program behaves differently, or an edit replaces other text.
 * - `refused`: the server declined. Listed so that refusing everything is not
 *   a way to pass.
 * - `disagrees`: rename edits other places than references lists.
 *
 * A program that prints the time is not counted: programs run twice, at least
 * RERUN_GAP_MS apart, before any rename, and one that seems to break is run
 * again unedited.
 *
 * Usage: bun tools/lsp-audit/rename-run-sweep.ts [--root dir] [--server server.mjs]
 *          [--jobs N] [--write-known file.json]
 */

import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { flag, openSession, type AuditSession, type Location, type Position, type Range } from "./audit-session";
import { writeKnownFailures, type Failures } from "./known-failures";
import { initParser, parse } from "../../server/src/parser";
import { buildSymbolTable } from "../../server/src/features/symbolTable";

/** A name no corpus file uses. */
const NEW_NAME = "zqRenamed";
/** More than the second a clock is usually printed to. */
const RERUN_GAP_MS = 1_100;
const PROGRAM_TIMEOUT_MS = 10_000;
const JOBS_MAX = 8;

interface TextEdit { range: Range; newText: string }
interface Outcome { status: number | null; output: string; error: string }

export interface RenamedDeclaration {
  /** `file:line:name`, with the 1-based line. */
  key: string;
  name: string;
  edits: ReadonlyMap<string, TextEdit[]>;
  refusal: string | null;
  disagreement: string | null;
}

export interface RenameSweep {
  programs: number;
  /** Programs whose output differs from run to run. */
  unstable: string[];
  renames: number;
  exercised: number;
  pikeRuns: number;
  failures: Record<"broken" | "refused" | "disagrees", Failures>;
}

const place = ({ line, character }: Position): string => `${line + 1}:${character + 1}`;

/** Every name a file declares, locals and parameters too. */
function declarationsOf(session: AuditSession, file: string): Array<{ name: string; at: Position }> {
  const text = session.texts.get(file) ?? "";
  const lines = text.split("\n");
  const uri = session.uriOf(file);
  const table = buildSymbolTable(parse(text, uri), uri, 1, undefined, text);
  const found = new Map<string, { name: string; at: Position }>();
  for (const decl of table.declarations) {
    const isPath = decl.kind === "inherit" || decl.kind === "import" || decl.kind === "include";
    const range = isPath ? decl.aliasRange : decl.nameRange;
    const name = isPath ? decl.alias : decl.name;
    if (!range || !name || !/^\w+$/.test(name)) continue;
    const at = range.start;
    if (lines[at.line]?.startsWith(name, at.character)) found.set(place(at), { name, at });
  }
  return [...found.values()].sort((a, b) => a.at.line - b.at.line || a.at.character - b.at.character);
}

async function askForRename(
  session: AuditSession, file: string, name: string, at: Position,
): Promise<RenamedDeclaration> {
  const edits = new Map<string, TextEdit[]>();
  let refusal: string | null = null;
  try {
    const result = await session.request("textDocument/rename", file, { position: at, newName: NEW_NAME }) as
      { changes?: Record<string, TextEdit[]> } | null;
    for (const [uri, list] of Object.entries(result?.changes ?? {})) edits.set(session.fileOf(uri) ?? uri, list);
    if (edits.size === 0) refusal = "no edits";
  } catch (error) {
    refusal = error instanceof Error ? error.message : String(error);
  }
  const references = await session.request("textDocument/references", file, {
    position: at, context: { includeDeclaration: true },
  }) as Location[] | null;
  const listed = new Set((references ?? []).map(({ uri, range }) => `${session.fileOf(uri) ?? uri}:${place(range.start)}`));
  const edited = new Set([...edits].flatMap(([path, list]) => list.map(edit => `${path}:${place(edit.range.start)}`)));
  const onlyListed = [...listed].filter(key => !edited.has(key));
  const onlyEdited = [...edited].filter(key => !listed.has(key));
  const isSame = onlyListed.length === 0 && onlyEdited.length === 0;
  return {
    key: `${file}:${at.line + 1}:${name}`, name, edits, refusal,
    disagreement: refusal !== null || isSame ? null
      : `only in references: ${onlyListed.join(" ") || "-"}; only in rename: ${onlyEdited.join(" ") || "-"}`,
  };
}

/** Ask the server to rename every declaration. */
export async function askForRenames(session: AuditSession): Promise<RenamedDeclaration[]> {
  const renames: RenamedDeclaration[] = [];
  for (const file of session.texts.keys()) {
    for (const { name, at } of declarationsOf(session, file)) renames.push(await askForRename(session, file, name, at));
  }
  return renames;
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

function runProgram(directory: string, file: string): Promise<Outcome> {
  return new Promise((done, fail) => {
    const pike = spawn(process.env.PIKE_BINARY ?? "pike", [`-M${directory}`, join(directory, file)], {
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
async function inCopies<T>(
  root: string, jobs: number, items: readonly T[], task: (directory: string, item: T) => Promise<void>,
): Promise<void> {
  const scratch = mkdtempSync(join(tmpdir(), "pike-rename-run-"));
  const queue = [...items];
  try {
    await Promise.all(Array.from({ length: jobs }, async (_, worker) => {
      const directory = join(scratch, `${worker}`);
      cpSync(root, directory, { recursive: true });
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await task(directory, item);
    }));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const isSameRun = (a: Outcome, b: Outcome): boolean => a.status === b.status && a.output === b.output;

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
function complaint(before: Outcome, after: Outcome, directory: string): string {
  const known = new Set(before.error.split("\n"));
  const lines = after.error.replaceAll(`${directory}/`, "").split("\n");
  const line = lines.find(text => text.trim() !== "" && !known.has(text) && !text.includes("Warning:"));
  return `exit ${after.status}: ${line?.trim() ?? "other output"}`;
}

/** What a judged rename did: the programs it could reach, and what one of them said. */
interface Verdict { runs: number; why: string | null; unstable?: string }

interface Bench {
  texts: ReadonlyMap<string, string>;
  /** What each stable program did before any rename. */
  stable: ReadonlyMap<string, Outcome>;
  builtFrom: ReadonlyMap<string, ReadonlySet<string>>;
}

/** Apply a rename in `directory` and run each program built from an edited file. */
async function judge(bench: Bench, directory: string, { edits, name }: RenamedDeclaration): Promise<Verdict> {
  const restore = (): void => {
    for (const file of edits.keys()) writeFileSync(join(directory, file), bench.texts.get(file) ?? "");
  };
  const edited = new Map<string, string>();
  for (const [file, list] of edits) {
    const text = bench.texts.get(file);
    if (text === undefined) return { runs: 0, why: `edits ${file}, which is not in the workspace` };
    const result = applyEdits(text, list, name);
    if ("problem" in result) return { runs: 0, why: `${file}: ${result.problem}` };
    edited.set(file, result.text);
  }
  for (const [file, text] of edited) writeFileSync(join(directory, file), text);
  let runs = 0;
  try {
    for (const [program, before] of bench.stable) {
      if (![...edits.keys()].some(file => bench.builtFrom.get(program)?.has(file))) continue;
      runs++;
      const after = await runProgram(directory, program);
      if (isSameRun(before, { ...after, output: after.output.replaceAll(NEW_NAME, name) })) continue;
      restore();
      // Unedited, it may print something else by now too.
      if (!isSameRun(before, await runProgram(directory, program))) return { runs, why: null, unstable: program };
      return { runs, why: `${program}: ${complaint(before, after, directory)}` };
    }
    return { runs, why: null };
  } finally {
    restore();
  }
}

export async function runRenameSweep(
  root: string, renames: RenamedDeclaration[], texts: ReadonlyMap<string, string>,
  jobs = Math.min(JOBS_MAX, availableParallelism()),
): Promise<RenameSweep> {
  const { stable, unstable } = await runUnedited(root, jobs, [...texts.keys()].filter(file => file.endsWith(".pike")));
  const bench: Bench = { texts, stable, builtFrom: programFiles(texts) };
  const sweep: RenameSweep = {
    programs: stable.size, unstable, renames: renames.length, exercised: 0, pikeRuns: 0,
    failures: { broken: {}, refused: {}, disagrees: {} },
  };
  await inCopies(root, jobs, renames, async (directory, rename) => {
    if (rename.disagreement !== null) sweep.failures.disagrees[rename.key] = rename.disagreement;
    if (rename.refusal !== null) { sweep.failures.refused[rename.key] = rename.refusal; return; }
    const verdict = await judge(bench, directory, rename);
    sweep.pikeRuns += verdict.runs;
    if (verdict.runs > 0) sweep.exercised++;
    if (verdict.unstable) unstable.push(verdict.unstable);
    if (verdict.why !== null) sweep.failures.broken[rename.key] = verdict.why;
  });
  return sweep;
}

async function main(): Promise<void> {
  const root = resolve(flag("root") ?? join(import.meta.dir, "../../corpus/files"));
  await initParser();
  const start = performance.now();
  const session = await openSession(root, flag("server"));
  const renames = await askForRenames(session).finally(() => session.close());
  const asked = performance.now();
  const { failures, ...counts } = await runRenameSweep(root, renames, session.texts, Number(flag("jobs") ?? 0) || undefined);
  const lengths = Object.entries(failures).map(([list, entries]) => [list, Object.keys(entries).length]);
  console.log(JSON.stringify({
    failures, ...counts, ...Object.fromEntries(lengths),
    askMs: Math.round(asked - start), runMs: Math.round(performance.now() - asked),
  }, null, 1));
  const known = flag("write-known");
  if (known) writeKnownFailures(known, failures);
}

if (import.meta.main) {
  await main();
  process.exit(0);
}

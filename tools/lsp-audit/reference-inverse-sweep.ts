#!/usr/bin/env bun
/**
 * Every use that Go to Definition takes to a declaration must be in that
 * declaration's Find References.
 *
 * Needs neither Pike nor snapshots: the server is checked against itself. It
 * asks for the definition of every identifier, groups the uses by the
 * declaration they lead to, and asks each declaration for its references.
 *
 * On a declaration's own name definition answers a list, the uses. That list
 * and the references must be the same.
 *
 * Asked in each server state (`audit-session.ts`); `--state` picks one.
 *
 * Left out, because no reference list can answer for them, and counted apart:
 * targets outside the workspace, whole files, and targets with another name
 * than the use (`this`, a getter, what add_constant() registers under a name
 * of its own).
 *
 * Usage: bun tools/lsp-audit/reference-inverse-sweep.ts [--root dir | --fixtures dir] [--server server.mjs]
 *          [--state open|first|later] [--sample N] [--uses file.json] [--out sweeps.json] [--write-known file.json]
 *
 * `--sample N` checks N declarations: every k-th of those with a use, in the
 * order of the first use, so the same tree gives the same sample. `--uses`
 * keeps what definition answered: written when missing, else read, to compare
 * two builds on the same uses.
 */

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  flag, inParallel, readWorkspace, SERVER_STATES, sessionsIn, useOwnCache, type AuditSession, type Location, type ServerState, type Workspace,
} from "./audit-session";
import { writeKnownFailures, type Failures } from "./known-failures";
import { namesIn, placeKey } from "./rename-answers";
import { initParser } from "../../server/src/parser";

/** A declaration, as `file:line:column` with 1-based numbers, and its uses. */
export type UsesByDeclaration = Record<string, string[]>;

export interface Definitions {
  uses: UsesByDeclaration;
  /** What definition lists on a declaration's own name. */
  lists: UsesByDeclaration;
  /** Uses whose target has another name, by what the target is. */
  otherNames: Record<string, number>;
}

export interface SweepOptions { serverPath?: string; isFreshPerName: boolean }

export interface InverseSweep {
  declarations: number;
  uses: number;
  /** Declarations whose list of uses definition gave too. */
  lists: number;
  declarationsAffected: number;
  /** Missing uses by the text around them. */
  shapes: Record<string, number>;
  /** `use -> declaration` to the line the use is on. */
  missing: Failures;
  /** Declarations for which definition lists other places than references. */
  listsDiffer: Failures;
}

interface Place { file: string; line: number; character: number }

function placeOf(key: string): Place {
  const [, file, line, column] = /^(.*):(\d+):(\d+)$/.exec(key) ?? [];
  if (!file) throw new Error(`not a place: ${key}`);
  return { file, line: Number(line) - 1, character: Number(column) - 1 };
}

function keyOf(session: Workspace, { uri, range: { start } }: Location): string | null {
  const file = session.fileOf(uri);
  return file === null ? null : placeKey(file, start);
}

/** What a target that is not spelled like its use is. */
function kindOfTarget(symbol: string, target: Location, line: string): string {
  if (/^(?:this|this_object|this_program)$/.test(symbol)) return "this";
  const written = line.slice(target.range.start.character);
  if (written.startsWith("`")) return "a getter or setter";
  if (/\.(?:pike|pmod|h)$/.test(target.uri) && target.range.start.line === 0 && target.range.start.character === 0) return "a file";
  return "another name";
}

async function collectFrom(session: AuditSession, file: string, found: Definitions): Promise<void> {
  for (const { name, at } of namesIn(session, file)) {
    const target = await session.request("textDocument/definition", file, { position: at }) as Location | Location[] | null;
    if (target === null) continue;
    const use = placeKey(file, at);
    if (Array.isArray(target)) {
      found.lists[use] = target.flatMap(each => keyOf(session, each) ?? []);
      continue;
    }
    const key = keyOf(session, target);
    if (key === null || key === use) continue;
    const { start } = target.range;
    const line = session.texts.get(placeOf(key).file)?.split("\n")[start.line] ?? "";
    if (line.startsWith(name, start.character)) (found.uses[key] ??= []).push(use);
    else {
      const kind = kindOfTarget(name, target, line);
      found.otherNames[kind] = (found.otherNames[kind] ?? 0) + 1;
    }
  }
}

/** Ask for the definition of every identifier outside comments and strings. */
export async function collectUses(workspace: Workspace, state: ServerState, options: SweepOptions): Promise<Definitions> {
  const found: Definitions = { uses: {}, lists: {}, otherNames: {} };
  const sessions = await sessionsIn(state, workspace, options.serverPath);
  try {
    for (const file of workspace.texts.keys()) {
      const session = await sessions.open(file);
      await collectFrom(session, file, found);
      await session.close();
    }
  } finally {
    await sessions.dispose();
  }
  return found;
}

export function sampleOf(uses: UsesByDeclaration, count: number): UsesByDeclaration {
  const all = Object.entries(uses);
  const step = Math.max(1, Math.floor(all.length / count));
  return Object.fromEntries(all.filter((_, index) => index % step === 0).slice(0, count));
}

/** How a use is written, from the text before and after it. */
function shapeOf(line: string, character: number): string {
  const before = line.slice(0, character);
  if (/->\??\s*$/.test(before)) return "x->member";
  if (/::\s*$/.test(before)) return "A::member";
  if (/^\w+\s*::/.test(line.slice(character))) return "A:: qualifier";
  if (/[\w)]\s*\.\s*$/.test(before)) return "Module.member";
  if (/(^|[^\w.])\.\s*$/.test(before)) return ".Module";
  return /\binherit\b[^;]*$/.test(before) ? "inherit clause" : "bare name";
}

async function referencesAt(session: AuditSession, declaration: string): Promise<Set<string>> {
  const { file, line, character } = placeOf(declaration);
  const answer = await session.request("textDocument/references", file, {
    position: { line, character }, context: { includeDeclaration: true },
  }) as Location[] | null;
  return new Set((answer ?? []).flatMap(location => keyOf(session, location) ?? []));
}

function compare(sweep: InverseSweep, workspace: Workspace, declaration: string, listed: ReadonlySet<string>, { uses, lists }: Definitions): void {
  const places = uses[declaration] ?? [];
  const missing = places.filter(each => !listed.has(each));
  if (places.length > 0) sweep.declarations++;
  sweep.uses += places.length;
  if (missing.length > 0) sweep.declarationsAffected++;
  for (const each of missing) {
    const use = placeOf(each);
    const text = workspace.texts.get(use.file)?.split("\n")[use.line] ?? "";
    const shape = `${use.file === placeOf(declaration).file ? "same-file" : "cross-file"} ${shapeOf(text, use.character)}`;
    sweep.shapes[shape] = (sweep.shapes[shape] ?? 0) + 1;
    sweep.missing[`${each} -> ${declaration}`] = text.trim();
  }
  const list = lists[declaration];
  if (!list) return;
  sweep.lists++;
  const onlyDefinition = list.filter(each => !listed.has(each));
  const onlyReferences = [...listed].filter(each => each !== declaration && !list.includes(each));
  if (onlyDefinition.length + onlyReferences.length === 0) return;
  // The order is the one files were indexed in, which changes from run to run.
  const text = (places: string[]): string => places.sort().join(" ") || "-";
  sweep.listsDiffer[declaration] = `only in definition: ${text(onlyDefinition)}; only in references: ${text(onlyReferences)}`;
}

const emptySweep = (): InverseSweep =>
  ({ declarations: 0, uses: 0, lists: 0, declarationsAffected: 0, shapes: {}, missing: {}, listsDiffer: {} });

/** Ask every declaration for its references, and compare them with what definition answered in the same state. */
export async function runInverseSweep(
  workspace: Workspace, state: ServerState, found: Definitions, options: SweepOptions,
): Promise<InverseSweep> {
  const sweep = emptySweep();
  const byFile = new Map<string, string[]>();
  for (const key of new Set([...Object.keys(found.uses), ...Object.keys(found.lists)])) {
    const { file } = placeOf(key);
    byFile.set(file, [...byFile.get(file) ?? [], key]);
  }
  const sessions = await sessionsIn(state, workspace, options.serverPath);
  try {
    for (const [file, declarations] of byFile) {
      let session = await sessions.open(file);
      for (const [index, declaration] of declarations.entries()) {
        if (index > 0 && options.isFreshPerName && state !== "open") {
          await session.close();
          session = await sessions.open(file);
        }
        compare(sweep, workspace, declaration, await referencesAt(session, declaration), found);
      }
      await session.close();
    }
  } finally {
    await sessions.dispose();
  }
  return sweep;
}

/** Both halves, in each state asked for. */
export async function sweepStates(
  workspace: Workspace, states: readonly ServerState[], options: SweepOptions,
): Promise<Record<string, InverseSweep & { otherNames: Definitions["otherNames"] }>> {
  const sweeps: Record<string, InverseSweep & { otherNames: Definitions["otherNames"] }> = {};
  for (const state of states) {
    const found = await collectUses(workspace, state, options);
    sweeps[state] = { ...await runInverseSweep(workspace, state, found, options), otherNames: found.otherNames };
  }
  return sweeps;
}

type StateSweeps = Awaited<ReturnType<typeof sweepStates>>;

/** Fixture workspaces swept at the same time. */
const FIXTURES_MAX = 8;

/** The sweeps of each workspace in a directory, added up by state. */
export async function sweepFixtureStates(directory: string, serverPath?: string): Promise<StateSweeps> {
  const total: StateSweeps = {};
  for (const state of SERVER_STATES) total[state] = { ...emptySweep(), otherNames: {} };
  await inParallel(readdirSync(directory).sort(), FIXTURES_MAX, async (name) => {
    const sweeps = await sweepStates(readWorkspace(join(directory, name)), SERVER_STATES, { serverPath, isFreshPerName: true });
    for (const [state, sweep] of Object.entries(sweeps)) {
      const sum = total[state];
      for (const count of ["declarations", "uses", "lists", "declarationsAffected"] as const) sum[count] += sweep[count];
      for (const counts of ["shapes", "otherNames"] as const) {
        for (const [kind, count] of Object.entries(sweep[counts])) sum[counts][kind] = (sum[counts][kind] ?? 0) + count;
      }
      for (const list of ["missing", "listsDiffer"] as const) {
        for (const [key, why] of Object.entries(sweep[list])) sum[list][`${name}/${key}`] = why;
      }
    }
  });
  return total;
}

/** The two failure lists over all states; a failure outside `open` names its state. */
export function failuresOf(sweeps: StateSweeps): Record<"missing" | "listsDiffer", Failures> {
  const failures = { missing: {} as Failures, listsDiffer: {} as Failures };
  for (const [state, sweep] of Object.entries(sweeps)) {
    for (const list of ["missing", "listsDiffer"] as const) {
      for (const [key, why] of Object.entries(sweep[list])) failures[list][state === "open" ? key : `${key} ${state}`] = why;
    }
  }
  return failures;
}

/** The uses to check: kept in a file to compare two builds, or a sample of them. */
async function usesToCheck(workspace: Workspace, state: ServerState, options: SweepOptions): Promise<Definitions> {
  const kept = flag("uses");
  const sample = Number(flag("sample") ?? Number.MAX_SAFE_INTEGER);
  const found = kept && existsSync(kept)
    ? JSON.parse(readFileSync(kept, "utf8")) as Definitions : await collectUses(workspace, state, options);
  if (kept && !existsSync(kept)) writeFileSync(kept, JSON.stringify(found));
  return Number.isFinite(sample) && flag("sample") ? { ...found, uses: sampleOf(found.uses, sample), lists: {} } : found;
}

async function main(): Promise<void> {
  useOwnCache();
  await initParser();
  const fixtures = flag("fixtures");
  const options: SweepOptions = { serverPath: flag("server"), isFreshPerName: false };
  let sweeps: StateSweeps = {};
  const start = performance.now();
  if (fixtures) sweeps = await sweepFixtureStates(resolve(fixtures), options.serverPath);
  else {
    const workspace = readWorkspace(resolve(flag("root") ?? join(import.meta.dir, "../../corpus/files")));
    for (const state of SERVER_STATES.filter(each => each === (flag("state") ?? each))) {
      const found = await usesToCheck(workspace, state, options);
      sweeps[state] = { ...await runInverseSweep(workspace, state, found, options), otherNames: found.otherNames };
    }
  }
  const failures = failuresOf(sweeps);
  for (const [state, { missing, listsDiffer, ...counts }] of Object.entries(sweeps)) {
    console.log(state, JSON.stringify({ ...counts, missing: Object.keys(missing).length, listsDiffer: Object.keys(listsDiffer).length }));
  }
  console.log(`${Math.round(performance.now() - start)} ms`);
  const out = flag("out");
  if (out) writeFileSync(out, JSON.stringify({ sweeps, failures }));
  const known = flag("write-known");
  if (known) writeKnownFailures(known, failures);
}

if (import.meta.main) {
  await main();
  process.exit(0);
}

#!/usr/bin/env bun
/**
 * Rename things to names that are already in use, and let Pike judge (#301).
 *
 * `rename-run-sweep.ts` renames to a name nothing uses. Here each rename it
 * finds is asked again with the other names of the workspace, and there are two
 * ways to be wrong:
 * - `broken`: the server gave the edits, and a program then does something else;
 * - `needless`: it refused, and the same edits change no program. The refusal
 *   can still be right, where no program runs the place.
 *
 * Usage: bun tools/lsp-audit/rename-used-names.ts [--root dir | --fixtures dir]
 *          [--state open|first|later] [--server server.mjs] [--sample N] [--out sweep.json]
 */

import { readdirSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, resolve } from "node:path";
import { flag, inParallel, readWorkspace, sessionsIn, SERVER_STATES, useOwnCache,
  type ServerState, type StateSessions, type Workspace } from "./audit-session";
import type { Failures } from "./known-failures";
import { askForRename, askForRenames, namesIn, type RenameAnswer } from "./rename-answers";
import { distinctRenames, judgeRenames, programFiles, renamedTo, type Rename } from "./rename-run-sweep";
import { initParser } from "../../server/src/parser";

/** Of all pairs of a rename and a name, spread evenly. */
const SAMPLE_DEFAULT = 1_000;
const JOBS_MAX = 8;

export interface UsedNamesSweep {
  /** Renames times names, before the sample. */
  pairs: number;
  asked: number;
  refused: number;
  /** Edits that no program runs or compiles. */
  unjudged: number;
  failures: Record<"broken" | "needless", Failures>;
}

interface Pair { rename: Rename; newName: string }

/** Every rename of a workspace, with every name of the programs built from a file it edits. */
async function pairsIn(workspace: Workspace, serverPath?: string): Promise<Pair[]> {
  const open = await askForRenames(workspace, "open", { serverPath, isFreshPerName: false });
  const names = new Map([...workspace.texts.keys()].map(file => [file, new Set(namesIn(workspace, file).map(({ name }) => name))]));
  const builtFrom = programFiles(workspace.texts);
  return distinctRenames({ open, first: new Map(), later: new Map() }).flatMap(rename => {
    const near = new Set<string>();
    for (const [file, parts] of builtFrom) {
      if (![...rename.edits.keys()].some(edited => parts.has(edited))) continue;
      for (const part of parts) for (const name of names.get(part) ?? []) near.add(name);
    }
    near.delete(rename.name);
    return [...near].map(newName => ({ rename, newName }));
  });
}

async function ask(sessions: StateSessions, { rename, newName }: Pair): Promise<RenameAnswer> {
  const [, file, line, character] = /^(.*):(\d+):(\d+):/.exec(rename.key) ?? [];
  const at = { line: Number(line) - 1, character: Number(character) - 1 };
  const session = await sessions.open(file);
  const answer = await askForRename(session, file, rename.name, at, newName);
  await session.close();
  return answer;
}

export interface UsedNamesOptions { state: ServerState; sample: number; serverPath?: string }

export async function sweepUsedNames(workspace: Workspace, options: UsedNamesOptions, jobs: number): Promise<UsedNamesSweep> {
  const { state, sample, serverPath } = options;
  const pairs = await pairsIn(workspace, serverPath);
  const step = Math.max(1, pairs.length / sample);
  const asked = Array.from({ length: Math.min(sample, pairs.length) }, (_, index) => pairs[Math.floor(index * step)]);
  const refusals = new Map<string, string>();
  // With one file open, what an earlier question indexed would help the next: a server for each.
  const sessions = await sessionsIn(state, workspace, serverPath);
  const renames: Rename[] = [];
  try {
    for (const pair of asked) {
      const { edits, refusal } = await ask(sessions, pair);
      const key = `${pair.rename.key} to ${pair.newName}`;
      if (refusal === null) renames.push({ ...pair.rename, key, edits, newName: pair.newName });
      else {
        // What it would have done: the edits of the rename to an unused name.
        renames.push({ ...renamedTo(pair.rename, pair.newName), key });
        refusals.set(key, refusal);
      }
    }
  } finally {
    await sessions.dispose();
  }
  const { unjudged, failures: { broken } } = await judgeRenames(workspace, renames, jobs);
  return {
    pairs: pairs.length, asked: asked.length, refused: refusals.size, unjudged: unjudged.length,
    failures: {
      broken: Object.fromEntries(Object.entries(broken).filter(([key]) => !refusals.has(key))),
      needless: Object.fromEntries([...refusals].filter(([key]) => !unjudged.includes(key) && !(key in broken))),
    },
  };
}

/** The sweep of each workspace in a directory, as one; the sample is of each. */
export async function sweepUsedNamesOfFixtures(directory: string, options: UsedNamesOptions): Promise<UsedNamesSweep> {
  const total: UsedNamesSweep = { pairs: 0, asked: 0, refused: 0, unjudged: 0, failures: { broken: {}, needless: {} } };
  await inParallel(readdirSync(directory).sort(), JOBS_MAX, async (name) => {
    const sweep = await sweepUsedNames(readWorkspace(join(directory, name)), options, 1);
    for (const count of ["pairs", "asked", "refused", "unjudged"] as const) total[count] += sweep[count];
    for (const list of ["broken", "needless"] as const) {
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
  const options = {
    state: SERVER_STATES.find(each => each === flag("state")) ?? "open",
    sample: Number(flag("sample") ?? SAMPLE_DEFAULT), serverPath: flag("server"),
  };
  const jobs = Math.min(JOBS_MAX, availableParallelism());
  const sweep = fixtures ? await sweepUsedNamesOfFixtures(resolve(fixtures), options)
    : await sweepUsedNames(readWorkspace(resolve(flag("root") ?? join(import.meta.dir, "../../corpus/files"))), options, jobs);
  const { failures: { broken, needless }, ...counts } = sweep;
  console.log(JSON.stringify({
    ...counts, broken: Object.keys(broken).length, needless: Object.keys(needless).length, ms: Math.round(performance.now() - start),
  }));
  const out = flag("out");
  if (out) writeFileSync(out, JSON.stringify(sweep));
}

if (import.meta.main) {
  await main();
  process.exit(0);
}

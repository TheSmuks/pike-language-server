#!/usr/bin/env bun
/**
 * Rename a file in each program of tests/fixtures/file-rename-programs, and let
 * Pike judge the result, as `file-rename-sweep.ts` does for a workspace. There
 * every file gets one new name. Here each program is one way to name a file or
 * one new name that is in use, with what the server has to make of it.
 *
 * Usage: bun tools/lsp-audit/file-rename-programs.ts [filter] [--server server.mjs] [--no-edits]
 */

import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { flag, inParallel, readWorkspace, useOwnCache } from "./audit-session";
import { askForFileRenames, emptySweep, judge, outcomeOf } from "./file-rename-sweep";
import { benchOf, inCopies } from "./rename-run-sweep";
import { RENAME_PROGRAMS, type RenameProgram } from "../../tests/fixtures/file-rename-programs/shapes";
import { initParser } from "../../server/src/parser";

const PROGRAMS_AT_ONCE = 8;

export interface ProgramsSweep {
  programs: number;
  pikeRuns: number;
  /** Each count with the programs in it. */
  outcomes: Record<string, number>;
  /** Pike did not run the program before the rename, so it proves nothing. */
  unjudged: string[];
  /** What a rename broke without a word. */
  broken: Record<string, string>;
  /** Another outcome than the program has to have, or another answer in another state of the server. */
  unexpected: Record<string, string>;
}

function write(root: string, { files, links = {} }: RenameProgram): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  for (const [link, target] of Object.entries(links)) symlinkSync(relative(dirname(link), target), join(root, link));
}

export async function sweepRenamePrograms(programs: readonly RenameProgram[], options: { serverPath?: string; isAsked: boolean }): Promise<ProgramsSweep> {
  const sweep: ProgramsSweep = { programs: programs.length, pikeRuns: 0, outcomes: {}, unjudged: [], broken: {}, unexpected: {} };
  const scratch = mkdtempSync(join(tmpdir(), "file-rename-programs-"));
  try {
    await inParallel(programs.map((program, index) => ({ program, index })), PROGRAMS_AT_ONCE, async ({ program, index }) => {
      const root = join(scratch, `${index}`);
      write(root, program);
      const workspace = readWorkspace(root);
      const answers = await askForFileRenames(workspace, [program.renames], options, emptySweep().slowestMs);
      // What is found through a linked folder is the same file under a second name.
      const isLinked = (file: string): boolean => Object.keys(program.links ?? {}).some(link => file.startsWith(`${link}/`));
      const bench = await benchOf({ ...workspace, texts: new Map([...workspace.texts].filter(([file]) => !isLinked(file))) }, 1);
      const { name } = program;
      if (bench.stable.size + bench.compiles.size < Object.keys(program.files).filter(file => !file.endsWith(".h")).length) sweep.unjudged.push(name);
      const outcomes = [...new Set(answers.map(outcomeOf))].sort().join(" or ");
      sweep.outcomes[outcomes] = (sweep.outcomes[outcomes] ?? 0) + 1;
      if (options.isAsked && (outcomes !== program.outcome || answers.length > 1)) {
        sweep.unexpected[name] = `${outcomes}, not ${program.outcome}: ${answers.map(({ states, message, edits }) =>
          `${states.join("+")}: ${message ?? "nothing said"}, ${[...edits.values()].flat().length} edits`).join("; ")}`;
      }
      // In a copy: the judge puts back what it changed from the workspace itself.
      await inCopies(root, 1, answers, async (directory, answer) => {
        const { broken, runs } = await judge(bench, directory, answer, true);
        sweep.pikeRuns += runs;
        if (answer.message === null && broken.length > 0) sweep.broken[name] = broken.join("; ");
      });
    });
    return sweep;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  useOwnCache();
  await initParser();
  const filter = process.argv[2]?.startsWith("--") ? "" : process.argv[2] ?? "";
  const sweep = await sweepRenamePrograms(RENAME_PROGRAMS.filter(({ name }) => name.includes(filter)), { serverPath: flag("server"), isAsked: !process.argv.includes("--no-edits") });
  console.log(JSON.stringify(sweep, null, 1));
  process.exit(0);
}

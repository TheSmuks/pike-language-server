#!/usr/bin/env bun
/**
 * Edit Pike files at random and check that the server survives it.
 *
 * Each seed names a file, a sequence of edits and what is asked between them.
 * The server is a fresh process. It must stay alive, answer every request in
 * time and without an internal error, and log no error. When the text is the
 * original again, its answers must be those of a server that never saw an edit.
 *
 * Usage: bun tools/edit-fuzz/cli.ts [flags]
 *
 *   --seed N        first seed (default 1); a failure prints the seed to use here
 *   --runs N        how many seeds (default 50)
 *   --minutes N     keep going for this long instead
 *   --root dir      Pike files to edit (default corpus/files); nothing is written there
 *   --steps N       edits per run (default 25)
 *   --jobs N        servers at a time (default 4)
 *   --server file   a built server.mjs, run by node; the default is the source
 *   --scratch dir   for index caches (default out/edit-fuzz)
 *   --replay file   run one saved script: { "file": …, "script": … }
 *
 * tests/tooling/editFuzz.test.ts runs a fixed set of seeds in the test gate.
 * known-failures.json lists what is known to fail, each with its issue.
 */

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { flag } from "../lsp-audit/audit-session";
import { describeFinding, Fuzzer } from "./fuzzer";
import { FROM_SOURCE } from "./server";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");

function numberFlag(name: string, fallback: number): number {
  const value = Number(flag(name) ?? fallback);
  if (!(value > 0)) throw new Error(`--${name} needs a number above 0`);
  return value;
}

async function main(): Promise<void> {
  const root = resolve(flag("root") ?? join(REPO_ROOT, "corpus", "files"));
  const built = flag("server");
  if (built && !existsSync(built)) throw new Error(`no server at ${built}: run bun run build`);
  const fuzzer = new Fuzzer({
    server: {
      command: built ? ["node", resolve(built), "--stdio"] : FROM_SOURCE,
      root, scratch: resolve(flag("scratch") ?? join(REPO_ROOT, "out", "edit-fuzz")), answerMsMax: 10_000,
    },
    limits: { quietMs: 1500, staleMsMax: 8_000 },
    stepCount: numberFlag("steps", 25),
    minimiseRunsMax: 80,
    onFinding: finding => console.log(describeFinding(finding)),
  });
  const replay = flag("replay");
  if (replay) {
    const { file, script } = JSON.parse(readFileSync(replay, "utf8"));
    const failure = await fuzzer.play(file, script);
    console.log(failure ? `${failure.kind} in ${failure.where}\n${failure.detail}` : "passes");
    process.exit(failure ? 1 : 0);
  }
  const minutes = flag("minutes");
  const { runs, findings, slowest } = await fuzzer.run({
    firstSeed: numberFlag("seed", 1), jobs: numberFlag("jobs", 4),
    runsMax: minutes ? Number.MAX_SAFE_INTEGER : numberFlag("runs", 50),
    msMax: minutes ? numberFlag("minutes", 1) * 60_000 : Number.MAX_SAFE_INTEGER,
  });
  const unlisted = findings.filter(finding => !finding.known);
  console.log(`runs ${runs}, distinct failures ${findings.length}, not listed ${unlisted.length}`);
  for (const issue of fuzzer.passedOver) console.log(`KNOWN (${issue})  logged, and the run went on`);
  console.log(`slowest answers: ${slowest.slice(0, 5).map(([method, ms]) => `${method} ${Math.round(ms)} ms`).join(", ")}`);
  process.exit(unlisted.length > 0 ? 1 : 0);
}

await main();

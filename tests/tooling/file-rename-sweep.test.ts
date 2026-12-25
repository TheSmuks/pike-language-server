/**
 * Renaming a file breaks no program without a word, with Pike as the judge
 * (ADR 0066): every file of corpus/files and of the fixtures gets a new name in
 * its place, the edits of the answer are applied, and every program does what
 * it did before. Also with names that the workspace has already.
 *
 * The renames for which the server declines, and why, are listed in
 * tools/lsp-audit/known-failures/file-rename-*.json, with what breaks then.
 * After a change that is right: the sweep with `--write-known`.
 */

import { beforeAll, describe, expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { FileRenameSweep } from "../../tools/lsp-audit/file-rename-sweep";
import { compareFailures, readKnownFailures } from "../../tools/lsp-audit/known-failures";
import { pikeAvailable } from "../helpers/pikeAvailable";

const ROOT = join(import.meta.dir, "../..");
const TOOLS = join(ROOT, "tools/lsp-audit");
const SWEEP_TIMEOUT_MS = 480_000;

/** The least that each has to do: declining everything would break nothing too. */
const SWEEPS = {
  corpus: { args: [], edited: 11, untouched: 70, pikeRuns: 150 },
  "rename-fixtures": { args: ["--fixtures", join(ROOT, "tests/fixtures/rename")], edited: 55, untouched: 50, pikeRuns: 200 },
  fixtures: { args: ["--fixtures", join(ROOT, "tests/fixtures/file-rename")], edited: 15, untouched: 7, pikeRuns: 50 },
};
const USED = [["--sample", "60"], ["--fixtures", join(ROOT, "tests/fixtures/file-rename"), "--sample", "30"]];

async function sweep(args: string[]): Promise<FileRenameSweep> {
  const out = join(mkdtempSync(join(tmpdir(), "file-sweep-")), "out.json");
  await promisify(execFile)(process.execPath, [join(TOOLS, "file-rename-sweep.ts"), ...args, "--out", out], { env: process.env });
  return JSON.parse(readFileSync(out, "utf8")) as FileRenameSweep;
}

describe.skipIf(!pikeAvailable)("renaming a file", () => {
  let fresh: Map<string, FileRenameSweep>;
  let used: FileRenameSweep[];
  beforeAll(async () => {
    const [ofFresh, ofUsed] = await Promise.all([
      Promise.all(Object.entries(SWEEPS).map(async ([name, { args }]) => [name, await sweep(args)] as const)),
      Promise.all(USED.map(async args => await sweep(["--used", ...args]))),
    ]);
    fresh = new Map(ofFresh);
    used = ofUsed;
  }, SWEEP_TIMEOUT_MS);

  test.each(Object.entries(SWEEPS))("to a new name breaks nothing, and is declined for the known reasons (%s)", (name, least) => {
    const { failures, edited, untouched, pikeRuns } = fresh.get(name)!;
    expect(edited).toBeGreaterThanOrEqual(least.edited);
    expect(untouched).toBeGreaterThanOrEqual(least.untouched);
    expect(pikeRuns).toBeGreaterThan(least.pikeRuns);
    expect(failures.broken).toEqual({});
    expect(failures.disagrees).toEqual({});
    const known = readKnownFailures(join(TOOLS, "known-failures", `file-rename-${name}.json`));
    expect(compareFailures(failures.declined, known.declined)).toEqual({ unlisted: {}, passing: [] });
  });

  test("to a name in use breaks nothing either", () => {
    for (const { failures, edited, untouched, pikeRuns } of used) {
      expect(failures.broken).toEqual({});
      expect(failures.disagrees).toEqual({});
      expect(edited + untouched).toBeGreaterThan(40);
      expect(edited).toBeGreaterThan(3);
      expect(pikeRuns).toBeGreaterThan(200);
    }
  });
});

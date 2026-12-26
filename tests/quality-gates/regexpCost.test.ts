/**
 * scripts/check-regexp-cost.ts finds the slow patterns that got through.
 *
 * Goal: the check cannot pass because it looked at nothing. Method: the two
 * patterns that were found by hand, HIDDEN_JOINT (commit 11b0b4e) and OPEN_INDEX
 * (882847f), stand in the fixture as they were, the second put together from
 * parts in two files, and so does the loop over `child(index)` in completion.ts
 * (e95e981). CI runs the check on server/src itself.
 */

import { expect, test } from "bun:test";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");
const FIXTURES = "tests/quality-gates/fixtures/regexp-cost";

function check(folder: string): { status: number; output: string } {
  const { exitCode, stdout, stderr } = Bun.spawnSync(["bun", join(ROOT, "scripts/check-regexp-cost.ts"), folder], { cwd: ROOT, env: process.env });
  return { status: exitCode ?? -1, output: `${stdout}${stderr}` };
}

test("names each slow pattern, its file and the way out", () => {
  const { status, output } = check(`${FIXTURES}/canary`);
  expect(status).toBe(1);
  expect(output).toContain("[FAIL] regexp-cost: stringLiterals.ts\n");
  expect(output).toContain("[FAIL] regexp-cost: completion-keys.ts\n");
  expect(output).toContain("[FAIL] regexp-cost: completion.ts\n    const child = root.child(i);\n");
  expect(output).toContain("Each start of a match must be ruled out at once");
}, 60_000);

test("passes patterns that read a text once", () => {
  const { status, output } = check(`${FIXTURES}/clean`);
  expect(output).toContain("[PASS]");
  expect(status).toBe(0);
}, 60_000);

test("a folder without a pattern to judge is a failure", () => {
  const { status, output } = check("docs");
  expect(output).toContain("nothing was checked");
  expect(status).toBe(2);
}, 60_000);

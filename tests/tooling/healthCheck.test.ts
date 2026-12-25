/**
 * tests/health-check.ts ends by itself, with an exit code that states the
 * result, and leaves the working tree clean (#306).
 *
 * Method: run it as a developer would and read its exit code, its summary and
 * `git status`. A run that does not end is killed and fails the test.
 */

import { test, expect } from "bun:test";
import { join, resolve } from "node:path";
import { pikeAvailable } from "../helpers/pikeAvailable";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");
const RUN_MS_MAX = 60_000;

function untrackedReports(): string {
  return Bun.spawnSync({ cmd: ["git", "status", "--porcelain", "--", "tests/health-report.*"], cwd: REPO_ROOT }).stdout.toString();
}

test.skipIf(!pikeAvailable)("the health check passes, ends and leaves nothing behind", () => {
  const run = Bun.spawnSync({
    cmd: [process.execPath, "run", join("tests", "health-check.ts")],
    cwd: REPO_ROOT, env: process.env, stdout: "pipe", stderr: "pipe", timeout: RUN_MS_MAX,
  });
  const output = run.stdout.toString() + run.stderr.toString();
  expect(output).not.toContain("Unhandled method");
  expect(output).toMatch(/Health Check Complete: A \((\d+)\/\1 passed\)/);
  expect(run.exitCode).toBe(0);
  expect(untrackedReports()).toBe("");
}, RUN_MS_MAX + 10_000);

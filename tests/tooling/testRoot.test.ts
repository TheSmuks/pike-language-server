/**
 * `bun test` runs the tests in tests/ and nothing else.
 *
 * Without a test root it also ran every *.test.ts it found in git-ignored
 * folders such as out/: a scratch checkout there doubled the suite, and a
 * stale copy could fail it.
 *
 * Method: put a failing test in out/, then ask a child `bun test` for it by
 * name. It must find no file. The same child must find a file of tests/, so a
 * broken command cannot pass.
 */

import { test, expect } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");

function runTestsNamed(filter: string): { exitCode: number | null; output: string } {
  const child = Bun.spawnSync({
    cmd: [process.execPath, "test", filter], cwd: REPO_ROOT, env: process.env, stdout: "pipe", stderr: "pipe",
  });
  return { exitCode: child.exitCode, output: child.stdout.toString() + child.stderr.toString() };
}

test("a test file in an ignored folder is not run", () => {
  mkdirSync(join(REPO_ROOT, "out"), { recursive: true });
  const ignoredDir = mkdtempSync(join(REPO_ROOT, "out", "test-root-"));
  try {
    writeFileSync(join(ignoredDir, "stray.test.ts"),
      `import { test } from "bun:test"; test("stray", () => { throw new Error("STRAY TEST RAN"); });`);
    const stray = runTestsNamed(basename(ignoredDir));
    expect(stray.output).not.toContain("STRAY TEST RAN");
    expect(stray.output).toContain("did not match any test files");
  } finally {
    rmSync(ignoredDir, { recursive: true, force: true });
  }
  expect(runTestsNamed("lruCache").exitCode).toBe(0);
}, 60_000);

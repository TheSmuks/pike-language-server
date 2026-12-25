/**
 * Test runs keep their index caches out of the user's ~/.cache (#202), and
 * their temp workspaces out of /tmp (#210).
 *
 * Every server writes a cache dir per workspace path, and test workspaces are
 * fresh temp dirs, so each run used to add hundreds of dirs to
 * ~/.cache/pike-lsp (10,573 on the dev machine). The test preload
 * (tests/helpers/isolateTestDirs.ts) points XDG_CACHE_HOME and TMPDIR into a
 * per-run temp dir and removes it when the run ends.
 *
 * Method: check this process's environment, then run a fixture in a child
 * `bun test` that starts a real server and saves its cache. The child is
 * started without XDG_CACHE_HOME or TMPDIR, as a developer's shell would be,
 * and after it exits the cache and the workspace it reported must be gone, and
 * the cache must not have been in ~/.cache.
 *
 * The removal must not fail the run when it is slow. A second child runs with
 * a limit of 200 ms per test and a preload that makes the removal take 600 ms
 * longer (fixtures/slowRemoval.preload.ts): the run must pass and the
 * directory must be gone.
 */

import { test, expect } from "bun:test";
import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { getCachePath } from "../../server/src/features/cachePaths";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");

test("the preload points XDG_CACHE_HOME and TMPDIR into one per-run dir", () => {
  const cacheHome = process.env.XDG_CACHE_HOME ?? "";
  const runDir = dirname(cacheHome);
  expect(basename(runDir).startsWith("pike-lsp-test-run-")).toBe(true);
  expect(cacheHome).toBe(join(runDir, "cache"));
  expect(tmpdir()).toBe(join(runDir, "tmp"));
  expect(getCachePath("/some/workspace").startsWith(cacheHome)).toBe(true);
});

test("a test run removes the caches and temp workspaces its servers wrote", () => {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env.XDG_CACHE_HOME;
  delete env.TMPDIR;
  const child = Bun.spawnSync({
    cmd: [process.execPath, "test", "./tests/tooling/fixtures/cacheIsolation.fixture.ts"],
    cwd: REPO_ROOT,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const output = child.stdout.toString() + child.stderr.toString();
  expect(child.exitCode).toBe(0);

  const cacheHome = /CACHE_HOME=(.+)/.exec(output)?.[1];
  const cachePath = /CACHE_PATH=(.+)/.exec(output)?.[1];
  const workspace = /WORKSPACE=(.+)/.exec(output)?.[1];
  expect(cacheHome).toBeDefined();
  expect(cachePath).toBeDefined();
  expect(workspace).toBeDefined();
  expect(workspace!.startsWith(dirname(cacheHome!))).toBe(true);
  expect(existsSync(workspace!)).toBe(false);
  expect(cachePath!.startsWith(join(homedir(), ".cache"))).toBe(false);
  expect(existsSync(cachePath!)).toBe(false);
  expect(existsSync(cacheHome!)).toBe(false);
}, 60000);

test("a removal slower than the limit of a test does not fail the run", () => {
  const child = Bun.spawnSync({
    cmd: [
      process.execPath, "test", "--timeout", "200",
      "--preload", "./tests/tooling/fixtures/slowRemoval.preload.ts",
      "./tests/tooling/fixtures/removalTime.fixture.ts",
    ],
    cwd: REPO_ROOT,
    env: process.env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const output = child.stdout.toString() + child.stderr.toString();
  const runDir = /RUN_DIR=(.+)/.exec(output)?.[1];
  expect(runDir).toBeDefined();
  expect(output).not.toContain("hook timed out");
  expect(output).toContain(" 0 fail");
  expect(child.exitCode).toBe(0);
  expect(existsSync(runDir!)).toBe(false);
}, 60000);

/**
 * Test runs keep their index caches out of the user's ~/.cache (#202).
 *
 * Every server writes a cache dir per workspace path, and test workspaces are
 * fresh temp dirs, so each run used to add hundreds of dirs to
 * ~/.cache/pike-lsp (10,573 on the dev machine). The test preload
 * (tests/helpers/isolateCache.ts) points XDG_CACHE_HOME at a per-run temp dir
 * and removes it when the run ends.
 *
 * Method: check this process's environment, then run a fixture in a child
 * `bun test` that starts a real server and saves its cache. The child is
 * started without XDG_CACHE_HOME, as a developer's shell would be, and after
 * it exits the cache it reported must be gone and must not have been in
 * ~/.cache.
 */

import { test, expect } from "bun:test";
import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { getCachePath } from "../../server/src/features/cachePaths";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");

test("the preload points XDG_CACHE_HOME at a temp dir", () => {
  const cacheHome = process.env.XDG_CACHE_HOME ?? "";
  expect(cacheHome.startsWith(join(tmpdir(), "pike-lsp-test-cache-"))).toBe(true);
  expect(getCachePath("/some/workspace").startsWith(cacheHome)).toBe(true);
});

test("a test run removes the caches its servers wrote", () => {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env.XDG_CACHE_HOME;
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
  expect(cacheHome).toBeDefined();
  expect(cachePath).toBeDefined();
  expect(cachePath!.startsWith(join(homedir(), ".cache"))).toBe(false);
  expect(existsSync(cachePath!)).toBe(false);
  expect(existsSync(cacheHome!)).toBe(false);
}, 60000);

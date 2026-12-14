// Every server a test creates writes an index cache under
// $XDG_CACHE_HOME/pike-lsp/<workspace>-<hash>/ (cachePaths.ts), keyed by the
// workspace path. Test workspaces are fresh temp dirs, so against the real
// ~/.cache each one left a directory behind: 10,573 of them on the dev
// machine (#202). And a test that reuses a workspace path silently started
// from the previous run's cache.
//
// Point the cache at a temp dir per test process and remove it when the run
// ends. bun runs a preload's afterAll once after the last file, or once per
// worker under --parallel, where each worker gets its own dir. process 'exit'
// handlers do not fire under `bun test`, so they cannot do this. Tests that
// need their own cache state still set XDG_CACHE_HOME themselves and restore it.
//
// A child process does NOT see this: Bun starts children with the environment
// the runner was launched with, not process.env as changed here. A test that
// spawns a server (or a script that starts one) must pass `env: process.env`.
import { afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const cacheHome = mkdtempSync(join(tmpdir(), "pike-lsp-test-cache-"));
process.env.XDG_CACHE_HOME = cacheHome;

afterAll(() => {
  rmSync(cacheHome, { recursive: true, force: true });
});

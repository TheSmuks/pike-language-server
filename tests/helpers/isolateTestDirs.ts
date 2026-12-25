// Test runs leave nothing behind, in ~/.cache or in /tmp.
//
// Every server a test creates writes an index cache under
// $XDG_CACHE_HOME/pike-lsp/<workspace>-<hash>/ (cachePaths.ts), keyed by the
// workspace path. Test workspaces are fresh temp dirs, so against the real
// ~/.cache each one left a directory behind: 10,573 of them on the dev
// machine (#202). And a test that reuses a workspace path silently started
// from the previous run's cache.
//
// The temp workspaces themselves were litter too: about 20 `mkdtemp` dirs in
// /tmp per run, 416 after one day (#210), because many tests never remove
// theirs.
//
// So one dir per test process holds both: `cache/` is XDG_CACHE_HOME and
// `tmp/` is TMPDIR, which `os.tmpdir()` reads on every call. The whole dir is
// removed when the run ends. bun runs a preload's afterAll once after the last
// file, or once per worker under --parallel, where each worker gets its own
// dir. process 'exit' handlers do not fire under `bun test`, so they cannot do
// this. Tests that need their own cache state still set XDG_CACHE_HOME
// themselves and restore it.
//
// A child process does NOT see this: Bun starts children with the environment
// the runner was launched with, not process.env as changed here. A test that
// spawns a server (or a script that starts one) must pass `env: process.env`.
import { afterAll } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const runDir = mkdtempSync(join(tmpdir(), "pike-lsp-test-run-"));
const cacheHome = join(runDir, "cache");
const tempHome = join(runDir, "tmp");
mkdirSync(cacheHome);
mkdirSync(tempHome);
process.env.XDG_CACHE_HOME = cacheHome;
process.env.TMPDIR = tempHome;

// The removal has a limit of its own. Without one bun gives a hook the limit of
// a test (5 s), and the directory of a full run takes longer than that to
// remove on a loaded machine: the run then failed after its last test with
// "(unnamed) ... a beforeEach/afterEach hook timed out", on whichever pull
// request was unlucky (#402 at 5.8 s, #403 at 5.2 s).
const REMOVAL_TIMEOUT_MS = 120_000;

afterAll(() => {
  rmSync(runDir, { recursive: true, force: true });
}, { timeout: REMOVAL_TIMEOUT_MS });

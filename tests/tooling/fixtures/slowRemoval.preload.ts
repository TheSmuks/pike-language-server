// Makes every recursive removal take SLOW_REMOVAL_MS longer, as the removal of
// a full run's directory does on a loaded machine. Used by
// testCacheIsolation.test.ts only; see there.
import { mock } from "bun:test";
import * as fs from "node:fs";

const SLOW_REMOVAL_MS = 600;
const rmSyncReal = fs.rmSync;

mock.module("node:fs", () => ({
  ...fs,
  rmSync: (path: fs.PathLike, options?: fs.RmOptions) => {
    const end = Date.now() + SLOW_REMOVAL_MS;
    // Bounded: a busy wait of SLOW_REMOVAL_MS, because the hook is synchronous.
    while (Date.now() < end) { /* wait */ }
    rmSyncReal(path, options);
  },
}));

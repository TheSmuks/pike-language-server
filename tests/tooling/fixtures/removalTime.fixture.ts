// Run by testCacheIsolation.test.ts in a child `bun test`. Not a test file itself.
import { test, expect } from "bun:test";
import { dirname } from "node:path";

test("reports the directory of the run", () => {
  const runDir = dirname(process.env.XDG_CACHE_HOME ?? "");
  expect(runDir).not.toBe(".");
  console.log(`RUN_DIR=${runDir}`);
});

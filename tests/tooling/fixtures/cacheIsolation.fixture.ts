// Run by tests/tooling/testCacheIsolation.test.ts in a child `bun test`. Not a
// *.test.ts file, so the main run does not pick it up. Starts a real server on
// a temp workspace, waits until its index cache is on disk, and prints where
// the cache and the workspace went so the parent can check both are gone after
// the run. The workspace is deliberately not removed here: the run must do it.
import { test, expect } from "bun:test";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { createTestServer, waitForIndexed } from "../../lsp/helpers";
import { getCachePath } from "../../../server/src/features/cachePaths";

test("a server writes its cache under XDG_CACHE_HOME", async () => {
  const root = mkdtempSync(join(tmpdir(), "pike-cache-isolation-"));
  writeFileSync(join(root, "a.pike"), "int x;\n");
  const server = await createTestServer({ rootUri: pathToFileURL(root).href });
  const uri = pathToFileURL(join(root, "a.pike")).href;
  server.openDoc(uri, "int x;\n");
  await waitForIndexed(server, [uri]);
  await server.teardown();
  const cachePath = getCachePath(root);
  expect(existsSync(cachePath)).toBe(true);
  console.log(`CACHE_HOME=${process.env.XDG_CACHE_HOME}`);
  console.log(`CACHE_PATH=${cachePath}`);
  console.log(`WORKSPACE=${root}`);
});

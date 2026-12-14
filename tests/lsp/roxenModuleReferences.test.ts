/**
 * Find References on a base_server/module.pike function reaches the Roxen
 * modules that call it through `inherit "module";` (#201).
 *
 * 126 files under server/modules/ write `inherit "module";`, which Roxen
 * resolves through its program path to base_server/module.pike. Before #199
 * a references query on `report_error` there answered only module.pike's own
 * two uses (measured on Roxen 6.1 over stdio, nothing else open): the
 * inheriting modules were never indexed with their dependency edges.
 *
 * Method: only module.pike is open; filesystem.pike, which calls
 * `report_error` bare at line 336 after `inherit "module";`, must appear.
 * Its reference is real: module.pike declares a public
 * `void report_error(sprintf_format fmt, sprintf_args ... args)`, and a file
 * inherit exposes public members (Pike 8.0.1116: `inherit "mfile";` then a
 * bare use of its public `pub` prints "M.public").
 *
 * Needs a real Roxen tree (ROXEN_HOME); skipped otherwise, like the other
 * Roxen-tree suites. The tree is only read; the index cache goes to a private
 * XDG_CACHE_HOME.
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { createTestServer, waitForIndexed, type TestServer } from "./helpers";
import { roxenAvailable, roxenHome } from "../helpers/roxenAvailable";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";

describe.skipIf(!roxenAvailable)("references through Roxen's inherit \"module\"", () => {
  const cacheRoot = mkdtempSync(join(tmpdir(), "pike-roxen-module-refs-cache-"));
  const savedCacheHome = process.env.XDG_CACHE_HOME;
  let server: TestServer;
  let moduleUri: string;

  beforeAll(async () => {
    process.env.XDG_CACHE_HOME = cacheRoot;
    const serverDir = join(roxenHome!, "server");
    const modulePath = join(serverDir, "base_server", "module.pike");
    moduleUri = pathToFileURL(modulePath).href;
    server = await createTestServer({ rootUri: pathToFileURL(serverDir).href });
    server.openDoc(moduleUri, readFileSync(modulePath, "latin1"));
    await waitForIndexed(server, [moduleUri], 30000);
  }, 60000);

  afterAll(async () => {
    await server.teardown();
    if (savedCacheHome === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = savedCacheHome;
    rmSync(cacheRoot, { recursive: true, force: true });
  });

  test("report_error's callers in inheriting modules are found", async () => {
    const lines = readFileSync(join(roxenHome!, "server", "base_server", "module.pike"), "latin1").split("\n");
    const line = lines.findIndex(text => text.startsWith("void report_error(sprintf_format"));
    expect(line).toBeGreaterThanOrEqual(0);
    const result = await server.client.sendRequest("textDocument/references", {
      textDocument: { uri: moduleUri },
      position: { line, character: lines[line].indexOf("report_error") },
      context: { includeDeclaration: false },
    }) as { uri: string; range: { start: { line: number } } }[] | null;
    const filesystem = (result ?? [])
      .filter(location => location.uri.endsWith("/modules/filesystems/filesystem.pike"))
      .map(location => location.range.start.line + 1);
    expect(filesystem).toContain(336);
  }, 120000);
});

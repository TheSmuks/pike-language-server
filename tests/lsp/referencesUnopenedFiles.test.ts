/**
 * References and rename reach files the user has not opened, and only the
 * files that can hold a reference are indexed for them.
 *
 * Pike 8.0.1116 is the oracle for what counts as a reference: with
 * `base.pike` declaring `int target_fn()` and `user.pike` doing
 * `inherit "base"; ... target_fn()`, `pike user.pike` prints 1, and renaming
 * only the declaration makes it fail with
 *
 *     user.pike:2:Undefined identifier target_fn.
 *
 * so the call in user.pike is a reference, and a rename that skips it breaks
 * the program.
 *
 * Before this was fixed the workspace scan behind a references query indexed
 * user.pike but left its dependency edges unresolved, and cross-file references
 * travel only along those edges: the call was never found and a rename left it
 * dangling. The scan also built a symbol table for every workspace file —
 * ~10 s on Roxen's 448 files — though only files that spell the name can
 * reference it; `other.pike` here must stay out of the index.
 *
 * A second session restores the workspace from the persistent cache as stubs
 * (entries without symbol tables), which the scan skips because they have an
 * entry; those that spell the name must be hydrated, or a second session
 * finds nothing in unopened files again.
 *
 * Under memory pressure the governor demotes every file that is not open: its
 * symbol table is dropped and the entry kept. The scan skips those too, so a
 * query after a demotion answered with a shorter list and no error (#205), and
 * the governor's timer can demote again while a query is running.
 *
 * Method: a temp workspace with only base.pike open, and a private cache dir
 * (XDG_CACHE_HOME) so whether a cache exists is decided here, not by earlier
 * runs. Each session is a fresh server; the first one leaves a cache behind.
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { createTestServer, waitForIndexed, type TestServer } from "./helpers";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";

const BASE_SRC = "int target_fn() { return 1; }\n";
const USER_SRC = 'inherit "base";\nint use() { return target_fn(); }\n';
const OTHER_SRC = "int unrelated() { return 2; }\n";

const root = mkdtempSync(join(tmpdir(), "pike-refs-unopened-"));
writeFileSync(join(root, "base.pike"), BASE_SRC);
writeFileSync(join(root, "user.pike"), USER_SRC);
writeFileSync(join(root, "other.pike"), OTHER_SRC);
const baseUri = pathToFileURL(join(root, "base.pike")).href;
const userUri = pathToFileURL(join(root, "user.pike")).href;
const otherUri = pathToFileURL(join(root, "other.pike")).href;
/** `target_fn` in `int target_fn()`. */
const DECL = { line: 0, character: 5 };

const cacheRoot = mkdtempSync(join(tmpdir(), "pike-refs-unopened-cache-"));
const savedCacheHome = process.env.XDG_CACHE_HOME;

beforeAll(() => {
  process.env.XDG_CACHE_HOME = cacheRoot;
});

afterAll(() => {
  if (savedCacheHome === undefined) delete process.env.XDG_CACHE_HOME;
  else process.env.XDG_CACHE_HOME = savedCacheHome;
  rmSync(root, { recursive: true, force: true });
  rmSync(cacheRoot, { recursive: true, force: true });
});

async function referencesFromBase(server: TestServer): Promise<string[]> {
  const result = await server.client.sendRequest("textDocument/references", {
    textDocument: { uri: baseUri },
    position: DECL,
    context: { includeDeclaration: true },
  }) as Array<{ uri: string; range: { start: { line: number; character: number } } }>;
  return result.map((l) => `${l.uri.split("/").pop()}:${l.range.start.line}:${l.range.start.character}`).sort();
}

async function withBaseOpen(run: (server: TestServer) => Promise<void>): Promise<void> {
  const server = await createTestServer({ rootUri: pathToFileURL(root).href });
  try {
    server.openDoc(baseUri, BASE_SRC);
    await waitForIndexed(server, [baseUri]);
    await run(server);
  } finally {
    await server.teardown();
  }
}

describe("references reach unopened files", () => {
  test("the call in an unopened inheriting file is found", async () => {
    await withBaseOpen(async (server) => {
      expect(await referencesFromBase(server)).toEqual(["base.pike:0:4", "user.pike:1:19"]);
    });
  });

  test("a second session, restored from the cache, still finds it", async () => {
    await withBaseOpen(async (server) => {
      // The first test's session left a cache: user.pike comes back as a stub.
      expect(server.server.index.getFile(userUri)?.symbolTable ?? null).toBeNull();
      expect(await referencesFromBase(server)).toEqual(["base.pike:0:4", "user.pike:1:19"]);
    });
  });

  test("a file that never spells the name is not indexed", async () => {
    await withBaseOpen(async (server) => {
      await server.client.sendRequest("textDocument/references", {
        textDocument: { uri: baseUri },
        position: DECL,
        context: { includeDeclaration: true },
      });
      expect(server.server.index.getFile(userUri)).toBeDefined();
      expect(server.server.index.getFile(otherUri)).toBeUndefined();
    });
  });

  test("rename edits the unopened file too", async () => {
    await withBaseOpen(async (server) => {
      const edit = await server.client.sendRequest("textDocument/rename", {
        textDocument: { uri: baseUri },
        position: DECL,
        newName: "renamed_fn",
      }) as { changes?: Record<string, Array<{ range: { start: { line: number } } }>> };
      expect(Object.keys(edit.changes ?? {}).sort()).toEqual([baseUri, userUri].sort());
      expect(edit.changes![userUri].map((e) => e.range.start.line)).toEqual([1]);
    });
  });

  test("references after the memory governor demotes the unopened file", async () => {
    await withBaseOpen(async (server) => {
      const before = await referencesFromBase(server);
      expect(before).toEqual(["base.pike:0:4", "user.pike:1:19"]);
      demoteUnopened(server);
      expect(server.server.index.getEntryLifecycle(userUri)).toBe("demoted");
      expect(await referencesFromBase(server)).toEqual(before);
    });
  });

  test("rename after the memory governor demotes the unopened file", async () => {
    await withBaseOpen(async (server) => {
      await referencesFromBase(server);
      demoteUnopened(server);
      const edit = await server.client.sendRequest("textDocument/rename", {
        textDocument: { uri: baseUri },
        position: DECL,
        newName: "renamed_fn",
      }) as { changes?: Record<string, unknown[]> };
      expect(Object.keys(edit.changes ?? {}).sort()).toEqual([baseUri, userUri].sort());
    });
  });

  test("a demotion while the query runs does not drop results", async () => {
    await withBaseOpen(async (server) => {
      await referencesFromBase(server);
      demoteUnopened(server);
      // The governor runs on a timer and can fire at any await of a query.
      // Demote after every on-demand index, the latest point it could land.
      const index = server.server.index;
      const original = index.getOrIndexSymbolTable.bind(index);
      index.getOrIndexSymbolTable = async (uri: string) => {
        const table = await original(uri);
        demoteUnopened(server);
        return table;
      };
      try {
        expect(await referencesFromBase(server)).toEqual(["base.pike:0:4", "user.pike:1:19"]);
      } finally {
        index.getOrIndexSymbolTable = original;
      }
    });
  });
});

/** What the memory governor does under pressure: drop every non-open symbol table. */
function demoteUnopened(server: TestServer): void {
  const index = server.server.index;
  index.demoteNonEssentialEntries(new Set([baseUri]), new Set(), index.size);
}

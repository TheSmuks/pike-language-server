/**
 * How much indexing one editing session causes, and who waits for it.
 *
 * Goal: opening a file builds each dependency once, an edit inside a function
 * body rebuilds nothing else, and an outline request does not wait for the
 * symbol table. Method: an in-process server on a real directory, with the
 * index wrapped to record every write. The numbers are counts and orders of
 * events, so they do not depend on the machine.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { filesAppeared } from "../../server/src/serverFileWatchHandler";
import type { WorkspaceIndex } from "../../server/src/features/workspaceIndex";
import { treeBytes } from "../../server/src/parser";
import { createTestServer, waitForIndexed, type TestServer } from "../lsp/helpers";

const CHAIN_LENGTH = 5;

let server: TestServer | undefined;

afterEach(async () => {
  await server?.teardown();
  server = undefined;
});

async function openWorkspace(files: Record<string, string>): Promise<(name: string) => string> {
  const root = mkdtempSync(join(tmpdir(), "pike-session-"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text, "utf8");
  server = await createTestServer({ rootUri: pathToFileURL(root).href });
  return (name) => pathToFileURL(join(root, name)).href;
}

/** Every table the index stores from now on, by file name, in order. */
function recordWrites(index: WorkspaceIndex): string[] {
  const writes: string[] = [];
  const nameOf = (uri: string): string => uri.slice(uri.lastIndexOf("/") + 1);
  const upsertFile = index.upsertFile.bind(index);
  index.upsertFile = (uri, ...rest) => { writes.push(nameOf(uri)); return upsertFile(uri, ...rest); };
  const upsertBackgroundFile = index.upsertBackgroundFile.bind(index);
  index.upsertBackgroundFile = (uri, ...rest) => { writes.push(nameOf(uri)); return upsertBackgroundFile(uri, ...rest); };
  return writes;
}

/** Wait until the index has not changed for a while. Bounded by the test timeout. */
async function settle(index: WorkspaceIndex, writes: string[]): Promise<void> {
  let seen = -1;
  while (writes.length !== seen || writes.length === 0) {
    seen = writes.length;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

describe("opening a file", () => {
  test("builds every file of its dependency chain once and leaves it usable", async () => {
    const files: Record<string, string> = { "f0.pike": "int member0() { return 0; }\n" };
    for (let i = 1; i <= CHAIN_LENGTH; i++) {
      files[`f${i}.pike`] = `inherit "f${i - 1}.pike";\nint member${i}() { return ${i}; }\n`;
    }
    const uriOf = await openWorkspace(files);
    const index = server!.server.index;
    const writes = recordWrites(index);
    const opened = `f${CHAIN_LENGTH}.pike`;

    server!.openDoc(uriOf(opened), files[opened]!);
    await settle(index, writes);

    for (let i = 0; i < CHAIN_LENGTH; i++) {
      expect(writes.filter((name) => name === `f${i}.pike`)).toHaveLength(1);
      // Built after what it inherits, so nothing had to empty it again.
      expect(index.getSymbolTable(uriOf(`f${i}.pike`))).not.toBeNull();
    }
    // The opened file is built at once, and again when its chain is there.
    expect(writes.filter((name) => name === opened).length).toBeLessThanOrEqual(2);
    expect(index.isStale(uriOf(opened))).toBe(false);
  });

  test("holds only a bounded part of its dependencies' trees at once", async () => {
    // WASM memory never shrinks, so the highest total stays with the process.
    const names = ["a", "b", "c", "d", "e", "f"];
    const functions = Array.from({ length: 500 }, (_, i) =>
      `int f${i}(int a, string b) {\n  int local = a + ${i};\n  if (a > ${i}) write("%s %d\\n", b, local * 2 + (a - 1));\n  return sizeof(b) + local;\n}\n`,
    ).join("");
    const files: Record<string, string> = { "main.pike": names.map((name) => `inherit "${name}.pike";\n`).join("") };
    for (const name of names) files[`${name}.pike`] = functions;
    const uriOf = await openWorkspace(files);
    const index = server!.server.index;
    const heldMb: number[] = [];
    const upsertFile = index.upsertFile.bind(index);
    index.upsertFile = (...args) => {
      const trees = [...server!.server.context.dependencyWalks].flatMap((walk) => [...walk.values()]);
      heldMb.push(trees.reduce((sum, file) => sum + (file.tree ? treeBytes(file.tree) : 0), 0) / 2 ** 20);
      return upsertFile(...args);
    };

    server!.openDoc(uriOf("main.pike"), files["main.pike"]!);
    await waitForIndexed(server!, names.map((name) => uriOf(`${name}.pike`)), 20_000);

    // Six trees of ~10 MB: three within the limit, and the one being built.
    expect(Math.max(...heldMb)).toBeGreaterThan(5);
    expect(Math.max(...heldMb)).toBeLessThan(50);
  }, 30_000);
});

describe("a keystroke", () => {
  // Included, because then the dependent's table is built from the other one.
  const BASE = "int shared(int a) {\n  return a;\n}\n";
  const USER = '#include "base.h"\nint main() { return shared(1); }\n';

  async function openPair(): Promise<{ baseUri: string; userUri: string; writes: string[] }> {
    const uriOf = await openWorkspace({ "base.h": BASE, "user.pike": USER });
    const [baseUri, userUri] = [uriOf("base.h"), uriOf("user.pike")];
    const writes = recordWrites(server!.server.index);
    server!.openDoc(baseUri, BASE);
    server!.openDoc(userUri, USER);
    await waitForIndexed(server!, [baseUri, userUri]);
    await settle(server!.server.index, writes);
    return { baseUri, userUri, writes };
  }

  async function edit(uri: string, text: string): Promise<void> {
    server!.client.sendNotification("textDocument/didChange", {
      textDocument: { uri, version: 100 }, contentChanges: [{ text }],
    });
    await server!.client.sendRequest("textDocument/semanticTokens/full", { textDocument: { uri } });
  }

  test("inside a function body keeps the tables of dependent files", async () => {
    const { baseUri, userUri } = await openPair();
    const index = server!.server.index;
    const before = index.getSymbolTable(userUri);
    expect(before).not.toBeNull();

    await edit(baseUri, BASE.replace("return a;", "return b;"));

    expect(index.getSymbolTable(baseUri)?.version).toBe(100);
    expect(index.isStale(userUri)).toBe(false);
    expect(index.getSymbolTable(userUri) === before).toBe(true);
  });

  test("comes after a file is told of that others found already: their tables stay", async () => {
    const { baseUri, userUri } = await openPair();
    const { index, context } = server!.server;
    const before = index.getSymbolTable(userUri);
    expect(before).not.toBeNull();
    await filesAppeared(context, [baseUri]);
    expect(index.getSymbolTable(userUri) === before).toBe(true);
  });

  test("that renames a function drops the tables built from it", async () => {
    const { baseUri, userUri } = await openPair();
    await edit(baseUri, BASE.replace("shared", "renamed"));
    expect(server!.server.index.isStale(userUri)).toBe(true);
  });

  test("lets the outline answer before the table is rebuilt", async () => {
    const { baseUri } = await openPair();
    const index = server!.server.index;
    const order: string[] = [];
    const upsertFile = index.upsertFile.bind(index);
    index.upsertFile = (...args) => { order.push("table"); return upsertFile(...args); };

    server!.client.sendNotification("textDocument/didChange", {
      textDocument: { uri: baseUri, version: 100 }, contentChanges: [{ text: `${BASE}int added;\n` }],
    });
    const symbols = await server!.client.sendRequest("textDocument/documentSymbol", {
      textDocument: { uri: baseUri },
    }) as Array<{ name: string }>;
    order.push("outline");
    await server!.client.sendRequest("textDocument/semanticTokens/full", { textDocument: { uri: baseUri } });

    expect(symbols.map((symbol) => symbol.name)).toEqual(["shared", "added"]);
    expect(order).toEqual(["outline", "table"]);
  });

  test("that is followed at once by another builds only the last text", async () => {
    const { baseUri, writes } = await openPair();
    writes.length = 0;
    for (let version = 100; version < 110; version++) {
      server!.client.sendNotification("textDocument/didChange", {
        textDocument: { uri: baseUri, version }, contentChanges: [{ text: `${BASE}int added${version};\n` }],
      });
    }
    await server!.client.sendRequest("textDocument/semanticTokens/full", { textDocument: { uri: baseUri } });
    await settle(server!.server.index, writes);

    const table = server!.server.index.getSymbolTable(baseUri);
    expect(table?.declarations.map((decl) => decl.name)).toContain("added109");
    expect(writes.filter((name) => name === "base.h").length).toBeLessThanOrEqual(3);
  });
});

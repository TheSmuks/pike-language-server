/**
 * Implementations, type hierarchy and incoming calls reach files the user has
 * not opened, and index only the files that can hold an answer.
 *
 * With an empty cache, the first of them indexed the whole workspace: ~10 s on
 * Roxen 6.1, even with the cursor on something that is not a class (#236).
 *
 * Pike 8.0.1116 is the oracle for the relations: with the two files below,
 * `pike user.pike` prints `4 4`, so `Dog` inherits the `Animal` of base.pike
 * and `main` and `again` in user.pike call its `caller`.
 *
 * Method: only base.pike is open. other.pike spells none of the names asked
 * for, so finding it in the index means the query did work it did not need.
 */

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createTestServer, waitForIndexed, type TestServer } from "./helpers";

const BASE = "class Animal { int legs() { return 4; } }\nint caller() { return Animal()->legs(); }\n";
const USER = `inherit "base.pike";
class Dog { inherit Animal; }
int main() { write("%d %d\\n", Dog()->legs(), caller()); }
int again() { return caller(); }
`;
const OTHER = "int unrelated() { return 2; }\n";

let server: TestServer;
let uriOf: (name: string) => string;

beforeEach(async () => {
  const root = mkdtempSync(join(tmpdir(), "pike-name-queries-"));
  for (const [name, text] of [["base.pike", BASE], ["user.pike", USER], ["other.pike", OTHER]]) {
    writeFileSync(join(root, name!), text!, "utf8");
  }
  uriOf = (name) => pathToFileURL(join(root, name)).href;
  server = await createTestServer({ rootUri: pathToFileURL(root).href });
  server.openDoc(uriOf("base.pike"), BASE);
  await waitForIndexed(server, [uriOf("base.pike")]);
});

afterEach(async () => { await server.teardown(); });

/** The answer to `method` at a position in base.pike. */
function at(method: string, line: number, character: number): Promise<unknown> {
  return server.client.sendRequest(method, {
    textDocument: { uri: uriOf("base.pike") }, position: { line, character },
  });
}

const CLASS_ANIMAL = [0, 6] as const;
const isIndexed = (name: string): boolean => server.server.index.getFile(uriOf(name)) !== undefined;

test("implementations of a class", async () => {
  const found = await at("textDocument/implementation", ...CLASS_ANIMAL) as Array<{ uri: string; range: { start: { line: number } } }>;
  expect(found.map(({ uri, range }) => [uri, range.start.line])).toEqual([[uriOf("user.pike"), 1]]);
  expect(isIndexed("other.pike")).toBe(false);
});

test("what is not a class has no implementations and indexes nothing", async () => {
  expect(await at("textDocument/implementation", 1, 5)).toEqual([]);
  expect(isIndexed("user.pike")).toBe(false);
});

test("subtypes, and the supertypes of one", async () => {
  const [animal] = await at("textDocument/prepareTypeHierarchy", ...CLASS_ANIMAL) as object[];
  const subtypes = await server.client.sendRequest("typeHierarchy/subtypes", { item: animal }) as Array<{ name: string; uri: string }>;
  expect(subtypes.map(({ name, uri }) => [name, uri])).toEqual([["Dog", uriOf("user.pike")]]);
  const supertypes = await server.client.sendRequest("typeHierarchy/supertypes", { item: subtypes[0] }) as Array<{ name: string; uri: string }>;
  expect(supertypes.map(({ name, uri }) => [name, uri])).toEqual([["Animal", uriOf("base.pike")]]);
  expect(isIndexed("other.pike")).toBe(false);
});

test("incoming calls", async () => {
  const [caller] = await at("textDocument/prepareCallHierarchy", 1, 5) as object[];
  const calls = await server.client.sendRequest("callHierarchy/incomingCalls", { item: caller }) as Array<{ from: { name: string } }>;
  expect(calls.map(({ from }) => from.name).sort()).toEqual(["again", "main"]);
  expect(isIndexed("other.pike")).toBe(false);
});

test("a whole-workspace query before them does not change the answer", async () => {
  await server.client.sendRequest("workspace/symbol", { query: "unrelated" });
  expect(isIndexed("other.pike")).toBe(true);
  expect(await at("textDocument/implementation", ...CLASS_ANIMAL)).toHaveLength(1);
});

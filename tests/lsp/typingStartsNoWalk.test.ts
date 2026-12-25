/**
 * Typing does not follow a file's dependencies again and again.
 *
 * An edit that brings a new dependency starts a walk through everything that
 * the new file depends on, which is what opening a file does. Some dependencies
 * never get a table, here a folder used as a module, so "it has no table yet"
 * alone would start a walk on every keystroke. Counts the walks, because their
 * cost depends on the machine.
 */

import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import * as closure from "../../server/src/features/dependencyClosure";
import { createTestServer, type TestServer } from "./helpers";

const KEYSTROKES = 10;
let root: string;
let server: TestServer;
beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "typing-walks-")));
  mkdirSync(join(root, "Folder.pmod"));
  writeFileSync(join(root, "Folder.pmod", "inner.pike"), "int in_folder;\n");
  writeFileSync(join(root, "base.pike"), "int in_base;\n");
  server = await createTestServer({ rootUri: pathToFileURL(root).href });
});
afterAll(async () => {
  await server.teardown();
  rmSync(root, { recursive: true, force: true });
});

test("only the edit that adds a dependency starts a walk", async () => {
  const uri = pathToFileURL(join(root, "main.pike")).href;
  const indexed = () => server.client.sendRequest("textDocument/semanticTokens/full", { textDocument: { uri } });
  let text = "import .Folder;\nint main() { return 0; }\n";
  let version = 1;
  const type = async (addition: string) => {
    text = addition + text;
    await server.client.sendNotification("textDocument/didChange", { textDocument: { uri, version: ++version }, contentChanges: [{ text }] });
    await indexed();
  };
  server.openDoc(uri, text);
  await indexed();
  const dependencies = [...server.server.index.getFile(uri)?.dependencies ?? []];
  expect(dependencies.map(dependency => server.server.index.getFile(dependency)?.symbolTable ?? null)).toEqual([null]);

  const walks = spyOn(closure, "indexDependencyClosure");
  for (let keystroke = 0; keystroke < KEYSTROKES; keystroke++) await type(" ");
  const whileTyping = walks.mock.calls.length;
  await type('inherit "base";\n');
  const withInherit = walks.mock.calls.length;
  walks.mockRestore();
  expect(whileTyping).toBe(0);
  expect(withInherit).toBe(1);
});

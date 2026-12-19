/**
 * A request sees every edit that was sent before it, also an edit of another
 * document that the one it asks about depends on.
 *
 * The edited file's table is built a few milliseconds after the edit arrives,
 * so that its outline can go first. A request for a dependent that came in
 * between was answered from the table of the previous text. Nothing here waits
 * between the edit and the request, as an editor does not either.
 *
 * The same goes for a file event: handled before the pending edit, it did not
 * know yet that the edited file depends on the file it was about.
 *
 * Pike 8.0.1116 is the oracle: every variant of the files below compiles and
 * `pike user.pike` exits with 1, the value `shared(1)` returns.
 */

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createTestServer, waitForIndexed, type TestServer } from "./helpers";

const HEADER = "int shared(int a) { return a; }\n";
const USER = '#include "a.h"\nint main() { return shared(1); }\n';
const CALL = { line: 1, character: USER.split("\n")[1].indexOf("shared") + 1 };

let server: TestServer;
let root: string;
const uriOf = (name: string): string => pathToFileURL(join(root, name)).href;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "pike-request-after-edit-"));
  writeFileSync(join(root, "a.h"), HEADER);
  writeFileSync(join(root, "user.pike"), USER);
  server = await createTestServer({ rootUri: pathToFileURL(root).href });
});

afterEach(async () => { await server.teardown(); });

async function openBoth(): Promise<void> {
  server.openDoc(uriOf("a.h"), HEADER);
  server.openDoc(uriOf("user.pike"), USER);
  await waitForIndexed(server, [uriOf("a.h"), uriOf("user.pike")]);
  expect(await definitionOfCall()).toBe("a.h:0");
}

async function definitionOfCall(): Promise<string | null> {
  const answer = await ask<unknown>("textDocument/definition");
  const location = (Array.isArray(answer) ? answer[0] : answer) as { uri: string; range: { start: { line: number } } } | null;
  return location ? `${location.uri.split("/").pop()}:${location.range.start.line}` : null;
}

function ask<T>(method: string): Promise<T> {
  return server.client.sendRequest(method, {
    textDocument: { uri: uriOf("user.pike") }, position: CALL, context: { includeDeclaration: true },
  });
}

let version = 1;
function edit(name: string, text: string): void {
  void server.client.sendNotification("textDocument/didChange", {
    textDocument: { uri: uriOf(name), version: ++version }, contentChanges: [{ text }],
  });
}

test("definition goes to where the header's function is now", async () => {
  await openBoth();
  edit("a.h", `\n\n${HEADER}`);
  expect(await definitionOfCall()).toBe("a.h:2");
});

test("so it does when a newer edit replaces the one it waits for", async () => {
  await openBoth();
  edit("a.h", `\n${HEADER}`);
  const first = definitionOfCall();
  edit("a.h", `\n\n\n${HEADER}`);
  // The first request may see either text, but not the one before both edits.
  expect(await first).not.toBe("a.h:0");
  expect(await definitionOfCall()).toBe("a.h:3");
});

test("hover and references see the edit too", async () => {
  await openBoth();
  edit("a.h", `\n\n${HEADER.replace("int a", "int|string a")}`);
  const hover = ask<{ contents: { value: string } } | null>("textDocument/hover");
  const references = ask<{ uri: string; range: { start: { line: number } } }[] | null>("textDocument/references");
  expect((await hover)?.contents.value).toContain("int|string a");
  // Only the header has a line 2. The answer names the wrong file for it (https://github.com/TheSmuks/pike-language-server/issues/250).
  expect((await references)?.map((found) => found.range.start.line)).toContain(2);
});

test("a renamed function is gone at once", async () => {
  await openBoth();
  edit("a.h", HEADER.replace("shared", "renamed"));
  expect(await definitionOfCall()).toBeNull();
});

test("a buffer opened with unsaved text counts as an edit", async () => {
  server.openDoc(uriOf("user.pike"), USER);
  await waitForIndexed(server, [uriOf("a.h"), uriOf("user.pike")]);
  server.openDoc(uriOf("a.h"), `\n\n${HEADER}`);
  expect(await definitionOfCall()).toBe("a.h:2");
});

test("a header created right behind the edit that includes it is found", async () => {
  await openBoth();
  edit("user.pike", USER.replace("a.h", "other.h"));
  writeFileSync(join(root, "other.h"), HEADER);
  void server.client.sendNotification("workspace/didChangeWatchedFiles", {
    changes: [{ uri: uriOf("other.h"), type: 1 }],
  });
  // The event handler reads the header; the answer may only lag behind that.
  let found: string | null = null;
  for (let i = 0; i < 40 && found === null; i++) {
    await Bun.sleep(25);
    found = await definitionOfCall();
  }
  expect(found).toBe("other.h:0");
});

test("an edit followed by a close does not bring the buffer back", async () => {
  await openBoth();
  edit("a.h", `\n\n${HEADER}`);
  void server.client.sendNotification("textDocument/didClose", { textDocument: { uri: uriOf("a.h") } });
  await definitionOfCall();
  await Bun.sleep(100);
  expect(server.server.index.getFile(uriOf("a.h"))?.version ?? 0).toBeLessThan(version);
});

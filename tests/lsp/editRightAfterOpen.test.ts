/**
 * What an edit makes a file inherit is known, as what it inherited when opened.
 *
 * When a file is opened, the server indexes its headers and what it inherits. An
 * edit that came before that had begun replaced the opening, and the work was
 * dropped for good: `::close` had no meaning, and no colour, until the file was
 * closed and opened again. The same went for an inherit typed into an open file.
 * Found by tools/edit-fuzz, seeds 162 and 634 on Roxen 6.1.
 *
 * The server is a process of its own: only then do the messages reach it in one
 * piece, as they do from an editor.
 */

import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createClient, type StdioClient } from "../../tools/lsp-audit/lsp-stdio.mjs";
import { pikeAvailable } from "../helpers/pikeAvailable";

const SOURCE = `#include <module.h>
class CacheFile {
  inherit Stdio.File;
  int close(string|void how) {
    return ::close(how);
  }
}
`;
const INHERITED = { line: 4, character: SOURCE.split("\n")[4].indexOf("close") };
const WAIT_MS_MAX = 5_000;
const MAIN = resolve(import.meta.dir, "..", "..", "server", "src", "main.ts");

let server: ChildProcess;
let client: StdioClient;
let root: string;
beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "edit-right-after-open-")));
  writeFileSync(join(root, "cache.pike"), SOURCE);
  server = spawn(process.execPath, [MAIN, "--stdio"], { env: process.env, stdio: ["pipe", "pipe", "ignore"] });
  client = createClient(server, { timeoutMs: 20_000 });
  await client.request("initialize", { processId: process.pid, rootUri: pathToFileURL(root).href, capabilities: {} });
  client.notify("initialized", {});
});
afterAll(async () => {
  // It writes its cache as it ends, into a folder the run removes after this.
  const ended = once(server, "exit");
  server.kill();
  await ended;
  rmSync(root, { recursive: true, force: true });
});

/** Does the semantic token list have one at this place? */
function hasToken(data: number[], place: { line: number; character: number }): boolean {
  let line = 0;
  let character = 0;
  for (let index = 0; index < data.length; index += 5) {
    character = data[index] === 0 ? character + data[index + 1] : data[index + 1];
    line += data[index];
    if (line === place.line && character === place.character) return true;
  }
  return false;
}

/** Whether `::close` gets its colour, given time. */
async function becomesColoured(uri: string): Promise<boolean> {
  const isColoured = async () =>
    hasToken((await client.request("textDocument/semanticTokens/full", { textDocument: { uri } })).data, INHERITED);
  const deadline = Date.now() + WAIT_MS_MAX;
  while (!(await isColoured()) && Date.now() < deadline) await Bun.sleep(50);
  return isColoured();
}

test.skipIf(!pikeAvailable)("an inherit typed into an open file is known", async () => {
  const uri = pathToFileURL(join(root, "typed.pike")).href;
  // The inherit is a comment of the same length at first, so that every place stays.
  const before = SOURCE.replace("  inherit", "//inherit");
  client.notify("textDocument/didOpen", { textDocument: { uri, languageId: "pike", version: 1, text: before } });
  // The answer needs the table, so the opening is over when it comes.
  await client.request("textDocument/semanticTokens/full", { textDocument: { uri } });
  client.notify("textDocument/didChange", { textDocument: { uri, version: 2 }, contentChanges: [{ text: SOURCE }] });
  expect(await becomesColoured(uri)).toBe(true);
}, 30_000);

test.skipIf(!pikeAvailable)("a file edited right after it is opened knows what its class inherits", async () => {
  const uri = pathToFileURL(join(root, "cache.pike")).href;
  client.notify("textDocument/didOpen", { textDocument: { uri, languageId: "pike", version: 1, text: SOURCE } });
  client.notify("textDocument/didChange", {
    textDocument: { uri, version: 2 }, contentChanges: [{ text: `${SOURCE}// edited\n` }],
  });
  expect(await becomesColoured(uri)).toBe(true);
}, 30_000);

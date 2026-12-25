/**
 * What an editor asks the moment the server has started gets a real answer.
 *
 * An editor that opens with a file asks for its outline and its folds at once,
 * and the parser is still loading then. Those requests failed with "Parser not
 * initialized", and those that read the index found the file missing from it.
 * Found by tools/edit-fuzz, seed 300001.
 *
 * The server is a process of its own, because the parser of this process is
 * loaded already. On an idle machine the parser wins that race, so here loading
 * it takes as long as on a busy one.
 */

import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "../../tools/lsp-audit/lsp-stdio.mjs";

const SOURCE = `int twice(int number) {
  return number * 2;
}
int main() {
  return twice(1);
}
`;
const CALL = { line: 4, character: 10 };
const PARSER_DELAY_MS = 500;
/** Runs before the server: everything WebAssembly, so the parser, comes late. */
const SLOW_PARSER = `const { instantiate } = WebAssembly;
WebAssembly.instantiate = async (...given) => {
  await new Promise((done) => setTimeout(done, ${PARSER_DELAY_MS}));
  return instantiate(...given);
};
`;
const MAIN = resolve(import.meta.dir, "..", "..", "server", "src", "main.ts");

let server: ChildProcess;
let root: string;
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "requests-right-after-start-")));
  writeFileSync(join(root, "twice.pike"), SOURCE);
  const preload = join(root, "slow-parser.js");
  writeFileSync(preload, SLOW_PARSER);
  server = spawn(process.execPath, ["--preload", preload, MAIN, "--stdio"], {
    env: process.env, stdio: ["pipe", "pipe", "ignore"],
  });
});
afterAll(async () => {
  // It writes its cache as it ends, into a folder the run removes after this.
  const ended = once(server, "exit");
  server.kill();
  await ended;
  rmSync(root, { recursive: true, force: true });
});

test("folds, outline, definition and references are there from the first request", async () => {
  const client = createClient(server, { timeoutMs: 20_000 });
  const textDocument = { uri: pathToFileURL(join(root, "twice.pike")).href };
  const startMs = performance.now();
  await client.request("initialize", { processId: process.pid, rootUri: pathToFileURL(root).href, capabilities: {} });
  client.notify("initialized", {});
  client.notify("textDocument/didOpen", { textDocument: { ...textDocument, languageId: "pike", version: 1, text: SOURCE } });
  const answers = await Promise.allSettled([
    client.request("textDocument/foldingRange", { textDocument }),
    client.request("textDocument/documentSymbol", { textDocument }),
    client.request("textDocument/definition", { textDocument, position: CALL }),
    client.request("textDocument/references", { textDocument, position: CALL, context: { includeDeclaration: true } }),
  ]);

  const counts = answers.map((answer) =>
    answer.status === "rejected" ? String(answer.reason) : [answer.value ?? []].flat().length);
  expect(counts).toEqual([2, 2, 1, 2]);
  // Else the parser was not late, and this shows nothing.
  expect(performance.now() - startMs).toBeGreaterThanOrEqual(PARSER_DELAY_MS);
}, 30_000);

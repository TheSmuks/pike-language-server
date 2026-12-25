/**
 * A burst of edits costs one parse, not one each.
 *
 * Undoing a rename step by step, a macro or fast typing in a large file sends
 * edits faster than the file parses: 160 ms for the 8,000 lines of Roxen's
 * roxen.pike. The server parsed every text in between, so 64 edits held up the
 * outline for ten seconds. Found by tools/edit-fuzz, seed 534 on Roxen 6.1.
 *
 * Counts how often the parser ran; time would depend on the machine.
 */

import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { Parser } from "web-tree-sitter";
import { createTestServer, type TestServer } from "./helpers";

const EDITS = 40;
/** The first edit may be parsed before the second arrives; the last one has to be. */
const PARSES_MAX = 3;

let server: TestServer;
beforeAll(async () => { server = await createTestServer(); });
afterAll(() => server.teardown());

test("a burst of edits is parsed once, and the last text counts", async () => {
  const uri = server.openDoc("file:///burst.pike", "int main() { return 0; }\n");
  await server.client.sendRequest("textDocument/semanticTokens/full", { textDocument: { uri } });

  const parses = spyOn(Parser.prototype, "parse");
  for (let edit = 1; edit <= EDITS; edit++) {
    void server.client.sendNotification("textDocument/didChange", {
      textDocument: { uri, version: edit + 1 },
      contentChanges: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, text: `int v${edit}; ` }],
    });
  }
  const outline = await server.client.sendRequest<{ name: string }[]>("textDocument/documentSymbol", { textDocument: { uri } });
  expect(outline.length).toBe(EDITS + 1);
  await server.client.sendRequest("textDocument/semanticTokens/full", { textDocument: { uri } });
  const parseCount = parses.mock.calls.length;
  parses.mockRestore();
  expect(parseCount).toBeGreaterThan(0);
  expect(parseCount).toBeLessThanOrEqual(PARSES_MAX);
});

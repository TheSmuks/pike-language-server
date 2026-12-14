/**
 * Definition into an open file must answer from its buffer, even while that
 * buffer's didOpen upsert is still in flight (#196).
 *
 * Method: oa.pike holds one text on disk and a different text in the editor
 * (one extra line above `shared`). oe.pike inherits it, and a definition
 * request on `A::shared` goes out straight after both didOpens, so it lands
 * while oa.pike's upsert is running. The cross-file lookup then found oa.pike
 * without a symbol table and indexed it on demand from disk, answering line 0
 * in about half of the runs. Each run uses a fresh workspace and server,
 * because the window only exists before the first upsert lands.
 *
 * Pike 8.0.1116 accepts the construct (`A::shared()` binds to oa's `shared`):
 *
 *     $ pike oe.pike   # with main() { write("%d\n", probe()); }
 *     1
 */

import { test, expect } from "bun:test";
import { createTestServer } from "./helpers";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";

const DISK_OA = `int shared() { return 1; }\n`;
const OPEN_OA = `int other;\nint shared() { return 1; }\n`;
const OE = `inherit "oa" : A;\nint probe() { return A::shared(); }\n`;
const RUNS = 20;

async function definitionLineRightAfterOpen(): Promise<number | null> {
  const root = mkdtempSync(join(tmpdir(), "pike-def-upsert-"));
  writeFileSync(join(root, "oa.pike"), DISK_OA);
  writeFileSync(join(root, "oe.pike"), OE);
  const server = await createTestServer({ rootUri: pathToFileURL(root).href });
  try {
    const oeUri = pathToFileURL(join(root, "oe.pike")).href;
    server.openDoc(pathToFileURL(join(root, "oa.pike")).href, OPEN_OA);
    server.openDoc(oeUri, OE);
    const result = await server.client.sendRequest("textDocument/definition", {
      textDocument: { uri: oeUri },
      position: { line: 1, character: 25 }, // on `shared` in A::shared
    }) as { range: { start: { line: number } } } | Array<{ range: { start: { line: number } } }> | null;
    const location = Array.isArray(result) ? result[0] : result;
    return location ? location.range.start.line : null;
  } finally {
    await server.teardown();
    rmSync(root, { recursive: true, force: true });
  }
}

test("definition right after didOpen answers from the open buffer, not disk", async () => {
  const lines: Array<number | null> = [];
  for (let run = 0; run < RUNS; run++) {
    lines.push(await definitionLineRightAfterOpen());
  }
  // Line 1 is `shared` in the buffer; line 0 is the disk copy.
  expect(lines).toEqual(Array(RUNS).fill(1));
}, 60000);

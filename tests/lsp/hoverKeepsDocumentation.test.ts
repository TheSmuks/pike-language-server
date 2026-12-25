/**
 * Hover keeps showing a file's doc comments while the file is edited.
 *
 * Pike extracts the documentation when a file is opened or saved. The compiler
 * answers after every pause in typing, and its second answer used to throw the
 * documentation away with the first one. Found by tools/edit-fuzz, seed 1044.
 * So did the editor's report that the file changed on disk, which follows a save.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createTestServer, type TestServer } from "./helpers";
import { pikeAvailable } from "../helpers/pikeAvailable";

const SOURCE = "class Box {\n  //! What the box holds.\n  int value;\n}\n";
const URI = "file:///hover-keeps-documentation.pike";
const WAIT_MS_MAX = 5_000;

const CHANGED = 2;

let server: TestServer;
beforeAll(async () => { server = await createTestServer({ initializationOptions: { diagnosticDebounceMs: 10 } }); });
afterAll(async () => { await server.teardown(); });

async function hoverText(): Promise<string> {
  const position = { line: 2, character: 7 };
  const hover = await server.client.sendRequest<{ contents: { value: string } } | null>(
    "textDocument/hover", { textDocument: { uri: URI }, position });
  return hover?.contents.value ?? "";
}

async function waitUntil(what: string, isTrue: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + WAIT_MS_MAX;
  while (!(await isTrue())) {
    if (Date.now() > deadline) throw new Error(`not in ${WAIT_MS_MAX} ms: ${what}`);
    await Bun.sleep(10);
  }
}

describe.skipIf(!pikeAvailable)("hover on a documented member", () => {
  test("still shows the documentation after the compiler has answered again", async () => {
    const { pikeCache } = server.server.context;
    server.openDoc(URI, SOURCE);
    await waitUntil("documentation in hover", async () => (await hoverText()).includes("What the box holds."));

    for (const version of [2, 3]) {
      const text = `${SOURCE}// ${version}\n`;
      const before = pikeCache.get(URI)?.contentHash;
      await server.client.sendNotification("textDocument/didChange", {
        textDocument: { uri: URI, version }, contentChanges: [{ text }],
      });
      await waitUntil(`compiler answer ${version}`, () => ![undefined, before].includes(pikeCache.get(URI)?.contentHash));
    }
    expect(await hoverText()).toContain("What the box holds.");
  });

  test("still shows the documentation after the editor reports the save", async () => {
    const generation = server.server.context.index.currentGeneration;
    await server.client.sendNotification("workspace/didChangeWatchedFiles", { changes: [{ uri: URI, type: CHANGED }] });
    await waitUntil("the event is handled", () => server.server.context.index.currentGeneration !== generation);
    expect(await hoverText()).toContain("What the box holds.");
  });
});

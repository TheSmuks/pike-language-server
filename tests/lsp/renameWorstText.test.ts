/**
 * No text of a file may hold the server while it looks for the uses of a name:
 * one request that reads the same part again and again makes every other wait.
 *
 * Each text here is 300 KB of one kind, the worst for something a rename reads
 * whole. While it runs, the server is asked something else, which must be
 * answered, and the rename itself must end: with its edits or a reason.
 */

import { afterEach, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { initParser } from "../../server/src/parser";
import { createTestServer, type TestServer } from "./helpers";

const CHARS = 300_000;
/** A step that has not ended after this long is stuck. A sound search takes a tenth of it. */
const STUCK_MS = 20_000;
const many = (part: string, chars = CHARS): string => part.repeat(Math.ceil(chars / part.length));

/** Beside `int age`, which is renamed, and `class Box`, which has a member of that name. */
const TEXTS: Record<string, string> = {
  "spaces after an arrow in a macro": `#define M(o) o->${many(" ")}age`,
  "spaces before an arrow in a macro": `#define M(o) o${many(" ")}->age`,
  "a comment after an arrow in a macro": `#define M(o) o->/*${many("a ")}*/age`,
  "comments after an arrow in a macro": `#define M(o) o->${many("/* a */ ")}age`,
  "continued lines after an arrow in a macro": `#define M(o) o->${many("\\\n")}age`,
  "one word before a member in a macro": `#define M ${many("a")}->age`,
  "a chain before a member in a macro": `#define M a${many("->a")}->age`,
  "members in a macro": `#define M(o) ${many("o->age ")}`,
  "a condition with spaces after an arrow": `#if constant(a.${many(" ")}age)\n#endif`,
};

let root: string;
let server: TestServer;
beforeAll(async () => { await initParser(); });
afterEach(async () => {
  await server.teardown();
  rmSync(root, { recursive: true, force: true });
});

test.each(Object.keys(TEXTS))("%s", async (what) => {
  root = mkdtempSync(join(tmpdir(), "rename-worst-"));
  const uri = pathToFileURL(join(root, "main.pike")).href;
  const text = `int age = 4;\nclass Box { int age = 7; }\n${TEXTS[what]}\nint main() { return Box()->age - age; }\n`;
  writeFileSync(join(root, "main.pike"), text);
  server = await createTestServer({ rootUri: pathToFileURL(root).href, initializationOptions: { diagnosticMode: "off" } });
  server.openDoc(uri, text);
  const renamed = server.client.sendRequest("textDocument/rename", { textDocument: { uri }, position: { line: 0, character: 4 }, newName: "years" })
    .then(() => "renamed", (error: Error) => error.message);
  await server.client.sendRequest("textDocument/foldingRange", { textDocument: { uri } });
  expect(await renamed).toMatch(/^renamed$|nothing was changed/);
}, STUCK_MS);

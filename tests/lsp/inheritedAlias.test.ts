/**
 * Members that come through an inherit of a constant (#264). Pike
 * inherits the class that the name stands for, so its members are there.
 */

import { afterEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createTestServer } from "./helpers";
import { PIKE_BINARY, pikeAvailable } from "../helpers/pikeAvailable";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const clean of cleanups.splice(0).reverse()) await clean(); });

const SECOND = 'class Second { string hello() { return "second"; } }\n';

test.each([
  ["a constant of an imported module", `${SECOND}constant Alias = Second;\n`],
  ["a constant for a constant", `${SECOND}constant One = Second;\nconstant Alias = One;\n`],
])("%s: definition and hover know the members", async (_way, library) => {
  const root = mkdtempSync(join(tmpdir(), "pike-lsp-alias-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const main = "import FileLib;\ninherit Alias;\nint main() { write(hello()); return 0; }\n";
  writeFileSync(join(root, "FileLib.pmod"), library);
  writeFileSync(join(root, "main.pike"), main);
  if (pikeAvailable) expect(execFileSync(PIKE_BINARY, ["-M", root, join(root, "main.pike")], { encoding: "utf-8" })).toBe("second");
  const server = await createTestServer({ rootUri: pathToFileURL(root).href, initializationOptions: { diagnosticMode: "off" } });
  cleanups.push(() => server.teardown());
  const uri = pathToFileURL(join(root, "main.pike")).href;
  server.openDoc(uri, main);
  const at = { textDocument: { uri }, position: { line: 2, character: 20 } };
  const place = await server.client.sendRequest("textDocument/definition", at);
  expect([place].flat()).toMatchObject([{ uri: pathToFileURL(join(root, "FileLib.pmod")).href, range: { start: { line: 0, character: 22 } } }]);
  expect(JSON.stringify(await server.client.sendRequest("textDocument/hover", at))).toContain("string hello()");
});

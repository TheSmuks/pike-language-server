/**
 * `import Folder;` brings the modules in Folder.pmod/ into scope, and
 * completion offers them, with a module.pmod in the folder or without (#352).
 *
 * Pike judges which names are in scope: for each one it compiles the importing
 * program with a use of the name, and completion must offer exactly those.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { PIKE_BINARY, pikeAvailable } from "../helpers/pikeAvailable";
import { createTestServer, type TestServer } from "./helpers";

const FILES: Record<string, string> = {
  "Shapes.pmod/Circle.pike": "int radius = 3;",
  "Shapes.pmod/Square.pmod": "int side() { return 4; }",
  "Shapes.pmod/notes.h": "#define NOTE 1",
  "Workshop.pmod/module.pmod": "int helper() { return 5; }",
  "Workshop.pmod/Hammer.pike": "int weight = 6;",
  "Workshop.pmod/Drawer.pmod/Nail.pike": "int length = 1;",
};
const NAMES = ["Circle", "Square", "notes", "helper", "Hammer", "Drawer", "Nail"];

let root: string;
let server: TestServer;
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "imported-modules-"));
  for (const [path, text] of Object.entries(FILES)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  server = await createTestServer({ rootUri: pathToFileURL(root).href });
});
afterAll(async () => {
  await server.teardown();
  rmSync(root, { recursive: true, force: true });
});

function namesPikeKnows(header: string): string[] {
  return NAMES.filter((name) => {
    writeFileSync(join(root, "asked.pike"), `${header}\nint main() { mixed used = ${name}; return !used; }\n`);
    return spawnSync(PIKE_BINARY, ["-M", root, join(root, "asked.pike")], { cwd: root }).status === 0;
  });
}

async function namesOffered(header: string): Promise<string[]> {
  const uri = server.openDoc(pathToFileURL(join(root, `open${Bun.hash(header)}.pike`)).href, `${header}\nint main() {\n  \n}\n`);
  const list = await server.client.sendRequest("textDocument/completion", {
    textDocument: { uri }, position: { line: header.split("\n").length + 1, character: 2 },
  }) as { items: { label: string }[] };
  const labels = list.items.map(({ label }) => label);
  expect(new Set(labels).size).toBe(labels.length);
  return NAMES.filter((name) => labels.includes(name));
}

describe.skipIf(!pikeAvailable)("completion offers the modules of a folder as Pike has them in scope", () => {
  test.each([
    ["import Shapes;", ["Circle", "Square"]],
    ["import Workshop;", ["helper", "Hammer", "Drawer"]],
    ["import Workshop.Drawer;", ["Nail"]],
    ["inherit Shapes;", []],
  ])("%s", async (header, names) => {
    expect(namesPikeKnows(header)).toEqual(names);
    expect(await namesOffered(header)).toEqual(names);
  });
});

/**
 * Lookups by line must ignore class scopes copied in from another file.
 *
 * `inheritedScopePositions.test.ts` pins this for `findScopeAtPosition`. Two
 * more lookups walk the scopes by line: `findDeclInScopeAt` (signature help's
 * receiver type) and `enclosingInherits` (which inherits a name may reach).
 *
 * Method: `class Other` inherits Remote, so Remote's scope is copied into this
 * file's table. Remote spans lines 0-40 of its own file, which covers every
 * line here, and the copy nests deeper than a top-level function. The expected
 * answers are Pike's own: PROGRAM below runs and prints `right base`.
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createTestServer, waitForIndexed, type TestServer } from "./helpers";

const FILES = {
  "base.pike": `string who() { return "base"; }\n`,
  "remotebase.pike": `string who() { return "remotebase"; }\n`,
  "remote.pike": `class Remote { inherit "remotebase.pike"; ${"\n".repeat(40)}}\n`,
  "program.pike": `inherit "base.pike";
inherit "remote.pike";
class Wrong { string handle(int wrong_parameter) { return "wrong"; } }
class Right { string handle(string right_parameter) { return "right"; } }
class Other { inherit Remote; }
void decoy(Wrong box) { box->handle(1); }
int main() {
  Right box = Right();
  write(box->handle("x") + " " + who() + "\\n");
  return 0;
}
`,
};
const PROGRAM = FILES["program.pike"];

let root: string;
let server: TestServer;

const uriOf = (name: string) => pathToFileURL(join(root, name)).href;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "pike-inherited-lookup-"));
  for (const [name, text] of Object.entries(FILES)) writeFileSync(join(root, name), text);
  server = await createTestServer({ rootUri: pathToFileURL(root).href });
  // Dependencies first: the copy is made when the inheriting file is wired.
  for (const [name, text] of Object.entries(FILES)) {
    server.openDoc(uriOf(name), text);
    await waitForIndexed(server, [uriOf(name)]);
  }
});

afterAll(async () => {
  await server.teardown();
  rmSync(root, { recursive: true, force: true });
});

function requestAfter(method: string, marker: string): Promise<unknown> {
  const lines = PROGRAM.split("\n");
  const line = lines.findIndex(text => text.includes(marker));
  const character = lines[line]!.indexOf(marker) + marker.length;
  return server.client.sendRequest(method, {
    textDocument: { uri: uriOf("program.pike") }, position: { line, character },
  });
}

describe("a line covered by a class scope copied from another file", () => {
  test("signature help types the receiver from the local in scope", async () => {
    const help = await requestAfter("textDocument/signatureHelp", "write(box->handle(") as
      { signatures: { label: string }[] };
    expect(help.signatures[0]!.label).toContain("right_parameter");
  });

  test("a bare name reaches this file's inherit, not the copied class's", async () => {
    const result = await requestAfter("textDocument/definition", '" " + w');
    const locations = [result].flat() as { uri: string }[];
    expect(locations.map(location => location.uri)).toEqual([uriOf("base.pike")]);
  });
});

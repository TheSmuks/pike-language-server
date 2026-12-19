/**
 * A request may index a dependency before the dependency walk gets to it. The
 * walk must still take that file into account: follow what it depends on, and
 * check the tables that were built before it had one.
 *
 * It skipped the file instead, so the opened document kept a table without the
 * inherited members for as long as it stayed open. On Roxen's rxmltags.pike,
 * `content_type` in a Frame then opened the enclosing tag's variable, not the
 * one RXML.Frame declares, and which of the two depended on the first click.
 *
 * Pike 8.0.1116 is the oracle: with the files below, `pike main.pike` prints
 * 6 (2 * 3), so both names in `area` are the inherited ones.
 */

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createTestServer, waitForIndexed, type TestServer } from "./helpers";

const FILES = {
  "core.pike": "class Base { int size = 2; }\n",
  "lib.pike": 'inherit "core.pike";\nclass Frame { inherit Base; int width = 3; }\n',
  "main.pike": `inherit "lib.pike";
class Tag {
  int size = 1;
  int width = 1;
  class Inner {
    inherit Frame;
    int area() { return size * width; }
  }
}
int main() { write("%d\\n", Tag()->Inner()->area()); }
`,
};
const AREA_LINE = 6;

let server: TestServer;
let uriOf: (name: string) => string;

beforeEach(async () => {
  const root = mkdtempSync(join(tmpdir(), "pike-closure-request-"));
  for (const [name, text] of Object.entries(FILES)) writeFileSync(join(root, name), text, "utf8");
  uriOf = (name) => pathToFileURL(join(root, name)).href;
  server = await createTestServer({ rootUri: pathToFileURL(root).href });
});

afterEach(async () => { await server.teardown(); });

/** Where a name in `area` is declared, as the open document's table has it. */
function boundTo(name: string): string | undefined {
  const table = server.server.index.getSymbolTable(uriOf("main.pike"));
  const reference = table?.references.find((ref) => ref.name === name && ref.loc.line === AREA_LINE);
  const declaration = table?.declById.get(reference?.resolvesTo ?? -1);
  return declaration && (declaration.sourceUri ?? uriOf("main.pike"));
}

for (const [order, requestFirst] of [["the walk", false], ["a request", true]] as const) {
  test(`inherited members win when ${order} indexes the dependency`, async () => {
    const { index } = server.server;
    if (requestFirst) {
      // The walk starts here, right after the opened document got its table.
      const startWalk = index.ensureDependenciesResolved.bind(index);
      index.ensureDependenciesResolved = async (uri) => {
        if (uri === uriOf("main.pike")) await index.getOrIndexSymbolTable(uriOf("lib.pike"));
        return startWalk(uri);
      };
    }
    server.openDoc(uriOf("main.pike"), FILES["main.pike"]);
    await waitForIndexed(server, Object.keys(FILES).map(uriOf));
    await Bun.sleep(500); // The walk's last step, and the repair it asks for.
    expect(boundTo("width")).toBe(uriOf("lib.pike"));
    expect(boundTo("size")).not.toBe(uriOf("main.pike"));
  });
}

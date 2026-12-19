/**
 * `Shape.Square` in a file that also inherits `Shape.Square`.
 *
 * Wiring the inherit copies Square's declarations into this file's table, its
 * own `inherit Shape;` among them. Looking up the receiver by name took that
 * copy for the module, and Go to Definition on `Square` answered nothing: on
 * Roxen's userdb_sql.pike, for `Variable.StringChoice(…)`.
 *
 * Pike 8.0.1116 is the oracle: `pike -M . main.pike` prints `4 4`.
 */

import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createTestServer, waitForIndexed, type TestServer } from "./helpers";

const SHAPE = "class Shape { int sides = 0; }\nclass Square { inherit Shape; int sides = 4; }\n";
const MAIN = `class Tile { inherit Shape.Square; }
int main() { write("%d %d\\n", Shape.Square()->sides, Tile()->sides); }
`;

let server: TestServer;
let mainUri: string;
let shapeUri: string;

beforeAll(async () => {
  const root = mkdtempSync(join(tmpdir(), "pike-module-inherit-"));
  writeFileSync(join(root, "Shape.pmod"), SHAPE);
  writeFileSync(join(root, "main.pike"), MAIN);
  mainUri = pathToFileURL(join(root, "main.pike")).href;
  shapeUri = pathToFileURL(join(root, "Shape.pmod")).href;
  server = await createTestServer({ rootUri: pathToFileURL(root).href });
  await server.server.index.getOrIndexSymbolTable(shapeUri);
  server.openDoc(mainUri, MAIN);
  await waitForIndexed(server, [mainUri]);
});

afterAll(() => server.teardown());

test("the module's class is found although its copy inherits that name", async () => {
  const table = server.server.index.getSymbolTable(mainUri)!;
  const copied = table.declarations.find((decl) => decl.kind === "inherit" && decl.sourceUri === shapeUri);
  expect(copied?.name).toBe("Shape");

  const character = MAIN.split("\n")[1]!.indexOf("Square") + 1;
  const target = await server.client.sendRequest("textDocument/definition", {
    textDocument: { uri: mainUri }, position: { line: 1, character },
  }) as { uri: string; range: { start: { line: number } } };
  expect([target?.uri, target?.range.start.line]).toEqual([shapeUri, 1]);
});

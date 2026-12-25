/** Each symbol of the outline says its type, signature or value, as the source has it. */

import { afterAll, beforeAll, expect, test } from "bun:test";
import type { DocumentSymbol } from "vscode-languageserver-protocol";
import { createTestServer, type TestServer } from "./helpers";

/** Compiles without a message on Pike 8.0.1116. */
const SOURCE = `inherit Stdio.File : file;
private int(0..3) level = 3;
array(mapping(string:int)) first(int x,
    void|string y, mixed ... rest) { return 0; }
class Box(int width, string label) {
  protected void fill() {}
  string \`+(mixed other) { return ""; }
}
constant LIMIT = 3, NAME = "box";
enum Color { RED = 1, GREEN }
typedef function(int:void) callback;
`;

let server: TestServer;
beforeAll(async () => { server = await createTestServer(); });
afterAll(() => server.teardown());

test("the outline names the type, signature or value of each symbol", async () => {
  const uri = server.openDoc("file:///outline/detail.pike", SOURCE);
  const symbols = await server.client.sendRequest<DocumentSymbol[]>("textDocument/documentSymbol", { textDocument: { uri } });
  const details = (list: DocumentSymbol[]): [string, string | undefined][] =>
    list.flatMap(({ name, detail, children }) => [[name, detail] as [string, string | undefined], ...details(children ?? [])]);
  expect(details(symbols)).toEqual([
    ["file", "Stdio.File"],
    ["level", "int(0..3)"],
    ["first", "array(mapping(string:int)) (int x, void|string y, mixed ... rest)"],
    ["Box", "(int width, string label)"],
    ["fill", "void ()"],
    ["`+", "string (mixed other)"],
    ["LIMIT", "3"],
    ["NAME", '"box"'],
    ["Color", undefined],
    ["RED", "1"],
    ["GREEN", undefined],
    ["callback", "function(int:void)"],
  ]);
});

test("a long value is cut", async () => {
  const uri = server.openDoc("file:///outline/long.pike", `constant LONG = "${"x".repeat(1_000)}";\n`);
  const [symbol] = await server.client.sendRequest<DocumentSymbol[]>("textDocument/documentSymbol", { textDocument: { uri } });
  expect(symbol.detail).toHaveLength(200);
  expect(symbol.detail).toEndWith("…");
});

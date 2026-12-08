/**
 * Cancellation token propagation (US-024).
 *
 * Each request is sent twice: once normally, which must return a real result
 * (the positive control — an empty answer would make the cancelled check
 * vacuous), and once with a CancellationTokenSource cancelled right after
 * sending, so a real `$/cancelRequest` for the real request id follows it on
 * the wire. The cancelled one must come back empty/null or as RequestCancelled.
 * With every `isCancellationRequested` check in the server disabled, these fail.
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { CancellationTokenSource } from "vscode-jsonrpc/node";
import { LSPErrorCodes } from "vscode-languageserver/node";
import { createTestServer, type TestServer } from "./helpers";

let server: TestServer;
let uri: string;

const src = [
  "class Animal { int legs; }",
  "int x = 42;",
  "int main() {",
  "  Animal a = Animal();",
  "  return x + a->legs;",
  "}",
].join("\n");

beforeAll(async () => {
  server = await createTestServer();
  uri = server.openDoc("file:///test/cancel.pike", src);
});

afterAll(async () => {
  await server.teardown();
});

function isEmpty(result: unknown): boolean {
  if (result === null || result === undefined) return true;
  if (Array.isArray(result)) return result.length === 0;
  const data = (result as { data?: unknown[] }).data;
  return Array.isArray(data) && data.length === 0;
}

async function sendCancelled(method: string, params: object): Promise<unknown> {
  const source = new CancellationTokenSource();
  const pending = server.client.sendRequest(method, params, source.token);
  source.cancel();
  try {
    return await pending;
  } catch (error) {
    expect((error as { code?: number }).code).toBe(LSPErrorCodes.RequestCancelled);
    return null;
  }
}

const at = (line: number, character: number) => ({ textDocument: { uri: "" }, position: { line, character } });

describe("US-024: Cancellation token propagation", () => {
  const cases: [string, () => object][] = [
    ["textDocument/definition", () => ({ ...at(4, 9), textDocument: { uri } })],
    ["textDocument/references", () => ({ ...at(1, 4), textDocument: { uri }, context: { includeDeclaration: true } })],
    ["textDocument/hover", () => ({ ...at(1, 4), textDocument: { uri } })],
    ["textDocument/rename", () => ({ ...at(1, 4), textDocument: { uri }, newName: "y" })],
    ["textDocument/documentHighlight", () => ({ ...at(1, 4), textDocument: { uri } })],
    ["textDocument/documentSymbol", () => ({ textDocument: { uri } })],
    ["textDocument/semanticTokens/full", () => ({ textDocument: { uri } })],
  ];

  for (const [method, params] of cases) {
    test(`${method}: answers normally, returns nothing when cancelled`, async () => {
      expect(isEmpty(await server.client.sendRequest(method, params()))).toBe(false);
      expect(isEmpty(await sendCancelled(method, params()))).toBe(true);
    });
  }
});

/** Positions count UTF-16 code units, and the server says so (ADR 0057). */

import { describe, expect, test } from "bun:test";
import { startStdioServer, poll } from "../helpers/stdioClient";

describe("the server announces UTF-16 positions", () => {
  for (const positionEncodings of [undefined, ["utf-16"], ["utf-8", "utf-32", "utf-16"], ["utf-8"]]) {
    test.concurrent(`to a client that offers ${positionEncodings?.join(", ") ?? "nothing"}`, async () => {
      const server = await startStdioServer({ initialize: { capabilities: { general: { positionEncodings } } } });
      try {
        expect(server.result.capabilities.positionEncoding).toBe("utf-16");
        const uri = "file:///encoding/emoji.pike";
        // The emoji is 2 UTF-16 units, 4 UTF-8 bytes and 1 character.
        server.open(uri, 'int target() { return 1; }\nint main() { string s = "å😀"; return target(); }\n');
        const definition = await poll(() => server.client.sendRequest<any>("textDocument/definition", {
          textDocument: { uri }, position: { line: 1, character: 38 },
        }).catch(() => null));
        expect(definition.range ?? definition[0].range).toMatchObject({ start: { line: 0 } });
        const highlights = await server.client.sendRequest<any[]>("textDocument/documentHighlight", {
          textDocument: { uri }, position: { line: 0, character: 5 },
        });
        expect(highlights.map(({ range }) => range)).toContainEqual({
          start: { line: 1, character: 38 }, end: { line: 1, character: 44 },
        });
      } finally {
        await server.stop();
      }
    });
  }
});

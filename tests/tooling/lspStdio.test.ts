/**
 * tools/lsp-audit/lsp-stdio.mjs tells a request of the server from an answer.
 *
 * Both sides number their requests from 0 or 1, so a request of the server
 * often has the number of one the client is waiting for. Taking it for the
 * answer lost the real answer and left the server waiting: the edit fuzzer
 * reported references and rename as hanging, and they were not.
 */

import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { createClient } from "../../tools/lsp-audit/lsp-stdio.mjs";

/** Asks the client something with the same id first, and answers with what it said. */
const SERVER = `
  let text = "", asked;
  const send = message => {
    const body = JSON.stringify({ jsonrpc: "2.0", ...message });
    process.stdout.write("Content-Length: " + body.length + "\\r\\n\\r\\n" + body);
  };
  process.stdin.on("data", chunk => {
    text += chunk;
    for (let match; (match = /^Content-Length: (\\d+)\\r\\n\\r\\n/.exec(text)) && text.length >= match[0].length + +match[1];) {
      const message = JSON.parse(text.slice(match[0].length, match[0].length + +match[1]));
      text = text.slice(match[0].length + +match[1]);
      if (message.method) send({ id: message.id, method: "window/workDoneProgress/create", params: {} });
      else send({ id: message.id, result: { theClientSaid: message.result } });
    }
  });`;

test("a server request with the id of an open client request is answered, not taken for the answer", async () => {
  const server = spawn("node", ["-e", SERVER], { stdio: ["pipe", "pipe", "inherit"] });
  try {
    const client = createClient(server, { timeoutMs: 10_000 });
    expect(await client.request("textDocument/rename", {})).toEqual({ theClientSaid: null });
  } finally {
    server.kill();
  }
}, 20_000);

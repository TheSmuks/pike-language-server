/**
 * scripts/check-handshake.mjs passes a server that starts and stops as the
 * protocol says, and names the step at which any other one fails.
 *
 * CI runs it on the released binaries, on the platforms they are for. Method:
 * run it on this server's source, and on small programs that break one rule.
 */

import { describe, test, expect } from "bun:test";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");

function handshake(command: string[]): { exitCode: number | null; output: string } {
  const child = Bun.spawnSync({
    cmd: ["node", join(REPO_ROOT, "scripts", "check-handshake.mjs"), ...command],
    env: { ...process.env, HANDSHAKE_MS_MAX: "10000" }, stdout: "pipe", stderr: "pipe",
  });
  return { exitCode: child.exitCode, output: child.stdout.toString() + child.stderr.toString() };
}

/** A server that answers as asked for each method, and runs `onExit` at the end. */
function fakeServer(outline: string, onExit: string): string[] {
  return ["node", "-e", `
    let text = "";
    process.stdin.on("data", chunk => {
      text += chunk;
      for (let m; (m = /^Content-Length: (\\d+)\\r\\n\\r\\n/.exec(text)) && text.length >= m[0].length + +m[1];) {
        const message = JSON.parse(text.slice(m[0].length, m[0].length + +m[1]));
        text = text.slice(m[0].length + +m[1]);
        if (message.method === "exit") { ${onExit} }
        if (message.id === undefined) continue;
        const result = { initialize: { capabilities: { documentSymbolProvider: true } },
          "textDocument/documentSymbol": ${outline}, shutdown: null }[message.method];
        const body = JSON.stringify({ jsonrpc: "2.0", id: message.id, result });
        process.stdout.write("Content-Length: " + body.length + "\\r\\n\\r\\n" + body);
      }
    });
    setInterval(() => {}, 1000);`];
}

const OUTLINE = `[{ name: "main" }]`;

describe("check-handshake", () => {
  test("passes the real server", () => {
    const { exitCode, output } = handshake([process.execPath, join(REPO_ROOT, "server/src/main.ts"), "--stdio"]);
    expect(output).toStartWith("PASS  initialize, documentSymbol, shutdown and exit in ");
    expect(exitCode).toBe(0);
  }, 60_000);

  test.each([
    ["a program that ends at once", ["node", "-e", "process.exit(3)"], "initialize: the server exited (code 3)"],
    ["a missing program", ["/nonexistent-server"], "initialize: the server exited (could not start: "],
    ["a parser without its WASM", fakeServer("[]", "process.exit(0)"), "documentSymbol: []"],
    ["another exit code", fakeServer(OUTLINE, "process.exit(1)"), "exit: code 1, want code 0"],
    ["a server that does not stop", fakeServer(OUTLINE, ""), "exit: still running, want code 0"],
  ])("fails %s", (_, command, reason) => {
    const { exitCode, output } = handshake(command);
    expect(output).toStartWith(`FAIL  ${reason}`);
    expect(exitCode).toBe(1);
  }, 60_000);
});

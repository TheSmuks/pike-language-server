/**
 * scripts/check-helix-lsp.mjs says why it failed when the server dies.
 *
 * It crashed with "nextId is not defined" instead (#273). Method: point the
 * script at commands that exit before or after they answer `initialize`, and
 * read its verdict.
 */

import { test, expect } from "bun:test";
import { join, resolve } from "node:path";

const SCRIPT = join(resolve(import.meta.dir, "..", ".."), "scripts", "check-helix-lsp.mjs");

/** Answers the first request, then exits with code 4. */
const ANSWER_ONCE = `process.stdin.once("data", () => {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, result: { capabilities: {} } });
  process.stdout.write("Content-Length: " + body.length + "\\r\\n\\r\\n" + body, () => process.exit(4));
});`;

function checkServer(program: string): { exitCode: number | null; stderr: string } {
  const child = Bun.spawnSync({
    cmd: ["node", SCRIPT], stdout: "pipe", stderr: "pipe",
    env: { ...process.env, PIKE_LSP_SERVER_CMD: JSON.stringify(["node", "-e", program]) },
  });
  return { exitCode: child.exitCode, stderr: child.stderr.toString() };
}

test("a server that exits at once is reported as such", () => {
  const { exitCode, stderr } = checkServer("process.exit(3)");
  expect(stderr).toBe("  FAIL  server exited (code 3) before responding to initialize\n");
  expect(exitCode).toBe(1);
}, 30_000);

test("a server that exits after initialize is reported as such", () => {
  const { exitCode, stderr } = checkServer(ANSWER_ONCE);
  expect(stderr).toBe("  FAIL  server exited (code 4) during the feature checks\n");
  expect(exitCode).toBe(1);
}, 30_000);

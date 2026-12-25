#!/usr/bin/env node
/**
 * Start a server the way an editor does, and stop it the way an editor does.
 *
 *   node scripts/check-handshake.mjs <command> [args...]
 *
 * initialize, initialized, one opened file, its outline, shutdown, exit. Each
 * answer and the end must come in time, and the exit code must be 0. The
 * outline proves that the parser's WASM is in the binary. Needs no Pike, so CI
 * runs it on every platform a binary is released for.
 * scripts/check-distributions.sh checks the features, on Linux only.
 */

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "../tools/lsp-audit/lsp-stdio.mjs";

/** Generous for the first start of a 100 MB binary that a virus scanner reads. */
const ANSWER_MS_MAX = Number(process.env.HANDSHAKE_MS_MAX ?? 30_000);

const [command, ...args] = process.argv.slice(2);
if (!command) {
  console.error("usage: check-handshake.mjs <command> [args...]");
  process.exit(2);
}

const directory = mkdtempSync(join(tmpdir(), "pike-handshake-"));
const env = { ...process.env, XDG_CACHE_HOME: join(directory, "cache") };
delete env.PIKE_LSP_STDIO; // set by VS Code only; it would hide a server that ignores --stdio

const server = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], env });
let stderr = "";
server.stderr.on("data", (chunk) => { stderr += chunk; });
server.stdin.on("error", () => {}); // the exit below says why
const exited = new Promise((done) => {
  server.once("error", (error) => done(`could not start: ${error.message}`));
  server.once("exit", (code, signal) => done(signal ? `signal ${signal}` : `code ${code}`));
});
const client = createClient(server, { timeoutMs: ANSWER_MS_MAX });

/** The answer, or an error that names the step when the server ends first. */
async function ask(method, params) {
  const early = exited.then((how) => { throw new Error(`the server exited (${how})`); });
  try {
    return await Promise.race([client.request(method, params), early]);
  } catch (error) {
    throw new Error(`${method}: ${error.message}`);
  }
}

async function handshake() {
  const rootUri = pathToFileURL(directory).href;
  const { capabilities } = await ask("initialize", {
    processId: process.pid, rootUri, workspaceFolders: [{ uri: rootUri, name: "handshake" }], capabilities: {},
  });
  if (!capabilities?.documentSymbolProvider) throw new Error("initialize: no documentSymbolProvider");
  client.notify("initialized", {});
  const uri = pathToFileURL(join(directory, "handshake.pike")).href;
  client.notify("textDocument/didOpen", {
    textDocument: { uri, languageId: "pike", version: 1, text: "int main() {\n  return 0;\n}\n" },
  });
  const symbols = await ask("textDocument/documentSymbol", { textDocument: { uri } });
  if (symbols?.[0]?.name !== "main") throw new Error(`documentSymbol: ${JSON.stringify(symbols)}`);
  await ask("shutdown", null);
  client.notify("exit");
  const timeout = new Promise((done) => setTimeout(done, ANSWER_MS_MAX, "still running").unref());
  const how = await Promise.race([exited, timeout]);
  if (how !== "code 0") throw new Error(`exit: ${how}, want code 0`);
}

const startedAt = performance.now();
let problem = null;
try {
  await handshake();
} catch (error) {
  problem = error.message;
}
server.kill("SIGKILL");
await exited;
rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
if (problem !== null) {
  console.error(`FAIL  ${problem}`);
  if (stderr) console.error(stderr.split("\n").slice(-20).join("\n"));
  process.exit(1);
}
console.log(`PASS  initialize, documentSymbol, shutdown and exit in ${Math.round(performance.now() - startedAt)} ms`);
process.exit(0);

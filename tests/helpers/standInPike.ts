/**
 * A program that answers like the Pike worker, and fails when it is told to.
 *
 * Real Pike crashes on `class a h` in most runs and not in others (#349), and
 * hangs on a library module (#342). A test needs both every time, and has to
 * count what was asked. It is started in the place of `pike`: a source with
 * CRASH in it ends the process with SIGSEGV, a symbol with HANG in it gets no
 * answer.
 */

import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const PROGRAM = `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
if (process.argv.includes("--version") || process.argv.includes("--show-paths")) {
  console.error("Pike v8.0 release 1116");
  process.exit(0);
}
let input = "";
process.stdin.on("data", data => {
  input += data;
  const lines = input.split("\\n");
  input = lines.pop();
  for (const line of lines) answer(JSON.parse(line));
});
process.stdin.on("end", () => process.exit(0));
function answer({ id, method, params = {} }) {
  if (id === undefined) return;
  appendFileSync(__filename + ".log", JSON.stringify({ method, symbol: params.symbol }) + "\\n");
  if (String(params.source).includes("CRASH")) return process.kill(process.pid, "SIGSEGV");
  if (String(params.symbol).includes("HANG")) return;
  const results = {
    ping: { status: "ok", pike_version: "8.0.1116" },
    diagnose: { diagnostics: [], exit_code: 0, has_program: true },
    resolve: { resolved: false },
    typeAt: { status: "failed", message: "", line: 1 },
  };
  process.stdout.write(JSON.stringify({ id, result: results[method] || {} }) + "\\n");
}
`;

export interface StandInPike {
  path: string;
  /** What it was asked, in order. */
  asked(): Array<{ method: string; symbol?: string }>;
}

export function standInPike(directory: string): StandInPike {
  const path = join(directory, "pike.cjs");
  writeFileSync(path, PROGRAM);
  chmodSync(path, 0o755);
  const log = `${path}.log`;
  return { path, asked: () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line)) : [] };
}

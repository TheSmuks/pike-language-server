#!/usr/bin/env node
/**
 * What "Check workspace" costs, and what the editor feels of it (ADR 0065).
 *
 * Opens three files of a workspace, asks for hover and completion one after the
 * other at the names in them, and does the same again while the workspace is
 * checked. Reports the time of the check, the CPU of the server and of the
 * processes it started, their peak RSS, the latencies in both states, and the
 * server's heap and RSS before the check and after it, each after a collection.
 * Then it saves the first file, after which every listed file is checked again,
 * and reports the same of that.
 *
 *   bun run build
 *   node tools/perf/check-workspace.mjs <repo> <workspace> <scratch> <file> <file> <file>
 *
 * With `--no-check` the second round is asked without a check: a build that
 * has no such command can be measured that way. Linux only: it reads /proc.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "../lsp-audit/lsp-stdio.mjs";

const SETTLE_MS = 5_000;
const ROUND_MS = 12_000;
const SAMPLE_MS = 50;
const MS_PER_TICK = 10;
/** None starts when nothing is listed. */
const RECHECK_MS_MAX = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 15 * 60_000;

const isCheck = !process.argv.includes("--no-check");
const [repo, root, scratch, ...files] = process.argv.slice(2).filter((argument) => argument !== "--no-check").map((path) => resolve(path));
if (files.length === 0) {
  console.error("usage: check-workspace.mjs <repo> <workspace> <scratch> <file>... [--no-check]");
  process.exit(2);
}
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const session = mkdtempSync(join(scratch, "check-"));
const heapFile = join(session, "heap.json");
const reporter = `data:text/javascript,${encodeURIComponent(`
  import { writeFileSync } from "node:fs";
  process.on("SIGUSR2", () => { gc(); gc(); writeFileSync(${JSON.stringify(heapFile)}, String(process.memoryUsage().heapUsed)); });`)}`;
const server = spawn("node", ["--expose-gc", "--import", reporter, join(repo, "server/dist/server.mjs"), "--stdio"], {
  env: { ...process.env, XDG_CACHE_HOME: session }, stdio: ["pipe", "pipe", "ignore"],
});
/** The server's own line about the files it has checked again. */
let again = null;
const client = createClient(server, {
  timeoutMs: REQUEST_TIMEOUT_MS,
  onNotification: ({ method, params }) => { if (method === "pike/log") again ??= /\[check\] \d+ files again: .*/.exec(params.lines[0])?.[0] ?? null; },
});
let isDemoted = false;
server.stdout.on("data", (chunk) => { isDemoted ||= chunk.includes("demoted"); });

function statusMb(pid, key) {
  try {
    return Math.round(Number(new RegExp(`${key}:\\s+(\\d+)`).exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1] ?? 0) / 1024);
  } catch {
    return 0; // It has ended since it was listed.
  }
}

/** With what has ended and was waited for. */
function cpuMs() {
  const fields = readFileSync(`/proc/${server.pid}/stat`, "utf8").split(" ").map(Number);
  return { server: (fields[13] + fields[14]) * MS_PER_TICK, children: (fields[15] + fields[16]) * MS_PER_TICK };
}

async function memory() {
  rmSync(heapFile, { force: true });
  server.kill("SIGUSR2");
  for (let wait = 0; wait < 250 && !existsSync(heapFile); wait++) await sleep(20);
  await sleep(300);
  return { heapMb: Math.round(Number(readFileSync(heapFile, "utf8")) / 2 ** 20 * 10) / 10, rssMb: statusMb(server.pid, "VmRSS") };
}

/** The RSS of the process that checks, and of its Pike, at their highest. */
const peaks = { checker: 0, pikeOfChecker: 0 };
function samplePeaks() {
  const childrenOf = (pid) => {
    try {
      return readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8").trim().split(" ").filter(Boolean);
    } catch {
      return []; // As above.
    }
  };
  for (const child of childrenOf(server.pid)) {
    let commandLine = "";
    try { commandLine = readFileSync(`/proc/${child}/cmdline`, "utf8"); } catch { continue; }
    if (!commandLine.includes("check-workspace")) continue;
    peaks.checker = Math.max(peaks.checker, statusMb(child, "VmHWM"));
    for (const pike of childrenOf(child)) peaks.pikeOfChecker = Math.max(peaks.pikeOfChecker, statusMb(pike, "VmHWM"));
  }
}

function placesIn(file) {
  const uri = pathToFileURL(file).href;
  return readFileSync(file, "latin1").split("\n").flatMap((line, number) =>
    [...line.matchAll(/[A-Za-z_]\w{2,}/g)].slice(0, 2).map(({ index }) => ({ textDocument: { uri }, position: { line: number, character: index + 1 } })));
}
const places = files.map(placesIn);

/** The same places in every round, from each file in turn. */
async function ask(isOver) {
  const ms = { hover: [], completion: [] };
  for (let at = 0; !isOver(); at++) {
    const inFile = places[at % places.length];
    const place = inFile[(at * 7) % inFile.length];
    for (const method of ["hover", "completion"]) {
      const sentAt = performance.now();
      await client.request(`textDocument/${method}`, place);
      ms[method].push(performance.now() - sentAt);
    }
    // A pointer rests between two places.
    await sleep(10);
  }
  return Object.fromEntries(Object.entries(ms).map(([method, all]) => [method, spread(all)]));
}

function spread(all) {
  const sorted = all.sort((a, b) => a - b);
  const at = (part) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(part * sorted.length))] * 10) / 10;
  return { count: sorted.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) };
}

await client.request("initialize", {
  processId: null, rootUri: pathToFileURL(root).href, workspaceFolders: [{ uri: pathToFileURL(root).href, name: "w" }],
  capabilities: { textDocument: { publishDiagnostics: { relatedInformation: true, codeDescriptionSupport: true, tagSupport: { valueSet: [1, 2] } } } },
});
client.notify("initialized", {});
for (const file of files) {
  client.notify("textDocument/didOpen", { textDocument: { uri: pathToFileURL(file).href, languageId: "pike", version: 1, text: readFileSync(file, "latin1") } });
}
await sleep(SETTLE_MS);
const round = async () => { const end = performance.now() + ROUND_MS; return ask(() => performance.now() > end); };
const quiet = await round();
const memoryBefore = await memory();
const cpuBefore = cpuMs();
const sampler = setInterval(samplePeaks, SAMPLE_MS);

let answer = null;
const startedAt = performance.now();
let checkMs = null;
const check = isCheck
  ? client.request("workspace/executeCommand", { command: "pike.checkWorkspace" }).then((reply) => { answer = reply; checkMs = Math.round(performance.now() - startedAt); })
  : null;
const during = check ? await ask(() => checkMs !== null) : await round();
await check;
clearInterval(sampler);
const cpuAfter = cpuMs();
await sleep(1_000);
const memoryAfter = await memory();

let save = null;
if (check) {
  const cpuBeforeSave = cpuMs();
  const savedAt = performance.now();
  client.notify("textDocument/didSave", { textDocument: { uri: pathToFileURL(files[0]).href } });
  const isOver = () => again !== null || performance.now() - savedAt > RECHECK_MS_MAX;
  const during = await ask(isOver);
  await sleep(500);
  save = { again, cpuMs: cpuMs().children - cpuBeforeSave.children, during, memory: await memory() };
}
console.log(JSON.stringify({
  text: answer?.text, checkMs, cpuMs: { server: cpuAfter.server - cpuBefore.server, checker: cpuAfter.children - cpuBefore.children },
  peakRssMb: peaks, quiet, during, memoryBefore, memoryAfter, save, isDemoted,
}, null, 1));
await client.request("shutdown", null).catch(() => {});
client.notify("exit", null);
await new Promise((done) => server.once("exit", done));
rmSync(session, { recursive: true, force: true });

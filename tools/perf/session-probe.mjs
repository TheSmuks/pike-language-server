#!/usr/bin/env node
/**
 * Measure one realistic editing session on a large Pike workspace.
 *
 * Drives a built server over stdio with a fresh index cache and default
 * settings: opens files one after another, times what an editor
 * asks for on open, types one character, and asks again. Reports latency per
 * request, server CPU (utime + stime, the number to compare on a busy
 * machine), RSS, V8 heap, and the CPU used while idle.
 *
 *   bun run build
 *   node tools/perf/session-probe.mjs <repo> <workspace> <scratch> [flags]
 *
 *   --cpu-prof <dir>   write a V8 CPU profile of the server there
 *   --answers <file>   after the session settles, write every answer to <file>
 *                      so two builds can be diffed
 *   --full-change      send the edit as a full document, not as a range
 *   --no-idle          skip the 30 s idle measurement
 *   --all-files        open every .pike and .pmod file directly in <workspace>,
 *                      not the eight Roxen files; for the corpus
 *
 * <repo> is the checkout whose server/dist/server.mjs runs, so an old and a
 * new build can be probed by the same script. Interleave A/B runs.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "../lsp-audit/lsp-stdio.mjs";

const PROBE_FILES = [
  "base_server/roxen.pike", "base_server/configuration.pike",
  "modules/tags/rxmltags.pike", "modules/filesystems/filesystem.pike",
  "protocols/http.pike", "etc/modules/RXML.pmod/module.pmod",
  "modules/proxies/proxy.pike", "config_interface/actions/tablist.pike",
];
const HEAP_SAMPLE_MS = 20;
const REQUEST_TIMEOUT_MS = 120_000;
const SETTLE_MS = 8_000;
/** The corpus compiles in well under a second. */
const SETTLE_ALL_FILES_MS = 3_000;
const IDLE_MS = 30_000;
/** Linux reports CPU time in clock ticks of 10 ms (USER_HZ = 100). */
const MS_PER_TICK = 10;

const [repo, root, scratch] = process.argv.slice(2).map((path) => resolve(path));
if (!scratch || process.argv.slice(2, 5).some((arg) => arg.startsWith("--"))) {
  console.error("usage: session-probe.mjs <repo> <workspace> <scratch> [--cpu-prof dir] [--answers file] [--full-change] [--no-idle] [--all-files]");
  process.exit(2);
}
const hasFlag = (name) => process.argv.includes(name);
const flagValue = (name) => (hasFlag(name) ? resolve(process.argv[process.argv.indexOf(name) + 1]) : null);

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const sessionDir = mkdtempSync(join(scratch, "session-"));
const heapFile = join(sessionDir, "heap.json");

/** The files of the session, relative to the workspace. */
function sessionFiles() {
  if (!hasFlag("--all-files")) return PROBE_FILES;
  const files = readdirSync(root).sort()
    .filter((name) => /\.(pike|pmod)$/.test(name) && statSync(join(root, name)).isFile());
  if (files.length === 0) throw new Error(`no Pike files in ${root}`);
  return files;
}

/**
 * Preloaded into the server. Samples the heap for its peak, and on SIGUSR2
 * writes the numbers to heapFile: heapUsed as it is, and heapRetained after a
 * full collection, which does not depend on when V8 last collected.
 */
const heapReporter = `data:text/javascript,${encodeURIComponent(`
  import { writeFileSync } from "node:fs";
  let heapPeak = 0;
  const sample = () => { heapPeak = Math.max(heapPeak, process.memoryUsage().heapUsed); };
  setInterval(sample, ${HEAP_SAMPLE_MS}).unref();
  process.on("SIGUSR2", () => {
    sample();
    const { heapUsed } = process.memoryUsage();
    gc();
    const heapRetained = process.memoryUsage().heapUsed;
    writeFileSync(${JSON.stringify(heapFile)}, JSON.stringify({ heapUsed, heapPeak, heapRetained }));
  });`)}`;

function startServer() {
  const profileDir = flagValue("--cpu-prof");
  const nodeArgs = ["--expose-gc", "--import", heapReporter];
  if (profileDir) nodeArgs.push("--cpu-prof", "--cpu-prof-dir", profileDir);
  return spawn("node", [...nodeArgs, join(repo, "server/dist/server.mjs"), "--stdio"], {
    env: { ...process.env, XDG_CACHE_HOME: sessionDir },
    stdio: ["pipe", "pipe", "ignore"],
  });
}

const FILES = sessionFiles();
const startedAt = performance.now();
const server = startServer();
const demotions = [];
server.stdout.on("data", (chunk) => { if (chunk.includes("demoted")) demotions.push(chunk.toString()); });
const client = createClient(server, { timeoutMs: REQUEST_TIMEOUT_MS });

function cpuMs() {
  const fields = readFileSync(`/proc/${server.pid}/stat`, "utf8").split(" ");
  return (Number(fields[13]) + Number(fields[14])) * MS_PER_TICK;
}

async function memoryMb() {
  const status = readFileSync(`/proc/${server.pid}/status`, "utf8");
  const readMb = (key) => Math.round(Number(new RegExp(`${key}:\\s+(\\d+)`).exec(status)[1]) / 1024);
  rmSync(heapFile, { force: true });
  server.kill("SIGUSR2");
  for (let wait = 0; wait < 100 && !existsSync(heapFile); wait++) await sleep(20);
  await sleep(20);
  const heap = JSON.parse(readFileSync(heapFile, "utf8"));
  const inMb = (bytes) => Math.round(bytes / 2 ** 20 * 10) / 10;
  return {
    rssMb: readMb("VmRSS"), rssPeakMb: readMb("VmHWM"), heapUsedMb: inMb(heap.heapUsed),
    heapPeakMb: inMb(heap.heapPeak), heapRetainedMb: inMb(heap.heapRetained),
  };
}

async function time(method, params) {
  const sentAt = performance.now();
  const result = await client.request(method, params);
  return { ms: Math.round(performance.now() - sentAt), result };
}

/** One character typed on the last line: what VS Code sends for a keystroke. */
function typeOneCharacter(uri, text, lines) {
  const change = hasFlag("--full-change")
    ? { text: `${text}\n` }
    : { range: { start: lines.end, end: lines.end }, text: "\n" };
  client.notify("textDocument/didChange", { textDocument: { uri, version: 2 }, contentChanges: [change] });
}

async function probeFile(file) {
  const uri = pathToFileURL(join(root, file)).href;
  const text = readFileSync(join(root, file), "latin1");
  const split = text.split("\n");
  const middle = Math.floor(split.length / 2);
  const textDocument = { uri };
  const timings = { lines: split.length };
  const record = async (key, method, params = {}) => {
    timings[key] = (await time(`textDocument/${method}`, { textDocument, ...params })).ms;
  };
  const openedAtCpuMs = cpuMs();
  client.notify("textDocument/didOpen", { textDocument: { uri, languageId: "pike", version: 1, text } });
  await record("symbolsMs", "documentSymbol");
  await record("semTokMs", "semanticTokens/full");
  await record("foldMs", "foldingRange");
  await record("lensMs", "codeLens");
  await record("hoverMs", "hover", { position: { line: middle, character: 10 } });
  await record("complMs", "completion", { position: { line: middle, character: 0 }, context: { triggerKind: 1 } });
  typeOneCharacter(uri, text, { end: { line: split.length - 1, character: split.at(-1).length } });
  await record("symbolsAfterEditMs", "documentSymbol");
  await record("semTokAfterEditMs", "semanticTokens/full");
  timings.cpuMs = cpuMs() - openedAtCpuMs;
  return timings;
}

/** Positions spread over the file; answers here are compared between builds. */
const ANSWER_POSITIONS_PER_FILE = 40;
const RESOLVED_LENSES_PER_FILE = 60;

async function collectAnswers(file) {
  const uri = pathToFileURL(join(root, file)).href;
  const textDocument = { uri };
  const lines = readFileSync(join(root, file), "latin1").split("\n");
  const answers = {};
  const collect = async (key, method, params = {}) => {
    answers[key] = (await time(`textDocument/${method}`, { textDocument, ...params })).result;
  };
  await collect("documentSymbol", "documentSymbol");
  await collect("semanticTokens", "semanticTokens/full");
  delete answers.semanticTokens?.resultId;
  await collect("foldingRange", "foldingRange");
  await collect("codeLens", "codeLens");
  for (const lens of (answers.codeLens ?? []).slice(0, RESOLVED_LENSES_PER_FILE)) {
    lens.command = (await client.request("codeLens/resolve", lens)).command;
  }
  const middle = { line: Math.floor(lines.length / 2), character: 0 };
  await collect("completion", "completion", { position: middle, context: { triggerKind: 1 } });
  for (let sample = 0; sample < ANSWER_POSITIONS_PER_FILE; sample++) {
    const line = Math.floor((lines.length * sample) / ANSWER_POSITIONS_PER_FILE);
    const word = /[A-Za-z_]\w*/.exec(lines[line]);
    const position = { line, character: word ? word.index + 1 : 0 };
    await collect(`hover@${line}`, "hover", { position });
    await collect(`completion@${line}`, "completion", { position, context: { triggerKind: 1 } });
    await collect(`definition@${line}`, "definition", { position });
  }
  return answers;
}

const rootUri = pathToFileURL(root).href;
await client.request("initialize", {
  processId: process.pid, rootUri, workspaceFolders: [{ uri: rootUri, name: "workspace" }],
  capabilities: { textDocument: { publishDiagnostics: {} } },
});
client.notify("initialized", {});
const report = { initMs: Math.round(performance.now() - startedAt), files: {} };
for (const file of FILES) report.files[file] = await probeFile(file);
report.cpuMsAtLastAnswer = cpuMs();
await sleep(hasFlag("--all-files") ? SETTLE_ALL_FILES_MS : SETTLE_MS);
report.afterOpen = { ...(await memoryMb()), cpuMsTotal: cpuMs() };
if (!hasFlag("--no-idle")) {
  const idleFromCpuMs = cpuMs();
  await sleep(IDLE_MS);
  report.idle30sCpuMs = cpuMs() - idleFromCpuMs;
  report.afterIdle = await memoryMb();
}
report.demotions = demotions.length;
const answersFile = flagValue("--answers");
if (answersFile) {
  const answers = {};
  // Asked twice, the second answers kept: the first hover on a library symbol
  // can time out while the Pike worker compiles what it needs.
  for (const file of FILES) await collectAnswers(file);
  for (const file of FILES) answers[file] = await collectAnswers(file);
  writeFileSync(answersFile, JSON.stringify(answers, null, 1));
}
console.log(JSON.stringify(report, null, 1));

// SIGINT, not SIGKILL: node writes the --cpu-prof file on a clean exit.
const exited = new Promise((done) => server.once("exit", done));
try { await client.request("shutdown", null); client.notify("exit"); } catch { server.kill(); }
const killTimer = setTimeout(() => server.kill("SIGKILL"), 10_000);
await exited;
clearTimeout(killTimer);
rmSync(sessionDir, { recursive: true, force: true });

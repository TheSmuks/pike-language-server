#!/usr/bin/env node
/**
 * What do completion and hover cost, in latency and in CPU, with Pike included?
 *
 * Opens files of Pike's own library one after another in a built server with a
 * fresh index cache, and asks for the completions after `->` and the hovers on
 * members, operators and vague declarations, one at a time. CPU is that of the
 * server and of every Pike process it started, also of those that ended
 * (session-probe.mjs counts the server alone). The places are the same in every
 * run, so two builds can be compared:
 *
 *   bun run build
 *   node tools/perf/library-requests.mjs <repo> <pike>/lib/modules <scratch> [--answers <file>] [--cpu-prof <dir>]
 *
 * <repo> is the checkout whose server/dist/server.mjs runs. It needs
 * modules/Introspect.pmod (`pmp install`), or fewer completions have an answer.
 * `--cpu-prof <dir>` writes a V8 profile of the server there. Prints one JSON
 * object; `wholeRun` also counts opening, indexing and diagnosing the files.
 * Interleave A/B runs: single runs of one build differ by about 10 %.
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "../lsp-audit/lsp-stdio.mjs";

const SEED = 351;
const COMPLETIONS = 356;
const HOVERS_MAX = 360;
const COMPLETIONS_PER_FILE = 12;
const REQUEST_TIMEOUT_MS = 60_000;
/** Both layers of diagnostics are out by then, or the file has none to come. */
const OPEN_MS_MAX = 1_500;
/** Linux reports CPU time in clock ticks of 10 ms (USER_HZ = 100). */
const MS_PER_TICK = 10;

const [repo, library, scratch] = process.argv.slice(2, 5).map((path) => resolve(path));
if (!scratch || process.argv.slice(2, 5).some((argument) => argument.startsWith("--"))) {
  console.error("usage: library-requests.mjs <repo> <pike>/lib/modules <scratch> [--answers file] [--cpu-prof dir]");
  process.exit(2);
}
const flagValue = (name) => (process.argv.includes(name) ? resolve(process.argv[process.argv.indexOf(name) + 1]) : null);
const answersFile = flagValue("--answers");
const profileDir = flagValue("--cpu-prof");

let seed = SEED;
const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;

function pick(list, count) {
  const left = [...list];
  const picked = [];
  while (picked.length < count && left.length > 0) picked.push(...left.splice(Math.floor(random() * left.length), 1));
  return picked;
}

/** The text with comments and strings blanked, every offset as before. */
const codeOf = (text) =>
  text.replace(/\/\*[^]*?\*\/|\/\/[^\n]*|"(?:[^"\\\n]|\\.)*"/g, (match) => match.replace(/[^\n]/g, " "));

function chooseWork() {
  const files = execFileSync("find", [library, "-name", "*.pmod", "-type", "f", "-size", "+3k", "-size", "-60k"])
    .toString().trim().split("\n").sort();
  const work = [];
  let completions = 0;
  let hovers = 0;
  for (const file of pick(files, files.length)) {
    if (completions >= COMPLETIONS && hovers >= HOVERS_MAX) break;
    const text = readFileSync(file, "latin1");
    const code = codeOf(text);
    const offsets = (pattern, isBehind) => [...code.matchAll(pattern)].map((match) => match.index + (isBehind ? match[0].length : 0));
    const complete = pick(offsets(/->(?=\w)/g, true), COMPLETIONS_PER_FILE).slice(0, COMPLETIONS - completions);
    if (complete.length < 4) continue;
    const hover = [
      ...pick(offsets(/->(?=\w)/g, true), 5),
      ...pick(offsets(/(?<=\w )[-+*|&](?= \w)|(?<=\w)\[(?=\w)/g, false), 4),
      ...pick(offsets(/\b(?:mixed|object|array|mapping|function) (?=\w+ ?[=;])/g, true), 3),
    ].slice(0, HOVERS_MAX - hovers);
    completions += complete.length;
    hovers += hover.length;
    work.push({ file, text, complete, hover });
  }
  return work;
}

function positionAt(text, offset) {
  const lines = text.slice(0, offset).split("\n");
  return { line: lines.length - 1, character: lines.at(-1).length };
}

/** CPU of a process, and of its children that ended and were waited for. */
function cpuOf(pid) {
  let stat;
  try {
    stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  } catch {
    return null; // It ended since /proc was listed.
  }
  // The name before it may hold spaces and brackets.
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ").map(Number);
  return { parent: fields[1], own: (fields[11] + fields[12]) * MS_PER_TICK, ended: (fields[13] + fields[14]) * MS_PER_TICK };
}

function cpuMs(serverPid) {
  const server = cpuOf(serverPid);
  if (!server) throw new Error("the server has ended");
  const children = readdirSync("/proc").filter((name) => /^\d+$/.test(name)).map(cpuOf)
    .filter((child) => child?.parent === serverPid);
  return { server: server.own, pike: children.reduce((sum, { own, ended }) => sum + own + ended, server.ended) };
}

const work = chooseWork();
if (work.length === 0) throw new Error(`no Pike files under ${library}`);
const cache = mkdtempSync(join(scratch, "library-requests-"));
const server = spawn(process.execPath, [
  ...(profileDir ? ["--cpu-prof", "--cpu-prof-dir", profileDir] : []), join(repo, "server/dist/server.mjs"), "--stdio",
], {
  env: { ...process.env, XDG_CACHE_HOME: cache }, stdio: ["pipe", "pipe", "ignore"],
});
const published = new Map();
let demotions = 0;
const client = createClient(server, {
  timeoutMs: REQUEST_TIMEOUT_MS,
  onNotification({ method, params }) {
    if (method === "textDocument/publishDiagnostics") published.set(params.uri, (published.get(params.uri) ?? 0) + 1);
    if (method === "pike/log" && JSON.stringify(params).includes("demoted")) demotions++;
  },
});
const answers = {};

async function open(uri, text) {
  const before = published.get(uri) ?? 0;
  client.notify("textDocument/didOpen", { textDocument: { uri, languageId: "pike", version: 1, text } });
  const end = Date.now() + OPEN_MS_MAX;
  while ((published.get(uri) ?? 0) < before + 2 && Date.now() < end) await new Promise((done) => setTimeout(done, 5));
}

async function measure(name) {
  const waits = [];
  const spent = { server: 0, pike: 0 };
  let answered = 0;
  for (const item of work) {
    const uri = pathToFileURL(item.file).href;
    await open(uri, item.text);
    const before = cpuMs(server.pid);
    for (const offset of item[name === "hover" ? "hover" : "complete"]) {
      const position = positionAt(item.text, offset);
      const start = performance.now();
      const result = await client.request(`textDocument/${name}`, { textDocument: { uri }, position });
      waits.push(performance.now() - start);
      const answer = name === "hover" ? result?.contents?.value ?? null : (result?.items ?? []).map(({ label }) => label);
      if (answer?.length > 0) answered++;
      answers[`${name} ${uri}:${position.line + 1}:${position.character + 1}`] = answer;
    }
    const after = cpuMs(server.pid);
    spent.server += after.server - before.server;
    spent.pike += after.pike - before.pike;
    client.notify("textDocument/didClose", { textDocument: { uri } });
  }
  waits.sort((a, b) => a - b);
  const at = (part) => Number(waits[Math.min(waits.length - 1, Math.floor(waits.length * part))].toFixed(1));
  return { n: waits.length, answered, p50: at(0.5), p95: at(0.95), max: at(1), cpuMs: { ...spent, total: spent.server + spent.pike } };
}

try {
  await client.request("initialize", {
    processId: process.pid, rootUri: pathToFileURL(library).href, workspaceFolders: null,
    capabilities: { textDocument: { completion: { completionItem: { snippetSupport: true } } } },
  });
  client.notify("initialized", {});
  const completion = await measure("completion");
  const hover = await measure("hover");
  const whole = cpuMs(server.pid);
  console.log(JSON.stringify({
    files: work.length, completion, hover, wholeRun: { cpuMs: { ...whole, total: whole.server + whole.pike } }, demotions,
  }));
  if (answersFile) writeFileSync(answersFile, JSON.stringify(answers, null, 1));
} finally {
  // It saves its index on the way out.
  const ended = new Promise((done) => server.once("exit", done));
  server.kill();
  await ended;
  rmSync(cache, { recursive: true, force: true });
}
process.exit(0);

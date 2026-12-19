#!/usr/bin/env bun
/**
 * Ctrl+click the way a user does it: one file open, default settings, no wait.
 *
 * For each file it starts the built server over stdio with an empty cache,
 * opens that one file and asks textDocument/definition on every reference at
 * once. Then it asks every empty one again: an answer that only comes the
 * second time is a cold-start race, reported as `empty-then-answered`.
 *
 * Build first; the server under test is server/dist/server.mjs, or the one
 * named by --server, to measure two builds the same way.
 *
 * Usage: bun tools/lsp-audit/cold-click-sweep.ts <root> <out.tsv>
 *          [--every N] [--match substring] [--jobs N] [--server server.mjs]
 *
 * Columns: file, line, column, name, reference kind, verdict, target, ms,
 * source line. Read them with cold-click-classify.ts and cold-click-diff.ts.
 */

import { spawn } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "./lsp-stdio.mjs";
import { judgeAnswer, pikeFiles, type LspLocation } from "./definition-judge";
import { decodeSource } from "../../server/src/util/sourceDecoder";
import { initParser, parse } from "../../server/src/parser";
import { buildSymbolTable, type Reference } from "../../server/src/features/symbolTable";

const REQUEST_TIMEOUT_MS = 30_000;
/** Source text kept per row, enough to read the click in context. */
const SOURCE_CHARACTERS_MAX = 100;

type Client = ReturnType<typeof createClient>;
interface Row { ref: Reference; verdict: string; target: string; ms: number }

function flag(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] ?? fallback : fallback;
}

const SERVER = resolve(flag("server", resolve(import.meta.dir, "../../server/dist/server.mjs")));

/** The references of a file, one per position. */
function referencesOf(uri: string, text: string): Reference[] {
  const table = buildSymbolTable(parse(text, uri), uri, 1, undefined, text);
  const seen = new Set<string>();
  return table.references.filter(({ loc }) => {
    const key = `${loc.line}:${loc.character}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function definition(client: Client, uri: string, ref: Reference): Promise<LspLocation[]> {
  const position = { line: ref.loc.line, character: ref.loc.character + Math.floor(ref.name.length / 2) };
  const result = await client.request("textDocument/definition", { textDocument: { uri }, position });
  return result === null ? [] : [result].flat() as LspLocation[];
}

/** The worst verdict among the answers decides. */
function verdictOf(locations: LspLocation[], ref: Reference, uri: string, lines: string[]): string {
  if (locations.length === 0) return "empty";
  const verdicts = locations.map(loc =>
    loc.uri === uri && loc.range.start.line === ref.loc.line && loc.range.end.character > 0
      ? "self-line"
      : judgeAnswer(ref.name, loc, uri, lines, ref.loc.line).kind);
  return verdicts.find(v => v.startsWith("wrong")) ?? verdicts.find(v => v === "self-line") ?? verdicts[0];
}

async function clickAll(client: Client, root: string, uri: string, text: string): Promise<Row[]> {
  const rootUri = pathToFileURL(root).href;
  await client.request("initialize", {
    processId: process.pid, rootUri, workspaceFolders: [{ uri: rootUri, name: "workspace" }],
    capabilities: { textDocument: { definition: { linkSupport: false } } },
  });
  client.notify("initialized", {});
  client.notify("textDocument/didOpen", { textDocument: { uri, languageId: "pike", version: 1, text } });

  const lines = text.split("\n");
  const rows: Row[] = [];
  for (const ref of referencesOf(uri, text)) {
    const start = performance.now();
    const locations = await definition(client, uri, ref);
    const ms = performance.now() - start;
    const [first] = locations;
    const target = first ? `${first.uri.replace(`${rootUri}/`, "")}:${first.range.start.line + 1}` : "-";
    rows.push({ ref, verdict: verdictOf(locations, ref, uri, lines), target, ms });
  }
  for (const row of rows) {
    if (row.verdict !== "empty") continue;
    if ((await definition(client, uri, row.ref)).length > 0) row.verdict = "empty-then-answered";
  }
  return rows;
}

async function sweepFile(root: string, scratch: string, path: string): Promise<Row[]> {
  const uri = pathToFileURL(path).href;
  const text = decodeSource(readFileSync(path)).text;
  const cache = mkdtempSync(join(scratch, "cache-"));
  const server = spawn("node", [SERVER, "--stdio"], {
    env: { ...process.env, XDG_CACHE_HOME: cache }, stdio: ["pipe", "pipe", "ignore"],
  });
  try {
    return await clickAll(createClient(server, { timeoutMs: REQUEST_TIMEOUT_MS }), root, uri, text);
  } finally {
    const exited = new Promise(done => server.once("exit", done));
    server.kill();
    await exited;
    rmSync(cache, { recursive: true, force: true });
  }
}

function writeRows(out: string, file: string, path: string, rows: Row[]): void {
  const lines = decodeSource(readFileSync(path)).text.split("\n");
  for (const { ref, verdict, target, ms } of rows) {
    const source = (lines[ref.loc.line] ?? "").trim().slice(0, SOURCE_CHARACTERS_MAX);
    const row = [file, ref.loc.line + 1, ref.loc.character, ref.name, ref.kind, verdict, target, ms.toFixed(0), source];
    appendFileSync(out, `${row.join("\t")}\n`);
  }
}

async function main(): Promise<void> {
  const [rootArgument, outArgument] = process.argv.slice(2);
  if (!rootArgument || !outArgument) throw new Error("usage: cold-click-sweep.ts <root> <out.tsv>");
  const root = resolve(rootArgument);
  const out = resolve(outArgument);
  await initParser();

  const every = Number(flag("every", "1"));
  const queue = pikeFiles(root)
    .filter(path => !path.endsWith(".h") && path.includes(flag("match", "")))
    .filter((_, index) => index % every === 0);
  console.error(`sweeping ${queue.length} files`);
  writeFileSync(out, "");
  // Beside the output rather than in /tmp, which may be memory.
  const scratch = mkdtempSync(join(dirname(out), "cold-click-"));
  const counts = new Map<string, number>();
  let msMax = 0;

  const work = async (): Promise<void> => {
    for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
      const rows = await sweepFile(root, scratch, path);
      writeRows(out, path.slice(root.length + 1), path, rows);
      for (const { verdict, ms } of rows) {
        counts.set(verdict, (counts.get(verdict) ?? 0) + 1);
        msMax = Math.max(msMax, ms);
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: Number(flag("jobs", "1")) }, work));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  const sorted = [...counts].sort((a, b) => b[1] - a[1]);
  console.log(JSON.stringify({ ...Object.fromEntries(sorted), slowestMs: Math.round(msMax) }, null, 1));
}

await main();

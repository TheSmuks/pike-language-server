#!/usr/bin/env bun
/**
 * Does completion know what Go to Definition knows?
 *
 * For every `expr->name` and `expr.name` whose definition resolves, completion
 * asked right after the operator, and again after the first character of the
 * name, must offer `name`. Each is asked twice: in the file as written, and in
 * the file as it is while the name is being typed, with the rest of the line
 * not there yet.
 *
 * Where definition has no answer there is nothing to compare with. Completion is
 * asked once, and the report counts how often it has no member to offer either.
 *
 * A protected or private member is reported apart (`hidden`): definition goes
 * to it because it is what the code means, but indexing never reaches it.
 *
 * tests/tooling/completionParity.test.ts runs this over corpus/files. By hand
 * it measures a built server (server/dist, or --server), so that two builds
 * can be compared:
 *
 *   bun tools/lsp-audit/completion-parity-sweep.ts [--root dir] [--server server.mjs]
 *       [--sample N] [--seed N] [--jobs N] [--out rows.jsonl]
 *
 * --sample takes N accesses at random over all files, the same ones for a seed.
 * --jobs shares the work out over N servers.
 * --out writes one JSON row per access with every offered label, for diffing.
 */

import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "./lsp-stdio.mjs";
import { judgeAnswer, pikeFiles, type LspLocation } from "./definition-judge";
import { decodeSource } from "../../server/src/util/sourceDecoder";
import { initParser, parse } from "../../server/src/parser";
import { buildSymbolTable } from "../../server/src/features/symbolTable";

const REQUEST_TIMEOUT_MS = 60_000;
/** Accesses of one file given to a server at a time, so that a large file is shared out too. */
const CHUNK_ACCESSES_MAX = 12;
/** An access operator with something to access before it: not `.Module`, not `..`. */
const AFTER_OPERATOR = /[\w)\]"'}]\s*(?:->\??|\?->|\.)\s*$/;
const RESOLVED: ReadonlySet<string> = new Set(["ok", "whole-file", "quoted-target", "alias"]);

export interface Client {
  request(method: string, params: unknown): Promise<unknown>;
  notify(method: string, params: unknown): void;
}

/** A name written after an access operator. */
export interface Access { path: string; line: number; character: number; name: string }

/** One completion request: where the caret was, and what came back. */
export interface Probe { at: string; ms: number; labels: string[] }

export interface Row {
  key: string;
  source: string;
  /** Where definition goes; null when it has no answer. */
  target: string | null;
  isHidden: boolean;
  probes: Probe[];
}

/** The accesses of a file, one per position. */
export function accessesOf(path: string, text: string): Access[] {
  const uri = pathToFileURL(path).href;
  const table = buildSymbolTable(parse(text, uri), uri, 1, undefined, text);
  const lines = text.split("\n");
  const accesses = new Map<string, Access>();
  for (const { name, loc } of table.references) {
    if (!/^\w+$/.test(name) || !AFTER_OPERATOR.test(lines[loc.line].slice(0, loc.character))) continue;
    accesses.set(`${loc.line}:${loc.character}`, { path, name, line: loc.line, character: loc.character });
  }
  return [...accesses.values()];
}

/** The definition of an access when it resolves to a declaration, else null. */
async function definitionOf(client: Client, uri: string, lines: string[], access: Access): Promise<LspLocation | null> {
  const position = { line: access.line, character: access.character };
  const answer = await client.request("textDocument/definition", { textDocument: { uri }, position });
  const [location] = [answer ?? []].flat() as LspLocation[];
  if (!location) return null;
  const { start } = location.range;
  const isItself = location.uri === uri && start.line === access.line && start.character === access.character;
  return !isItself && RESOLVED.has(judgeAnswer(access.name, location, uri, lines, access.line).kind) ? location : null;
}

const targetLines = new Map<string, string[]>();

/** Whether the declaration at a location carries a modifier that hides it from `->` and `.`. */
function isHiddenAt({ uri, range }: LspLocation): boolean {
  if (range.end.line === 0 && range.end.character === 0) return false;
  let lines = targetLines.get(uri);
  if (!lines) targetLines.set(uri, lines = decodeSource(readFileSync(new URL(uri))).text.split("\n"));
  return /\b(protected|private|static)\b[^;{}()]*$/.test(lines[range.start.line].slice(0, range.start.character));
}

/** Opens files, and types into them. Versions only ever grow. */
class Editor {
  private version = 0;
  constructor(private readonly client: Client) {}

  open(uri: string, text: string): void {
    this.client.notify("textDocument/didOpen", {
      textDocument: { uri, languageId: "pike", version: ++this.version, text },
    });
  }

  change(uri: string, text: string): void {
    this.client.notify("textDocument/didChange", {
      textDocument: { uri, version: ++this.version }, contentChanges: [{ text }],
    });
  }

  close(uri: string): void {
    this.client.notify("textDocument/didClose", { textDocument: { uri } });
  }

  async complete(at: string, uri: string, line: number, character: number): Promise<Probe> {
    const start = performance.now();
    const answer = await this.client.request("textDocument/completion", {
      textDocument: { uri }, position: { line, character }, context: { triggerKind: 1 },
    }) as { items: { label: string }[] } | null;
    return { at, ms: performance.now() - start, labels: (answer?.items ?? []).map(item => item.label) };
  }
}

/** Completion at an access in the file as written. */
async function probeWritten(editor: Editor, uri: string, { line, character }: Access): Promise<Probe[]> {
  return [
    await editor.complete("written, after operator", uri, line, character),
    await editor.complete("written, after 1 character", uri, line, character + 1),
  ];
}

/** Completion at an access in the file as it is while the name is typed. */
async function probeTyping(editor: Editor, uri: string, lines: string[], access: Access): Promise<Probe[]> {
  const { line, character, name } = access;
  const probes: Probe[] = [];
  for (const [at, length] of [["typing, after operator", 0], ["typing, after 1 character", 1]] as const) {
    const typed = lines[line].slice(0, character) + name.slice(0, length);
    editor.change(uri, lines.map((text, index) => index === line ? typed : text).join("\n"));
    probes.push(await editor.complete(at, uri, line, character + length));
  }
  return probes;
}

/** Sweep accesses of one file on a server that is already initialized. */
export async function sweepFile(client: Client, root: string, accesses: Access[]): Promise<Row[]> {
  const { path } = accesses[0];
  const uri = pathToFileURL(path).href;
  const text = decodeSource(readFileSync(path)).text;
  const lines = text.split("\n");
  const editor = new Editor(client);
  editor.open(uri, text);
  const found: { access: Access; row: Row }[] = [];
  for (const access of accesses) {
    const target = await definitionOf(client, uri, lines, access);
    const row: Row = {
      key: `${path.slice(root.length + 1)}:${access.line + 1}:${access.character + 1} ${access.name}`,
      source: lines[access.line].trim(),
      target: target && `${target.uri}:${target.range.start.line + 1}`,
      isHidden: target !== null && isHiddenAt(target),
      probes: target ? await probeWritten(editor, uri, access)
        : [await editor.complete("no definition", uri, access.line, access.character)],
    };
    found.push({ access, row });
  }
  // Only now: every edit makes the server read the whole file again.
  for (const { access, row } of found) {
    if (row.target !== null) row.probes.push(...await probeTyping(editor, uri, lines, access));
  }
  editor.close(uri);
  return found.map(({ row }) => row);
}

/** The accesses file by file, at most `size` at a time. */
export function chunksOf<T extends { path: string }>(accesses: T[], size: number): T[][] {
  const byFile = new Map<string, T[][]>();
  for (const access of accesses) {
    const chunks = byFile.get(access.path) ?? [];
    byFile.set(access.path, chunks);
    const last = chunks.at(-1);
    if (last && last.length < size) last.push(access);
    else chunks.push([access]);
  }
  return [...byFile.values()].flat();
}

/** The probes that lack the name, for each access definition can follow. */
export function missesOf(rows: Row[]): string[] {
  return rows.filter(row => row.target !== null && !row.isHidden).flatMap(row => {
    const name = row.key.slice(row.key.indexOf(" ") + 1);
    return row.probes.filter(probe => !probe.labels.includes(name)).map(probe => `${row.key} | ${probe.at}`);
  });
}

/** Every access below `root`. */
export function allAccesses(root: string): Access[] {
  return pikeFiles(root).flatMap(path => accessesOf(path, decodeSource(readFileSync(path)).text));
}

/** `count` accesses in file order, the same ones for the same seed (mulberry32). */
export function sampled<T>(accesses: T[], count: number, seed: number): T[] {
  let state = seed;
  const random = (): number => {
    state = (state + 0x6D2B79F5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
  return accesses.map((access, index) => ({ access, index, rank: random() }))
    .sort((a, b) => a.rank - b.rank).slice(0, count)
    .sort((a, b) => a.index - b.index).map(({ access }) => access);
}

function percentile(sorted: number[], share: number): string {
  return (sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0).toFixed(1);
}

function report(rows: Row[]): void {
  const resolved = rows.filter(row => row.target !== null);
  const checked = resolved.filter(row => !row.isHidden);
  const misses = missesOf(rows);
  console.log(`accesses: ${rows.length}, definition resolves: ${resolved.length}, ` +
    `hidden members: ${resolved.length - checked.length}, checked: ${checked.length}`);
  for (const at of new Set(checked.flatMap(row => row.probes.map(probe => probe.at)))) {
    console.log(`  misses ${at}: ${misses.filter(miss => miss.endsWith(`| ${at}`)).length}`);
  }
  console.log(`  accesses with a miss: ${new Set(misses.map(miss => miss.split(" | ")[0])).size}`);
  const unresolved = rows.filter(row => row.target === null);
  const memberless = unresolved.filter(row => row.probes[0].labels.length === 0);
  console.log(`  no definition: ${unresolved.length}, completion offers nothing either: ${memberless.length}`);
  const ms = resolved.flatMap(row => row.probes.map(probe => probe.ms)).sort((a, b) => a - b);
  console.log(`  completion ms: p50 ${percentile(ms, 0.5)}, p95 ${percentile(ms, 0.95)}, max ${percentile(ms, 1)}`);
}

export function flag(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] ?? fallback : fallback;
}

type SweepChunk<T, R> = (client: Client, root: string, accesses: T[]) => Promise<R[]>;

/** Sweep all chunks with the servers that `--server` and `--jobs` ask for. */
export async function onServers<T, R>(root: string, out: string, queue: T[][], sweep: SweepChunk<T, R>): Promise<R[]> {
  const serverPath = resolve(flag("server", resolve(import.meta.dir, "../../server/dist/server.mjs")));
  // Beside the output rather than in /tmp, which may be memory.
  const scratch = mkdtempSync(join(out ? dirname(resolve(out)) : tmpdir(), "completion-parity-"));
  try {
    const servers = Array.from({ length: Number(flag("jobs", "1")) }, () => sweepOnServer(serverPath, scratch, root, queue, sweep));
    return (await Promise.all(servers)).flat();
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Take chunks off the queue until it is empty, on a server of its own with an empty cache. */
async function sweepOnServer<T, R>(serverPath: string, scratch: string, root: string, queue: T[][], sweep: SweepChunk<T, R>): Promise<R[]> {
  const cache = mkdtempSync(join(scratch, "cache-"));
  const server = spawn("node", [serverPath, "--stdio"], {
    env: { ...process.env, XDG_CACHE_HOME: cache }, stdio: ["pipe", "pipe", "ignore"],
  });
  const rows: R[] = [];
  try {
    const client = createClient(server, { timeoutMs: REQUEST_TIMEOUT_MS });
    const rootUri = pathToFileURL(root).href;
    await client.request("initialize", {
      processId: process.pid, rootUri, workspaceFolders: [{ uri: rootUri, name: "workspace" }], capabilities: {},
    });
    client.notify("initialized", {});
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      rows.push(...await sweep(client, root, next));
    }
  } finally {
    const exited = new Promise(done => server.once("exit", done));
    server.kill();
    await exited;
  }
  return rows;
}

async function main(): Promise<void> {
  const root = resolve(flag("root", "corpus/files"));
  const out = flag("out", "");
  await initParser();
  const all = allAccesses(root);
  const accesses = flag("sample", "") ? sampled(all, Number(flag("sample", "")), Number(flag("seed", "1"))) : all;
  console.error(`sweeping ${accesses.length} of ${all.length} accesses under ${root}`);

  const rows = await onServers(root, out, chunksOf(accesses, CHUNK_ACCESSES_MAX), sweepFile);
  rows.sort((a, b) => a.key < b.key ? -1 : 1);
  if (out) writeFileSync(out, rows.map(row => JSON.stringify(row)).join("\n") + "\n");
  report(rows);
}

if (import.meta.main) await main();

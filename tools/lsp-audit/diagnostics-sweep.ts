#!/usr/bin/env bun
/**
 * What the server publishes about a tree of Pike files, by code and wording.
 *
 * Opens every file, waits for the compiler's answer and reads the diagnostics
 * a client gets. The wording of a message is read here on its own, without the
 * server's table of codes, so that the two can be compared: a code with two
 * wordings, or a wording with two codes, is a mistake in the table.
 *
 * It then asks a separate `pike` process about each file: every line of its
 * output must be in a published diagnostic, at that line (ADR 0053). A line
 * that is not ends the run with an error.
 *
 *   bun tools/lsp-audit/diagnostics-sweep.ts [--root dir] [--jobs N] [--out rows.jsonl]
 *
 * tests/tooling/diagnosticCodes.test.ts and tests/lsp/oneMistake.test.ts run
 * it over corpus/files and over small programs.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Diagnostic } from "vscode-languageserver/node";
import { LiveDiagnostics } from "../../tests/helpers/liveQuickFixes";
import { createTestServer } from "../../tests/lsp/helpers";
import { decodeSource } from "../../server/src/util/sourceDecoder";
import { pikeFiles } from "./definition-judge";
import { compareWithPike, pikeOutput } from "./diagnostics-against-pike";
import { GENERIC_CODES } from "../../server/src/features/diagnosticCodes";

/** One published diagnostic. */
export interface Row extends Diagnostic { file: string }

const PROBLEMS_MAX = 10_000;
/** The codes of old: a letter and the line, or the place in a list. None at all is no better. */
export const NUMBERED = /^(?:P?\d+|undefined)$/;

/** The first line of the message without the names, numbers and types in it. */
export function wording(diagnostic: Diagnostic): string {
  const { message } = diagnostic;
  return (typeof message === "string" ? message : message.value)
    .split("\n")[0]
    .replace(/^(syntax error|Parse error: unexpected).*/, "$1 _")
    .replace(/(["'`])(?:\\.|(?!\1).)*\1/g, "_")
    .replace(/\d+/g, "N")
    .replace(/^(Indexed module was:|Index   :) .*/, "$1 _")
    .replace(/\b(identifier|variable|type(?! (?:in\b|_))|module|class|Keyword|arguments? (?:N )?to) (?!of )`?[\w:<>`]+(?:\(\) \(function call\))?/g, "$1 _")
    .replace(/^\S+(?= is (?:a reserved|private|provided))/, "_");
}

/** Open the files on one server, one after the other, and collect what it publishes about each. */
async function sweepOnServer(root: string, queue: string[]): Promise<Row[]> {
  const rows: Row[] = [];
  const server = await createTestServer({
    rootUri: pathToFileURL(root).href,
    initializationOptions: { maxNumberOfProblems: PROBLEMS_MAX, roxenMode: "off", diagnosticDebounceMs: 1 },
  });
  const live = new LiveDiagnostics(server, () => true);
  try {
    for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
      const uri = pathToFileURL(path).href;
      const published = await live.open(uri, decodeSource(readFileSync(path)).text);
      rows.push(...published.map(diagnostic => ({ file: relative(root, path), ...diagnostic })));
      void server.client.sendNotification("textDocument/didClose", { textDocument: { uri } });
    }
  } finally {
    await server.teardown();
  }
  return rows;
}

/** Everything published about the Pike files under `root`, or about `files` of them, in a fixed order. */
export async function sweepDiagnostics(root: string, jobs: number, files: string[] = pikeFiles(root)): Promise<Row[]> {
  const queue = [...files];
  const rows = (await Promise.all(Array.from({ length: jobs }, () => sweepOnServer(root, queue)))).flat();
  const place = (row: Row): string => `${row.file}:${String(row.range.start.line).padStart(6, "0")}`;
  return rows.sort((a, b) => place(a) < place(b) ? -1 : place(a) > place(b) ? 1 : 0);
}

/** The wordings each code is given to, with how often. The words of the server and of Pike count apart. */
export function families(rows: Row[]): Record<string, Record<string, number>> {
  const table: Record<string, Record<string, number>> = {};
  for (const row of rows) {
    const counts = table[String(row.code)] ??= {};
    const text = `${row.source === "pike" ? "pike" : "server"}: ${wording(row)}`;
    counts[text] = (counts[text] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(table).sort(([a], [b]) => a < b ? -1 : 1));
}

function flag(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] ?? fallback : fallback;
}

if (import.meta.main) {
  const root = resolve(flag("root", "corpus/files"));
  const jobs = Number(flag("jobs", "4"));
  const [rows, output] = await Promise.all([sweepDiagnostics(root, jobs), pikeOutput(root, jobs)]);
  const out = flag("out", "");
  if (out) writeFileSync(out, rows.map(row => JSON.stringify(row)).join("\n") + "\n");
  const table = families(rows);
  for (const [code, counts] of Object.entries(table)) {
    for (const [text, count] of Object.entries(counts)) console.log(`${code}\t${count}\t${text}`);
  }
  const generic = rows.filter(row => (GENERIC_CODES as readonly unknown[]).includes(row.code)).length;
  const numbered = rows.filter(row => NUMBERED.test(String(row.code))).length;
  console.log(`${rows.length} diagnostics, ${Object.keys(table).length} codes, ${numbered} with a number as code, ${generic} with a generic code`);
  const { printed, lost, moved, repeated } = compareWithPike(root, rows, output);
  for (const [name, lines] of Object.entries({ lost, moved, repeated })) {
    for (const { file, line, message } of lines) console.log(`${name}\t${file}:${line}\t${message.split("\n")[0]}`);
  }
  console.log(`${printed} lines from pike: ${lost.length} lost, ${moved.length} on another line, ${repeated.length} repeated and shown once`);
  process.exit(lost.length === 0 ? 0 : 1);
}

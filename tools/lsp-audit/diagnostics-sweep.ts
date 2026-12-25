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
 * output must be in a published diagnostic, at that line (ADR 0053). It does so
 * again with each code of a file switched off: only lines of that code may then
 * be absent (ADR 0054). A line that is lost ends the run with an error.
 *
 * With `--strict-types-preview hint` or `warning` all this runs with the preview
 * on, and what the preview adds is compared too (strict-types-against-pike.ts).
 *
 * With `--pull` the client asks for the diagnostics of each file, once, instead
 * of waiting for what is pushed (ADR 0065).
 *
 *   bun tools/lsp-audit/diagnostics-sweep.ts [--root dir] [--jobs N] [--out rows.jsonl] [--strict-types-preview level] [--pull]
 *
 * tests/tooling/diagnosticCodes.test.ts and tests/lsp/oneMistake.test.ts run
 * it over corpus/files and over small programs.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DocumentDiagnosticRequest, type Diagnostic } from "vscode-languageserver/node";
import { LiveDiagnostics } from "../../tests/helpers/liveQuickFixes";
import { createTestServer, type TestServer } from "../../tests/lsp/helpers";
import { decodeSource } from "../../server/src/util/sourceDecoder";
import { pikeFiles } from "./definition-judge";
import { codesOf, compareSwitchedOff, compareWithPike, pikeOutput, type Comparison, type SwitchedOff } from "./diagnostics-against-pike";
import { auditStrictTypes, mistakesOf, strictTypesReport } from "./strict-types-against-pike";
import { PREVIEW_SOURCE } from "../../server/src/features/diagnosticFindings";
import { GENERIC_CODES } from "../../server/src/features/diagnosticCodes";

/** One published diagnostic. */
export interface Row extends Diagnostic { file: string; /** The code that was switched off when this was published. */ off?: string }

export interface SweepOptions {
  files?: string[];
  /** Publish a file again with each of these codes off by the setting, one at a time. */
  codesToSwitchOff?: (path: string) => string[];
  /** What to open instead of the text on disk. */
  textOf?: (path: string) => string;
  initializationOptions?: Record<string, unknown>;
  /** Ask for the diagnostics instead of waiting for them. */
  pull?: boolean;
}

export const textOnDisk = (path: string): string => decodeSource(readFileSync(path)).text;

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

/** The diagnostics of the file once `act` was called. */
type Reader = (uri: string, act: () => void) => Promise<Diagnostic[]>;

function readerOf(server: TestServer, pull: boolean): Reader {
  const live = new LiveDiagnostics(server, () => true);
  if (!pull) return (uri, act) => live.after(uri, act);
  return async (uri, act) => {
    act();
    const report = await server.client.sendRequest(DocumentDiagnosticRequest.type, { textDocument: { uri } });
    if (report.kind !== "full") throw new Error(`unchanged, without an earlier result: ${uri}`);
    return report.items;
  };
}

/** Open the files on one server, one after the other, and collect what it publishes about each. */
async function sweepOnServer(
  root: string, queue: string[], { codesToSwitchOff, textOf = textOnDisk, initializationOptions, pull = false }: SweepOptions,
): Promise<Row[]> {
  const rows: Row[] = [];
  const server = await createTestServer({
    rootUri: pathToFileURL(root).href,
    initializationOptions: { maxNumberOfProblems: PROBLEMS_MAX, roxenMode: "off", diagnosticDebounceMs: 1, ...initializationOptions },
  });
  const read = readerOf(server, pull);
  try {
    for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
      const uri = pathToFileURL(path).href;
      const published = await read(uri, () => server.openDoc(uri, textOf(path)));
      rows.push(...published.map(diagnostic => ({ file: relative(root, path), ...diagnostic })));
      for (const off of codesToSwitchOff?.(path) ?? []) {
        const left = await read(uri, () => { server.server.context.diagnosticManager.configureRules({ [off]: "off" }); });
        rows.push(...left.map(diagnostic => ({ file: relative(root, path), off, ...diagnostic })));
      }
      server.server.context.diagnosticManager.configureRules({});
      void server.client.sendNotification("textDocument/didClose", { textDocument: { uri } });
    }
  } finally {
    await server.teardown();
  }
  return rows;
}

/** Everything published about the Pike files under `root`, or about `files` of them, in a fixed order. */
export async function sweepDiagnostics(root: string, jobs: number, options: SweepOptions = {}): Promise<Row[]> {
  const queue = [...options.files ?? pikeFiles(root)];
  const rows = (await Promise.all(Array.from({ length: jobs }, () => sweepOnServer(root, queue, options)))).flat();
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

export interface Audit { rows: Row[]; comparison: Comparison; switchedOff: SwitchedOff }

/**
 * Sweep a tree, and look for every line of `pike` in it: with all codes on,
 * and with each code of a file off by the setting. A file about which `pike`
 * prints nothing can lose nothing, and `onlyWithOutput` leaves those out.
 */
export async function auditDiagnostics(
  root: string, jobs: number, onlyWithOutput: boolean, initializationOptions: Record<string, unknown> = {}, pull = false,
): Promise<Audit> {
  const output = await pikeOutput(root, 2 * jobs);
  const codesToSwitchOff = (path: string): string[] => codesOf(output.get(path) ?? []);
  const files = [...output].filter(([, messages]) => messages.length > 0 || !onlyWithOutput).map(([path]) => path);
  const all = await sweepDiagnostics(root, jobs, { files, codesToSwitchOff, initializationOptions, pull });
  const rows = all.filter(({ off }) => off === undefined);
  // What the preview says is no answer to what `pike` prints about the file as it is.
  const ofPike = all.filter(({ source }) => source !== PREVIEW_SOURCE);
  return {
    rows, comparison: compareWithPike(root, ofPike.filter(({ off }) => off === undefined), output),
    switchedOff: compareSwitchedOff(root, ofPike, output, codesToSwitchOff),
  };
}

/** The numbers of the check, in two lines. */
export function summary({ comparison, switchedOff: off }: Pick<Audit, "comparison" | "switchedOff">): string {
  const { printed, lost, moved, repeated } = comparison;
  return `${printed} lines from pike: ${lost.length} lost, ${moved.length} on another line, ${repeated.length} repeated and shown once\n`
    + `one code off, ${off.runs} times: ${off.suppressed} lines of that code, ${off.still.length} still shown; ${off.printed} lines of other codes, ${off.lost.length} lost`;
}

if (import.meta.main) {
  const root = resolve(flag("root", "corpus/files"));
  const jobs = Number(flag("jobs", "4"));
  const level = flag("strict-types-preview", "off");
  const audit = await auditDiagnostics(root, jobs, false, { strictTypesPreview: level }, process.argv.includes("--pull"));
  const { rows, comparison, switchedOff } = audit;
  const out = flag("out", "");
  if (out) writeFileSync(out, rows.map(row => JSON.stringify(row)).join("\n") + "\n");
  const table = families(rows);
  for (const [code, counts] of Object.entries(table)) {
    for (const [text, count] of Object.entries(counts)) console.log(`${code}\t${count}\t${text}`);
  }
  const generic = rows.filter(row => (GENERIC_CODES as readonly unknown[]).includes(row.code)).length;
  const numbered = rows.filter(row => NUMBERED.test(String(row.code))).length;
  console.log(`${rows.length} diagnostics, ${Object.keys(table).length} codes, ${numbered} with a number as code, ${generic} with a generic code`);
  const fromPike = rows.filter(({ source }) => source === "pike");
  const placeless = fromPike.filter(({ range: { start, end } }) => start.line === end.line && start.character === end.character).length;
  console.log(`${fromPike.length} from the compiler, ${placeless} with a zero-width range`);
  const { lost, moved, repeated } = comparison;
  for (const [name, lines] of Object.entries({ lost, moved, repeated, "lost, one code off": switchedOff.lost, "still shown": switchedOff.still })) {
    for (const { file, line, message } of lines) console.log(`${name}\t${file}:${line}\t${message.replaceAll("\n", " ")}`);
  }
  console.log(summary(audit));
  const preview = level === "off" ? null : await auditStrictTypes(root, jobs, level);
  if (preview) console.log(strictTypesReport(preview));
  process.exit(lost.length + switchedOff.lost.length + switchedOff.still.length + (preview ? mistakesOf(preview) : 0) === 0 ? 0 : 1);
}

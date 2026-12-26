#!/usr/bin/env bun
/**
 * Do definition, hover and completion know what the function says about a
 * receiver (#313)?
 *
 * `flow-shapes.ts` finds the accesses a statement says something about. The
 * expected member of an `assignment` is what the server itself answers with the
 * assigned expression in the variable's place: `Dog()->bark` for `o->bark`. A
 * `key` must have a hover, and be offered while it is typed; it has no
 * declaration, so there is no definition to miss (ADR 0067). For a `check` of a
 * type without members completion must offer none.
 *
 * tests/tooling/flowTyping.test.ts runs this over corpus/files. By hand it
 * measures a built server, so that two builds can be compared:
 *
 *   bun tools/lsp-audit/flow-typing-sweep.ts [--root dir] [--server server.mjs]
 *       [--sample N] [--seed N] [--jobs N] [--out rows.jsonl]
 */

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { flowAccessesOf, type FlowAccess } from "./flow-shapes";
import { chunksOf, flag, onServers, sampled, type Client } from "./completion-parity-sweep";
import { pikeFiles } from "./definition-judge";
import { decodeSource } from "../../server/src/util/sourceDecoder";
import { initParser } from "../../server/src/parser";

type Verdict = "missing" | "wrong" | "different";

export interface FlowRow {
  key: string;
  source: string;
  said: FlowAccess["said"]["by"];
  /** Where the member is declared; null when nothing is expected. */
  expected: string | null;
  definition: string | null;
  hover: string | null;
  /** What completion offers right after the operator while the member is typed. */
  offered: string[];
  verdicts: { by: "definition" | "hover" | "completion"; verdict: Verdict }[];
}

interface LspPlace { uri: string; range: { start: { line: number; character: number } } }

const placeText = ({ uri, range: { start } }: LspPlace): string => `${uri}:${start.line + 1}:${start.character + 1}`;

class Document {
  private version = 1;
  readonly uri: string;
  constructor(private readonly client: Client, path: string, readonly text: string) {
    this.uri = pathToFileURL(path).href;
    client.notify("textDocument/didOpen", { textDocument: { uri: this.uri, languageId: "pike", version: 1, text } });
  }

  show(text: string): void {
    this.client.notify("textDocument/didChange", { textDocument: { uri: this.uri, version: ++this.version }, contentChanges: [{ text }] });
  }

  async ask(method: string, line: number, character: number): Promise<unknown> {
    return await this.client.request(`textDocument/${method}`, { textDocument: { uri: this.uri }, position: { line, character } });
  }

  async definition(line: number, character: number): Promise<string | null> {
    const [first] = [await this.ask("definition", line, character) ?? []].flat() as LspPlace[];
    return first ? placeText(first) : null;
  }

  async hover(line: number, character: number): Promise<string | null> {
    return ((await this.ask("hover", line, character)) as { contents: { value: string } } | null)?.contents.value ?? null;
  }

  async offered(line: number, character: number): Promise<string[]> {
    return ((await this.ask("completion", line, character)) as { items: { label: string }[] } | null)?.items.map(({ label }) => label) ?? [];
  }

  close(): void {
    this.client.notify("textDocument/didClose", { textDocument: { uri: this.uri } });
  }
}

/** The text with one line replaced. */
function withLine(text: string, line: number, change: (line: string) => string): string {
  return text.split("\n").map((each, index) => index === line ? change(each) : each).join("\n");
}

/** `name);`, but not `name; }` or `name) {`: those braces have others on other lines. */
function endsStatement(rest: string): boolean {
  return /;\s*$/.test(rest) && !/[{}]/.test(rest);
}

function judge(access: FlowAccess, row: Omit<FlowRow, "verdicts">): FlowRow["verdicts"] {
  const verdicts: FlowRow["verdicts"] = [];
  if (access.said.by === "check") {
    if (row.offered.length > 0) verdicts.push({ by: "completion", verdict: "wrong" });
    return verdicts;
  }
  if (row.expected === null) return verdicts;
  const isKey = access.said.by === "key";
  if (row.definition === null && !isKey) verdicts.push({ by: "definition", verdict: "missing" });
  // What is declared can differ from what is assigned: then either may be meant.
  else if (access.said.by === "assignment" && row.definition !== row.expected) {
    verdicts.push({ by: "definition", verdict: access.said.isVague ? "wrong" : "different" });
  }
  if (row.hover === null) verdicts.push({ by: "hover", verdict: "missing" });
  if (!row.offered.includes(access.name)) verdicts.push({ by: "completion", verdict: "missing" });
  return verdicts;
}

/** What the server answers for `E->name`, where the function has `x = E; x->name`. */
async function expectedOf(document: Document, access: FlowAccess): Promise<string | null> {
  if (access.said.by === "check") return null;
  if (access.said.by === "key") return "a use of the key";
  const { expression } = access.said;
  const { line, character, text } = access.receiver;
  if (line !== access.line) return null;
  document.show(withLine(document.text, line, each => `${each.slice(0, character)}(${expression})${each.slice(character + text.length)}`));
  const shifted = access.character + expression.length + 2 - text.length;
  const target = await document.definition(line, shifted);
  document.show(document.text);
  return target === `${document.uri}:${line + 1}:${shifted + 1}` ? null : target;
}

export async function sweepFlow(client: Client, root: string, accesses: FlowAccess[]): Promise<FlowRow[]> {
  const { path } = accesses[0];
  const document = new Document(client, path, decodeSource(readFileSync(path)).text);
  const rows: FlowRow[] = [];
  for (const access of accesses) {
    const { line, character, name } = access;
    const definition = await document.definition(line, character);
    const hover = await document.hover(line, character);
    const expected = await expectedOf(document, access);
    // A statement is typed to its end. In a line that goes on below only the name is missing.
    document.show(withLine(document.text, line, each => each.slice(0, character) + (endsStatement(each.slice(character)) ? "" : each.slice(character + name.length))));
    const offered = await document.offered(line, character);
    document.show(document.text);
    const row = {
      key: `${path.slice(root.length + 1)}:${line + 1}:${character + 1} ${name}`,
      source: document.text.split("\n")[line].trim(), said: access.said.by, expected, definition, hover, offered,
    };
    rows.push({ ...row, verdicts: judge(access, row) });
  }
  document.close();
  return rows;
}

export function allFlowAccesses(root: string): FlowAccess[] {
  return pikeFiles(root).flatMap(path => flowAccessesOf(path, decodeSource(readFileSync(path)).text));
}

function report(rows: FlowRow[]): void {
  for (const said of ["assignment", "check", "key"] as const) {
    const ofShape = rows.filter(row => row.said === said && (said === "check" || row.expected !== null));
    const failed = ofShape.filter(row => row.verdicts.some(({ verdict }) => verdict !== "different"));
    console.log(`${said}: ${ofShape.length} accesses, ${failed.length} with a missing or wrong answer`);
    for (const by of ["definition", "hover", "completion"] as const) {
      const count = (wanted: Verdict): number =>
        ofShape.filter(row => row.verdicts.some(each => each.by === by && each.verdict === wanted)).length;
      console.log(`  ${by}: missing ${count("missing")}, wrong ${count("wrong")}, different ${count("different")}`);
    }
  }
}

async function main(): Promise<void> {
  const root = resolve(flag("root", "corpus/files"));
  const out = flag("out", "");
  await initParser();
  const all = allFlowAccesses(root);
  const accesses = flag("sample", "") ? sampled(all, Number(flag("sample", "")), Number(flag("seed", "1"))) : all;
  console.error(`sweeping ${accesses.length} of ${all.length} accesses under ${root}`);
  const rows = await onServers(root, out, chunksOf(accesses, 12), sweepFlow);
  rows.sort((a, b) => a.key < b.key ? -1 : 1);
  if (out) writeFileSync(out, rows.map(row => JSON.stringify(row)).join("\n") + "\n");
  report(rows);
}

if (import.meta.main) await main();

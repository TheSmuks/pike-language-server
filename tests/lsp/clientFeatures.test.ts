/**
 * The server sends a client only what that client announced (ADR 0056).
 *
 * One client announces everything the server can use. Then, for each
 * capability, one that announces everything but that. Every client sends the
 * same requests over stdio, and a capability that is off must appear in no
 * answer. The first client keeps the checks honest: what it announces, it gets.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { everyCapability } from "../helpers/clientCapabilities";
import { poll, startStdioServer, type Message, type StdioServer } from "../helpers/stdioClient";

const SOURCE = `#include "defs.h"
inherit "base.pike";
//! Adds @b{two@} numbers.
//! @param left
//!   The first.
int add(int left, string right) { return left; }
enum Color { RED, GREEN }
typedef int Number;
class Box { int width; void create(int w) { width = w; } }
int main() {
  add(1, "x");
  Stdio.write_file("a", "b");
  Box box = Box(1);
  int chosen = RED;
  write("hello");
  add
  return 0;
}
//!
int documented(int one) { return one; }
`;
const LINES = SOURCE.split("\n");
/** `offset` characters into the first place that says `text`. */
function at(text: string, offset: number): { line: number; character: number } {
  const line = LINES.findIndex((candidate) => candidate.includes(text));
  return { line, character: LINES[line].indexOf(text) + offset };
}

const workspace = mkdtempSync(join(tmpdir(), "client-features-"));
const base = join(workspace, "base.pike");
const uri = pathToFileURL(join(workspace, "main.pike")).href;
beforeAll(() => {
  writeFileSync(join(workspace, "defs.h"), "#define LIMIT 3\n");
  writeFileSync(base, "int inherited() { return 1; }\n");
  writeFileSync(join(workspace, "main.pike"), SOURCE);
});
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

interface Run { answers: Record<string, any>; asked: Message[]; result: any }

async function askEverything(capabilities: object): Promise<Run> {
  const server = await startStdioServer({
    initialize: {
      capabilities, workspaceFolders: [{ uri: pathToFileURL(workspace).href, name: "w" }],
      initializationOptions: { diagnosticMode: "off", indexingMode: "full" },
    },
  });
  try {
    server.open(uri, SOURCE);
    // The parser loads after `initialized`. Until then the outline is empty and other requests fail.
    await poll(async () => (await server.client.sendRequest<any[]>("textDocument/documentSymbol", { textDocument: { uri } }))[0]);
    const answers = await sendRequests(server.client);
    // The server asks for a refresh when a file changes that an open one needs.
    writeFileSync(base, "int inherited() { return 1; }\nint added_later() { return 2; }\n");
    await server.client.sendNotification("workspace/didChangeWatchedFiles", { changes: [{ uri: pathToFileURL(base).href, type: 2 }] });
    await poll(async () => (await server.client.sendRequest<any[]>("workspace/symbol", { query: "added_later" }))[0]);
    await server.client.sendRequest("workspace/symbol", { query: "" });
    return { answers, asked: server.requests, result: server.result };
  } finally {
    await server.stop();
  }
}

async function sendRequests(client: StdioServer["client"]): Promise<Record<string, any>> {
  const answers: Record<string, any> = {};
  /** `label` tells two requests with one method apart. */
  const ask = async (method: string, params: object, label = ""): Promise<any> =>
    answers[`${method}${label}`] = await client.sendRequest(method, { textDocument: { uri }, ...params });
  const names = await ask("textDocument/completion", { position: { line: LINES.indexOf("  add"), character: 5 } });
  await ask("textDocument/completion", { position: at("add(1", 4) }, " of arguments");
  await ask("textDocument/completion", { position: at("Stdio.", 6) }, " of members");
  await ask("textDocument/completion", { position: { line: LINES.indexOf("//!"), character: 3 } }, " of documentation");
  await ask("textDocument/hover", { position: at("add(1", 1) });
  await ask("textDocument/hover", { position: at('write("', 1) }, " of a builtin");
  await ask("textDocument/signatureHelp", { position: at('write("', 7) });
  await ask("textDocument/documentSymbol", {});
  await ask("textDocument/documentLink", {});
  await ask("workspace/symbol", { query: "" });
  for (const [name, place] of [["definition", at("add(1", 1)], ["declaration", at("add(1", 1)],
    ["typeDefinition", at("box =", 1)], ["implementation", at("Box box", 1)]]) {
    await ask(`textDocument/${name}`, { position: place });
  }
  const field = at("int width", 5);
  await ask("textDocument/codeAction", { range: { start: field, end: field }, context: { diagnostics: [] } });
  const builtin = names.items.find(({ label, data }: any) => label === "write" && data?.source === "predef");
  answers["completionItem/resolve"] = await client.sendRequest("completionItem/resolve", builtin);
  return answers;
}

type Check = (run: Run) => string[];

/** The answers in which something, at any depth, is what `matches` looks for. */
const holding = (matches: (value: any, key: string) => boolean, only = ""): Check => ({ answers }) =>
  Object.keys(answers).filter((request) => request.startsWith(only) && some(answers[request], matches));

function some(value: any, matches: (value: any, key: string) => boolean, key = ""): boolean {
  if (matches(value, key)) return true;
  if (typeof value !== "object" || value === null) return false;
  return Object.entries(value).some(([name, inner]) => some(inner, matches, name));
}

const markdownIn = (method: string): Check => holding((value) => value?.kind === "markdown", method);
const completionMarkdown: Check = (run) => [...markdownIn("textDocument/completion")(run), ...markdownIn("completionItem")(run)];
const asked = (method: string): Check => (run) => run.asked.filter((message) => message.method === method).slice(0, 1).map(() => method);
const registered = (method: string): Check => (run) => run.asked
  .filter((message) => message.method === "client/registerCapability")
  .flatMap(({ params }) => params.registrations.map((each: { method: string }) => each.method)).filter((each) => each === method);
const has = (name: string, only = ""): Check => holding((_, key) => key === name, only);
const PLACEHOLDER = /\$\d|\$\{\d/;

interface Row { off: string; value?: unknown; check: Check; /** The server sends none, to anyone. */ unused?: true }

const COMPLETION = "textDocument.completion.completionItem";
const ROWS: Row[] = [
  { off: `${COMPLETION}.snippetSupport`,
    check: holding((value, key) => (key === "insertTextFormat" && value === 2) ||
      ((key === "insertText" || key === "newText") && PLACEHOLDER.test(value))) },
  { off: `${COMPLETION}.commitCharactersSupport`, check: has("commitCharacters") },
  { off: `${COMPLETION}.preselectSupport`, check: has("preselect") },
  { off: `${COMPLETION}.labelDetailsSupport`, check: has("labelDetails"), unused: true },
  { off: `${COMPLETION}.insertReplaceSupport`, check: has("insert"), unused: true },
  { off: `${COMPLETION}.documentationFormat`, check: completionMarkdown },
  { off: `${COMPLETION}.documentationFormat`, value: ["plaintext"], check: completionMarkdown },
  { off: `${COMPLETION}.documentationFormat`, value: ["plaintext", "markdown"], check: completionMarkdown },
  { off: "textDocument.completion.completionItemKind",
    check: holding((value, key) => key === "kind" && value > 18, "textDocument/completion") },
  { off: "textDocument.hover.contentFormat", check: markdownIn("textDocument/hover") },
  { off: "textDocument.hover.contentFormat", value: ["plaintext"], check: markdownIn("textDocument/hover") },
  { off: "textDocument.hover.contentFormat", value: ["plaintext", "markdown"], check: markdownIn("textDocument/hover") },
  { off: "textDocument.signatureHelp.signatureInformation.documentationFormat", check: markdownIn("textDocument/signatureHelp"), unused: true },
  { off: "textDocument.signatureHelp.signatureInformation.documentationFormat", value: ["plaintext"],
    check: markdownIn("textDocument/signatureHelp"), unused: true },
  { off: "textDocument.documentSymbol.hierarchicalDocumentSymbolSupport", check: has("selectionRange", "textDocument/documentSymbol") },
  { off: "textDocument.documentSymbol.symbolKind",
    check: holding((value, key) => key === "kind" && value > 18, "textDocument/documentSymbol") },
  { off: "workspace.symbol.symbolKind", check: holding((value, key) => key === "kind" && value > 18, "workspace/symbol") },
  ...["definition", "declaration", "typeDefinition", "implementation"].map((name): Row => ({
    off: `textDocument.${name}.linkSupport`, check: has("targetUri", `textDocument/${name}`), unused: true,
  })),
  { off: "textDocument.codeAction.codeActionLiteralSupport",
    check: (run) => [...has("edit", "textDocument/codeAction")(run),
      ...(typeof run.result.capabilities.codeActionProvider === "object" ? ["initialize"] : [])] },
  { off: "textDocument.rename.prepareSupport",
    check: ({ result }) => typeof result.capabilities.renameProvider === "object" ? ["initialize"] : [] },
  { off: "textDocument.documentLink.tooltipSupport", check: has("tooltip", "textDocument/documentLink"), unused: true },
  { off: "window.workDoneProgress", check: asked("window/workDoneProgress/create") },
  { off: "workspace.semanticTokens.refreshSupport", check: asked("workspace/semanticTokens/refresh") },
  { off: "workspace.didChangeWatchedFiles.dynamicRegistration", check: registered("workspace/didChangeWatchedFiles") },
  { off: "workspace.didChangeConfiguration.dynamicRegistration", check: registered("workspace/didChangeConfiguration") },
  { off: "workspace.configuration", check: asked("workspace/configuration") },
];

/** Everything, except that `path` is missing, or `value`. */
function without({ off, value }: Row): object {
  const capabilities = everyCapability();
  const path = off.split(".");
  const last = path.pop()!;
  const parent = path.reduce<any>((inner, name) => inner[name], capabilities);
  if (value === undefined) delete parent[last];
  else parent[last] = value;
  return capabilities;
}

describe("what the client did not announce is in no answer", () => {
  for (const row of ROWS) {
    test.concurrent(`${row.off} ${row.value ? JSON.stringify(row.value) : "off"}`, async () => {
      const found = row.check(await askEverything(without(row)));
      if (process.env.MATRIX) console.log(`MATRIX ${row.off} ${JSON.stringify(row.value ?? null)} ${found.length} ${found.join(", ")}`);
      expect(found).toEqual([]);
    }, 60_000);
  }
});

test("a client that announces everything gets everything", async () => {
  const run = await askEverything(everyCapability());
  for (const row of ROWS) {
    if (row.unused) expect({ off: row.off, found: row.check(run) }).toEqual({ off: row.off, found: [] });
    else expect({ off: row.off, found: row.check(run).length > 0 }).toEqual({ off: row.off, found: true });
  }
}, 60_000);

test("a client that announces nothing gets answers it can use", async () => {
  const { answers, result } = await askEverything({});
  const item = (request: string, label: string) => answers[request].items.find((candidate: any) => candidate.label === label);

  // The name alone: there is no stop to leave the parameters with.
  expect(item("textDocument/completion", "write")).toMatchObject({ insertTextFormat: 1, insertText: "write" });
  expect(item("textDocument/completion", "while")).toMatchObject({ insertTextFormat: 1, insertText: "while" });
  expect(item("textDocument/completion of members", "write_file")).toMatchObject({ insertTextFormat: 1, textEdit: { newText: "write_file" } });
  expect(answers["textDocument/completion of arguments"].items.filter(({ insertText }: any) => /\)$/.test(insertText))).toEqual([]);
  // Prose stays useful without its stops.
  const [skeleton] = answers["textDocument/completion of documentation"].items;
  expect(skeleton.textEdit.newText).toBe("//! documented — description.\n//! @param one\n//!   Description.\n//! @returns\n//!   Description.");

  expect(answers["textDocument/hover"].contents.kind).toBe("plaintext");
  expect(answers["textDocument/hover"].contents.value).toContain("Adds two numbers.");
  expect(answers["textDocument/hover"].contents.value).not.toMatch(/```|\*\*/);

  const outline: any[] = answers["textDocument/documentSymbol"];
  expect(outline.find(({ name }) => name === "width")).toEqual({
    name: "width", kind: 8, containerName: "Box",
    location: { uri, range: { start: { line: 8, character: 12 }, end: { line: 8, character: 22 } } },
  });
  // No kind for enum members before `valueSet`: a constant is the nearest.
  expect(outline.find(({ name }) => name === "RED")).toMatchObject({ kind: 14, containerName: "Color" });

  // It takes only commands, and every code action of this server is an edit.
  expect(result.capabilities.codeActionProvider).toBeUndefined();
  expect(answers["textDocument/codeAction"]).toEqual([]);
  expect(result.capabilities.renameProvider).toBe(true);
}, 60_000);

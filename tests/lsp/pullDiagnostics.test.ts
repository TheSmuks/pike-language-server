/**
 * `textDocument/diagnostic` (G9, ADR 0065).
 *
 * Goal: a problem is in one of the client's two lists, pulled or pushed, never
 * in both and never in none. Method: a real server process and a client that
 * keeps the two lists as VS Code does. The corpus is asked for by a client that
 * pulls, by one that asks without having announced it, and by one that is only
 * pushed to; the three must have the same. That what is pushed is what `pike`
 * says is checked by oneMistake.test.ts, and for the pulled path by
 * `bun run audit:diagnostics -- --pull`.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ClientCapabilities, Diagnostic, DocumentDiagnosticReport } from "vscode-languageserver-protocol";
import { decodeSource } from "../../server/src/util/sourceDecoder";
import { pathToUri } from "../../server/src/util/uri";
import { everyCapability } from "../helpers/clientCapabilities";
import { pikeAvailable } from "../helpers/pikeAvailable";
import { REPOSITORY } from "../helpers/runCheck";
import { poll, startStdioServer, type StdioServer } from "../helpers/stdioClient";

const CORPUS = join(REPOSITORY, "corpus", "files");
const TEST_MS_MAX = 60_000;

const PULLS = everyCapability();
const ONLY_PUSH: ClientCapabilities = {
  ...PULLS,
  textDocument: { ...PULLS.textDocument, diagnostic: undefined },
};
const NO_REFRESH: ClientCapabilities = { ...PULLS, workspace: { ...PULLS.workspace, diagnostics: undefined } };

const running: StdioServer[] = [];
afterEach(async () => { await Promise.all(running.splice(0).map((server) => server.stop())); });

async function start(root: string, capabilities: ClientCapabilities, options: object = {}): Promise<StdioServer> {
  const server = await startStdioServer({
    initialize: { rootUri: pathToUri(root), capabilities, initializationOptions: { diagnosticDebounceMs: 20, ...options } },
  });
  running.push(server);
  return server;
}

const ask = (server: StdioServer, uri: string, previousResultId?: string) =>
  server.client.sendRequest<DocumentDiagnosticReport>("textDocument/diagnostic", { textDocument: { uri }, previousResultId });

async function items(server: StdioServer, uri: string): Promise<Diagnostic[]> {
  const report = await ask(server, uri);
  if (report.kind !== "full") throw new Error("unchanged, without an earlier result");
  return report.items;
}

/** Published last about the file, or undefined when nothing was. */
function pushed(server: StdioServer, uri: string): Diagnostic[] | undefined {
  return server.notifications.filter(({ method, params }) => method === "textDocument/publishDiagnostics" && params.uri === uri).at(-1)?.params.diagnostics;
}

const change = (server: StdioServer, uri: string, version: number, text: string) =>
  server.client.sendNotification("textDocument/didChange", { textDocument: { uri, version }, contentChanges: [{ text }] });
const refreshes = (server: StdioServer): number => server.requests.filter(({ method }) => method === "workspace/diagnostic/refresh").length;
const codes = (diagnostics: Diagnostic[] | undefined): unknown[] => (diagnostics ?? []).map(({ code }) => code);

function folder(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "pull-"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
  return root;
}

// `pike` 8.0.1116 and 8.0.1956: "Undefined identifier nowhere."
const WRONG = "int main() { return nowhere; }\n";
const RIGHT = "int main() { return 0; }\n";

describe("what the server offers", () => {
  test("to a client that pulls and can be asked to pull again", async () => {
    const { result } = await start(folder({}), PULLS);
    expect(result.capabilities.diagnosticProvider).toEqual({ interFileDependencies: true, workspaceDiagnostics: false });
  });

  test.each([["does not pull", ONLY_PUSH], ["cannot be asked to pull again", NO_REFRESH]])("not to one that %s", async (_, capabilities) => {
    const { result } = await start(folder({}), capabilities);
    expect(result.capabilities.diagnosticProvider).toBeUndefined();
  });
});

describe.skipIf(!pikeAvailable)("a pulled file", () => {
  test("has the pushed diagnostics, for every file of the corpus", async () => {
    const files = readdirSync(CORPUS, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.(pike|pmod)$/.test(entry.name)).map(({ name }) => name).sort();
    expect(files.length).toBeGreaterThan(80);
    // Announced: asked again after each refresh, as an editor does. Not
    // announced: asked once, for the finished answer.
    const all = await Promise.all([PULLS, NO_REFRESH, ONLY_PUSH].map((capabilities) => start(CORPUS, capabilities)));
    const [editor, asksOnce, onlyPush] = all;
    const different: string[] = [];
    for (const name of files) {
      // Each difference is waited for. The first ones say enough.
      if (different.length > 1) break;
      const uri = pathToUri(join(CORPUS, name));
      const { text } = decodeSource(readFileSync(join(CORPUS, name)));
      for (const server of all) server.open(uri, text);
      const once = await items(asksOnce, uri);
      const isSame = async (get: () => Promise<Diagnostic[] | undefined>): Promise<boolean> => {
        const deadline = Date.now() + 10_000;
        while (Date.now() < deadline) {
          if (Bun.deepEquals(await get(), once)) return true;
          await Bun.sleep(20);
        }
        return false;
      };
      if (!await isSame(async () => pushed(onlyPush, uri))) different.push(`${name}: pushed`);
      if (!await isSame(() => items(editor, uri))) different.push(`${name}: pulled`);
      for (const { client } of all) void client.sendNotification("textDocument/didClose", { textDocument: { uri } });
    }
    expect(different).toEqual([]);
  }, TEST_MS_MAX * 3);

  test("has names deprecated in another file, also for who asks only once", async () => {
    // One by the compiler's word, one by its documentation, two files away.
    const old = "__deprecated__ int old() { return 1; }\n//! @deprecated\nint documented() { return 1; }\n";
    const uses = 'inherit "above.pike";\nint main() { return old() + documented(); }\n';
    const root = folder({ "base.pike": old, "above.pike": 'inherit "base.pike";\n', "uses.pike": uses });
    const uri = pathToUri(join(root, "uses.pike"));
    const server = await start(root, NO_REFRESH);
    server.open(uri, uses);
    expect(codes(await items(server, uri)).filter((code) => code === "deprecated").length).toBe(2);
  }, TEST_MS_MAX);

  test("is not pushed too, and the client is asked to pull when Pike has answered", async () => {
    const root = folder({ "a.pike": WRONG });
    const uri = pathToUri(join(root, "a.pike"));
    const server = await start(root, PULLS);
    server.open(uri, WRONG);
    await items(server, uri);
    await poll(() => refreshes(server) > 0 || null);
    expect(codes(await items(server, uri))).toEqual(["undefined-identifier"]);
    expect(pushed(server, uri) ?? []).toEqual([]);
  }, TEST_MS_MAX);

  test("is pushed until the client asks, and what was pushed is taken back then", async () => {
    const root = folder({ "a.pike": WRONG });
    const uri = pathToUri(join(root, "a.pike"));
    const server = await start(root, PULLS);
    server.open(uri, WRONG);
    await poll(() => codes(pushed(server, uri)).includes("undefined-identifier") || null);
    expect(codes(await items(server, uri))).toEqual(["undefined-identifier"]);
    expect(pushed(server, uri)).toEqual([]);
  }, TEST_MS_MAX);

  test("answers unchanged until the text or its problems change", async () => {
    const root = folder({ "a.pike": WRONG });
    const uri = pathToUri(join(root, "a.pike"));
    const server = await start(root, PULLS);
    server.open(uri, WRONG);
    await poll(async () => codes(await items(server, uri)).includes("undefined-identifier") || null);
    const { resultId } = await ask(server, uri);
    const again = await ask(server, uri, resultId);
    expect(again).toEqual({ kind: "unchanged", resultId: resultId! });
    const before = refreshes(server);
    await Bun.sleep(300);
    expect(refreshes(server), "an answer must not lead to a refresh, which leads to a pull").toBe(before);

    // Another severity, the same text and the same dependencies.
    void server.client.sendNotification("workspace/didChangeConfiguration", {
      settings: { pike: { languageServer: { diagnosticSeverity: { "undefined-identifier": "hint" } } } },
    });
    await poll(() => refreshes(server) > before || null);
    const other = await ask(server, uri, resultId);
    expect(other.kind === "full" && other.items.map(({ severity }) => severity)).toEqual([4]);
  }, TEST_MS_MAX);

  test("shows a syntax error of an edit without waiting for Pike", async () => {
    const root = folder({ "a.pike": RIGHT });
    const uri = pathToUri(join(root, "a.pike"));
    // The compile begins five seconds after the edit.
    const server = await start(root, PULLS, { diagnosticDebounceMs: 5_000 });
    server.open(uri, RIGHT);
    void change(server, uri, 2, "int main() { return (; }\n");
    const startedAt = performance.now();
    expect(codes(await items(server, uri))).toContain("syntax-error");
    expect(performance.now() - startedAt).toBeLessThan(4_000);
  }, TEST_MS_MAX);

  test("follows the file it inherits, open or on disk", async () => {
    const base = "int size(string name) { return sizeof(name); }\n";
    const other = "int size(string name, int unit) { return sizeof(name) * unit; }\n";
    const sub = 'inherit "base.pike";\nint twice(string name) {\n  return 2 * size(name);\n}\n';
    const root = folder({ "base.pike": base, "sub.pike": sub });
    const [baseUri, subUri] = ["base.pike", "sub.pike"].map((name) => pathToUri(join(root, name)));
    const server = await start(root, PULLS);
    server.open(subUri, sub);
    server.open(baseUri, base);
    const ofSub = (): Promise<Diagnostic[]> => items(server, subUri);
    await ofSub();
    await Bun.sleep(500);
    expect(await ofSub()).toEqual([]);
    const before = refreshes(server);
    void change(server, baseUri, 2, other);
    // pike: sub.pike:3:Too few arguments to size (got 1).
    await poll(() => refreshes(server) > before || null);
    const found = await poll(async () => { const now = await ofSub(); return now.length > 0 ? now : null; });
    expect(found.map(({ range }) => range.start.line)).toEqual([2]);
    void change(server, baseUri, 3, base);
    await poll(async () => (await ofSub()).length === 0 || null);
  }, TEST_MS_MAX);

  test("that is closed is not answered as if it had no problems", async () => {
    const server = await start(folder({}), PULLS);
    const failure = await ask(server, "file:///nowhere/a.pike").then(() => null, (error: { code: number; data: unknown }) => error);
    expect(failure).toMatchObject({ code: -32802, data: { retriggerRequest: false } });
  }, TEST_MS_MAX);
});

test("opened again, a file is pushed until it is pulled again", async () => {
  const text = "int main() { return (; }\n";
  const root = folder({ "a.pike": text });
  const uri = pathToUri(join(root, "a.pike"));
  const server = await start(root, PULLS, { diagnosticMode: "off" });
  server.open(uri, text);
  expect(codes(await items(server, uri))).toContain("syntax-error");
  void server.client.sendNotification("textDocument/didClose", { textDocument: { uri } });
  server.open(uri, text, 1);
  await poll(() => codes(pushed(server, uri)).includes("syntax-error") || null);
  rmSync(root, { recursive: true, force: true });
}, TEST_MS_MAX);

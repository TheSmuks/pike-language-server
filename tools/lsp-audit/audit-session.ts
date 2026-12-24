/**
 * A server with a whole workspace open, for sweeps that ask it about every name.
 *
 * In process for the test gate, which has no build; over stdio for a script
 * that measures one build against another.
 */

import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createClient } from "./lsp-stdio.mjs";
import { pikeFiles } from "./definition-judge";
import { createTestServer } from "../../tests/lsp/helpers";
import { decodeSource } from "../../server/src/util/sourceDecoder";

export interface Position { line: number; character: number }
export interface Range { start: Position; end: Position }
export interface Location { uri: string; range: Range }

export interface AuditSession {
  /** Text of every open file, by path relative to the root. */
  texts: ReadonlyMap<string, string>;
  uriOf(file: string): string;
  /** The file a location is in, relative to the root; null outside it. */
  fileOf(uri: string): string | null;
  request(method: string, file: string, params?: object): Promise<unknown>;
  close(): Promise<void>;
}

interface Transport {
  request(method: string, params: object): Promise<unknown>;
  open(uri: string, text: string): void;
  close(): Promise<void>;
}

const REQUEST_TIMEOUT_MS = 120_000;

/** Index everything, compile nothing, and never drop a table under pressure. */
const INITIALIZATION_OPTIONS = { indexingMode: "full", diagnosticMode: "off", memoryBudgetMb: 4096 };

async function inProcess(rootUri: string): Promise<Transport> {
  const server = await createTestServer({ rootUri, initializationOptions: INITIALIZATION_OPTIONS });
  return {
    request: (method, params) => server.client.sendRequest(method, params),
    open: (uri, text) => { server.openDoc(uri, text); },
    close: () => server.teardown(),
  };
}

async function builtServer(rootUri: string, serverPath: string): Promise<Transport> {
  const cache = mkdtempSync(join(tmpdir(), "pike-audit-cache-"));
  const server = spawn("node", ["--max-old-space-size=4096", serverPath, "--stdio"], {
    env: { ...process.env, XDG_CACHE_HOME: cache }, stdio: ["pipe", "pipe", "ignore"],
  });
  const client = createClient(server, { timeoutMs: REQUEST_TIMEOUT_MS });
  await client.request("initialize", {
    processId: process.pid, rootUri, capabilities: {}, initializationOptions: INITIALIZATION_OPTIONS,
  });
  client.notify("initialized", {});
  return {
    request: (method, params) => client.request(method, params),
    open: (uri, text) =>
      client.notify("textDocument/didOpen", { textDocument: { uri, languageId: "pike", version: 1, text } }),
    close: async () => {
      const exited = new Promise(done => server.once("exit", done));
      server.kill();
      await exited;
      rmSync(cache, { recursive: true, force: true });
    },
  };
}

/** Open every Pike file under `root`, in `serverPath` when given, else in process. */
export async function openSession(root: string, serverPath?: string): Promise<AuditSession> {
  const rootUri = pathToFileURL(root).href;
  const transport = serverPath ? await builtServer(rootUri, serverPath) : await inProcess(rootUri);
  const texts = new Map<string, string>();
  const uriOf = (file: string): string => pathToFileURL(join(root, file)).href;
  for (const path of pikeFiles(root)) {
    if (path.endsWith(".h")) continue;
    const file = relative(root, path);
    texts.set(file, decodeSource(readFileSync(path)).text);
    transport.open(uriOf(file), texts.get(file) ?? "");
  }
  const session: AuditSession = {
    texts,
    uriOf,
    fileOf: (uri) => {
      const file = relative(root, fileURLToPath(uri));
      return file.startsWith("..") ? null : file;
    },
    request: (method, file, params = {}) =>
      transport.request(method, { textDocument: { uri: uriOf(file) }, ...params }),
    close: () => transport.close(),
  };
  // Answered from the file's own table, so afterwards every file has had one.
  for (const file of texts.keys()) await session.request("textDocument/documentSymbol", file);
  return session;
}

/** `--name value` from the command line. */
export function flag(name: string): string | undefined {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : undefined;
}

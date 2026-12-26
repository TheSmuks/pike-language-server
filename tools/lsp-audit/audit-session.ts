/**
 * A server on a workspace, for sweeps that ask it about every name.
 *
 * What a server answers can depend on what it has read, so a sweep asks in
 * three states:
 * - `open`: every file is open and indexed;
 * - `first`: one file is open, in the default mode, and there is no cache;
 * - `later`: one file is open, and an earlier session left its cache.
 *
 * In process for the test gate, which has no build; over stdio for a script
 * that measures one build against another.
 */

import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { InitializeResult } from "vscode-languageserver-protocol";
import { createClient } from "./lsp-stdio.mjs";
import { pikeFiles } from "./definition-judge";
import { asWorkspaceFolder, createTestServer } from "../../tests/lsp/helpers";
import { getCachePath } from "../../server/src/features/cachePaths";
import { decodeSource } from "../../server/src/util/sourceDecoder";

export interface Position { line: number; character: number }
export interface Range { start: Position; end: Position }
export interface Location { uri: string; range: Range }

export const SERVER_STATES = ["open", "first", "later"] as const;
export type ServerState = typeof SERVER_STATES[number];

/** The Pike files of a workspace, headers included. */
export interface Workspace {
  root: string;
  /** What the client opens: the folders of `foldersIn`. */
  folders: readonly string[];
  /** Text by path relative to the root, each file once and by its real name. */
  texts: ReadonlyMap<string, string>;
  /** As the client names it: through a link, when only that leads from a folder of the workspace to the file. */
  uriOf(file: string): string;
  /** The file a location is in, relative to the root; null outside it. */
  fileOf(uri: string): string | null;
}

export interface AuditSession extends Workspace {
  request(method: string, file: string, params?: object): Promise<unknown>;
  /** What an editor asks before it renames files, and what the server says to the user meanwhile. Null when it does not offer to be asked. */
  willRename(renames: ReadonlyArray<readonly [from: string, to: string]>): Promise<{ edit: unknown; messages: string[] } | null>;
  close(): Promise<void>;
}

interface Transport {
  request(method: string, params: object): Promise<unknown>;
  /** The texts of `window/showMessage` so far. */
  messages: string[];
  willRename: boolean;
  open(uri: string, text: string): void;
  close(): Promise<void>;
}

const REQUEST_TIMEOUT_MS = 120_000;

/** Index everything, compile nothing, and never drop a table under pressure. */
const ALL_OPEN = { indexingMode: "full", diagnosticMode: "off", memoryBudgetMb: 4096 };
/** What a user gets, without the diagnostics no sweep reads. */
const ONE_OPEN = { diagnosticMode: "off" };

/**
 * The folders of the `*.code-workspace` file in a directory, as VS Code reads
 * it, or the directory itself when it has none.
 */
export function foldersIn(root: string): string[] {
  const file = readdirSync(root).find(name => name.endsWith(".code-workspace"));
  if (file === undefined) return [root];
  const { folders } = JSON.parse(readFileSync(join(root, file), "utf8")) as { folders: { path: string }[] };
  if (folders.length === 0) throw new Error(`${file} has no folder`);
  return folders.map(({ path }) => join(root, path));
}

/** The links to folders below a directory, with where each leads. */
function linkedFolders(root: string): Array<{ link: string; real: string }> {
  return readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isSymbolicLink())
    .map(({ parentPath, name }) => ({ link: join(parentPath, name), real: realpathSync(join(parentPath, name)) }));
}

export function readWorkspace(root: string): Workspace {
  const realRoot = realpathSync(root);
  const nameOf = (path: string): string => relative(realRoot, existsSync(path) ? realpathSync(path) : path);
  const texts = new Map(pikeFiles(root).map(path => [nameOf(path), decodeSource(readFileSync(path)).text]));
  const folders = foldersIn(root);
  const links = linkedFolders(root);
  const asClientNames = (file: string): string => {
    const path = join(root, file);
    if (folders.some(folder => path.startsWith(`${folder}/`))) return path;
    const real = join(realRoot, file);
    const through = links.find(({ link, real: to }) => real.startsWith(`${to}/`) &&
      folders.some(folder => folder === link || dirname(link).startsWith(folder)));
    return through ? join(through.link, relative(through.real, real)) : path;
  };
  return {
    root,
    folders,
    texts,
    uriOf: file => pathToFileURL(asClientNames(file)).href,
    fileOf: (uri) => {
      const file = nameOf(fileURLToPath(uri));
      return file.startsWith("..") ? null : file;
    },
  };
}

/** All that a sweep's client does beyond answering requests. */
const CAPABILITIES = { workspace: { fileOperations: { willRename: true, didRename: true } } };

/** What `initialize` says of the folders: `rootUri` alone, as ever, or the list. */
type ClientFolders = { rootUri: string } | { workspaceFolders: string[] };

async function inProcess(client: ClientFolders, initializationOptions: object): Promise<Transport> {
  const server = await createTestServer({ ...client, capabilities: CAPABILITIES, initializationOptions: { ...initializationOptions } });
  const messages: string[] = [];
  server.client.onNotification("window/showMessage", ({ message }: { message: string }) => { messages.push(message); });
  return {
    messages,
    willRename: server.capabilities.workspace?.fileOperations?.willRename !== undefined,
    request: (method, params) => server.client.sendRequest(method, params),
    open: (uri, text) => { server.openDoc(uri, text); },
    close: async () => {
      // The shutdown writes the cache, and the teardown does not wait for a slow one.
      await server.client.sendRequest("shutdown");
      await server.teardown();
    },
  };
}

async function builtServer(folders: ClientFolders, initializationOptions: object, serverPath: string): Promise<Transport> {
  const server = spawn("node", ["--max-old-space-size=4096", serverPath, "--stdio"], {
    env: process.env, stdio: ["pipe", "pipe", "ignore"],
  });
  const { rootUri, workspaceFolders } = { rootUri: null, workspaceFolders: undefined, ...folders };
  const messages: string[] = [];
  const client = createClient(server, {
    timeoutMs: REQUEST_TIMEOUT_MS,
    onNotification: ({ method, params }) => { if (method === "window/showMessage") messages.push(params.message); },
  });
  const { capabilities } = await client.request("initialize", {
    processId: process.pid, rootUri, capabilities: CAPABILITIES, initializationOptions,
    workspaceFolders: workspaceFolders?.map(asWorkspaceFolder) ?? null,
  }) as InitializeResult;
  client.notify("initialized", {});
  return {
    messages,
    willRename: capabilities.workspace?.fileOperations?.willRename !== undefined,
    request: (method, params) => client.request(method, params),
    open: (uri, text) =>
      client.notify("textDocument/didOpen", { textDocument: { uri, languageId: "pike", version: 1, text } }),
    close: async () => {
      const exited = new Promise(done => server.once("exit", done));
      // The shutdown writes the cache.
      await client.request("shutdown", {});
      server.kill();
      await exited;
    },
  };
}

/**
 * A server with one file open, or with every one when none is named, or none
 * for `null`. It starts from the cache that is there: see `withState`.
 */
export async function openSession(workspace: Workspace, options: { serverPath?: string; file?: string | null } = {}): Promise<AuditSession> {
  const { serverPath, file } = options;
  const folders = workspace.folders.length > 1
    ? { workspaceFolders: [...workspace.folders] } : { rootUri: pathToFileURL(workspace.folders[0]).href };
  const initialization = file === undefined ? ALL_OPEN : ONE_OPEN;
  const transport = serverPath
    ? await builtServer(folders, initialization, serverPath) : await inProcess(folders, initialization);
  const session: AuditSession = {
    ...workspace,
    request: (method, asked, params = {}) =>
      transport.request(method, { textDocument: { uri: workspace.uriOf(asked) }, ...params }),
    willRename: async (renames) => {
      if (!transport.willRename) return null;
      const before = transport.messages.length;
      const files = renames.map(([from, to]) => ({ oldUri: workspace.uriOf(from), newUri: workspace.uriOf(to) }));
      const edit = await transport.request("workspace/willRenameFiles", { files });
      return { edit, messages: transport.messages.slice(before) };
    },
    close: () => transport.close(),
  };
  const opened = file === undefined ? [...workspace.texts.keys()] : file === null ? [] : [file];
  for (const each of opened) transport.open(workspace.uriOf(each), workspace.texts.get(each) ?? "");
  // Answered from the file's own table, so afterwards every file has had one.
  for (const each of opened) await session.request("textDocument/documentSymbol", each);
  return session;
}

/**
 * Sessions in one state. Each `open` starts a server that knows nothing the
 * one before it learnt: the cache is put back first. One at a time for a
 * workspace, since they share its cache.
 */
export interface StateSessions {
  open(file: string | null): Promise<AuditSession>;
  dispose(): Promise<void>;
}

export async function sessionsIn(
  state: ServerState, workspace: Workspace, serverPath?: string,
): Promise<StateSessions> {
  const cache = getCachePath(workspace.folders);
  const clear = (): void => rmSync(cache, { recursive: true, force: true });
  clear();
  if (state === "open") {
    const session = await openSession(workspace, { serverPath });
    // Shared by every question, so only the last one closes it.
    const shared = { ...session, close: async () => {} };
    return { open: async () => shared, dispose: async () => { await session.close(); clear(); } };
  }
  if (state === "first") {
    return { open: async (file) => { clear(); return await openSession(workspace, { serverPath, file }); }, dispose: async () => clear() };
  }
  await (await openSession(workspace, { serverPath })).close();
  if (!existsSync(cache)) throw new Error(`the earlier session left no cache for ${workspace.root}`);
  const kept = mkdtempSync(join(tmpdir(), "pike-audit-cache-"));
  cpSync(cache, kept, { recursive: true });
  return {
    open: async (file) => {
      clear();
      cpSync(kept, cache, { recursive: true });
      return await openSession(workspace, { serverPath, file });
    },
    dispose: async () => { clear(); rmSync(kept, { recursive: true, force: true }); },
  };
}

/** Run `task` on every item, `workers` at a time. */
export async function inParallel<T>(items: readonly T[], workers: number, task: (item: T, worker: number) => Promise<void>): Promise<void> {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(workers, items.length) }, async (_, worker) => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await task(item, worker);
  }));
}

/** A script's servers keep their caches out of the user's. */
export function useOwnCache(): void {
  process.env.XDG_CACHE_HOME = mkdtempSync(join(tmpdir(), "pike-audit-home-"));
  process.once("exit", () => rmSync(process.env.XDG_CACHE_HOME ?? "", { recursive: true, force: true }));
}

/** `--name value` from the command line. */
export function flag(name: string): string | undefined {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : undefined;
}

/**
 * A server process and a client that says exactly what the test tells it to.
 *
 * `createTestServer` runs the server in-process and announces a fixed set of
 * capabilities. These tests are about the announcement itself, so the initialize
 * parameters are the caller's, the transport is a real pipe, and everything the
 * server sends without being asked is kept: what it asked of a client that never
 * said it could answer is a finding too.
 */

import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  StreamMessageReader, StreamMessageWriter, createMessageConnection, type MessageConnection,
} from "vscode-jsonrpc/node";
import type { InitializeParams, InitializeResult } from "vscode-languageserver-protocol";

const MAIN = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "server", "src", "main.ts");
const STOP_MS_MAX = 5_000;

export interface Message { method: string; params: any }

export interface StdioServerOptions {
  /** Sent as is, over a client that has no folder and announces nothing. */
  initialize?: Partial<InitializeParams>;
  /** Answers to requests of the server. Any other request gets `null`. */
  answers?: Record<string, (params: any) => unknown>;
  /** Default: a cache of its own, so no answer comes from another run. */
  cacheHome?: string;
  /** Another server than this repository's sources: the program and its arguments. */
  command?: string[];
}

export interface StdioServer {
  client: MessageConnection;
  pid: number;
  result: InitializeResult;
  notifications: Message[];
  /** What the server asked the client. */
  requests: Message[];
  open(uri: string, text: string, version?: number): void;
  /** The first notification or request that matches, also one that has arrived already. */
  message(matches: (message: Message) => boolean, timeoutMs?: number): Promise<Message>;
  stop(): Promise<void>;
  /** For a server that does not answer any more. */
  kill(): Promise<void>;
}

export async function startStdioServer(options: StdioServerOptions = {}): Promise<StdioServer> {
  const cacheHome = options.cacheHome ?? mkdtempSync(join(tmpdir(), "stdio-cache-"));
  const [program, ...programArguments] = options.command ?? ["bun", MAIN, "--stdio"];
  const child = spawn(program, programArguments, {
    stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, XDG_CACHE_HOME: cacheHome },
  });
  const exited = new Promise<void>((done) => { child.once("exit", () => done()); });
  const client = createMessageConnection(new StreamMessageReader(child.stdout), new StreamMessageWriter(child.stdin));
  const notifications: Message[] = [];
  const requests: Message[] = [];
  client.onNotification((method, params) => { notifications.push({ method, params }); });
  client.onRequest((method, params) => {
    requests.push({ method, params });
    return options.answers?.[method]?.(params) ?? null;
  });
  client.listen();
  const result = await Promise.race([
    client.sendRequest<InitializeResult>("initialize", { processId: null, rootUri: null, capabilities: {}, ...options.initialize }),
    exited.then(() => { throw new Error("The server ended before it was initialized"); }),
  ]);
  await client.sendNotification("initialized", {});
  return {
    client, pid: child.pid!, result, notifications, requests,
    open: (uri, text, version = 1) => {
      void client.sendNotification("textDocument/didOpen", { textDocument: { uri, languageId: "pike", version, text } });
    },
    message: (matches, timeoutMs = 15_000) => poll(() => [...notifications, ...requests].find(matches), timeoutMs),
    kill: async () => {
      child.kill("SIGKILL");
      await exited;
      client.dispose();
    },
    stop: async () => {
      const timer = setTimeout(() => child.kill("SIGKILL"), STOP_MS_MAX);
      await client.sendRequest("shutdown").catch(() => {});
      await client.sendNotification("exit").catch(() => {});
      await exited;
      clearTimeout(timer);
      client.dispose();
    },
  };
}

/** Ask until there is an answer. Throws when there is none in time. */
export async function poll<T>(ask: () => T | undefined | null | Promise<T | undefined | null>, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const answer = await ask();
    if (answer !== undefined && answer !== null) return answer;
    if (Date.now() >= deadline) throw new Error(`no answer in ${timeoutMs} ms`);
    await new Promise((next) => setTimeout(next, 20));
  }
}

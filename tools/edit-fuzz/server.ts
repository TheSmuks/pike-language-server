/**
 * A fresh server process and what it did wrong.
 *
 * Its own process, because the point is to see it die, and its own index cache
 * and scratch folder, removed with it.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createClient, type ResponseFailure, type StdioClient } from "../lsp-audit/lsp-stdio.mjs";

export interface ServerOptions {
  /** The command that starts the server. */
  command: string[];
  /** Folder the client opens. */
  root: string;
  /** Folder for the server's index cache. */
  scratch: string;
  /** How long one answer may take. */
  answerMsMax: number;
  /** Logged errors that change no answer, so that the run may go on after them. */
  isHarmless?: (failure: Failure) => boolean;
}

export type FailureKind = "exit" | "internal-error" | "logged-error" | "timeout" | "stale-answer";
export interface Failure {
  kind: FailureKind;
  /** The request, or where the log says it happened. */
  where: string;
  detail: string;
}

/** A broken invariant. Thrown, so that a run ends at the first one. */
export class InvariantBroken extends Error {
  constructor(readonly failure: Failure) { super(`${failure.kind} in ${failure.where}: ${failure.detail}`); }
}

const SOURCE_SERVER = resolve(import.meta.dir, "..", "..", "server", "src", "main.ts");
export const FROM_SOURCE = [process.execPath, SOURCE_SERVER, "--stdio"];

const INTERNAL_ERROR = -32603;
const EXIT_MS_MAX = 10_000;
/** Diagnostics soon after an edit: waiting half a second for each run adds up. */
const INITIALIZATION_OPTIONS = { diagnosticDebounceMs: 50, logPathRedactionEnabled: false };
const FATAL_OUTPUT = /unhandledRejection|uncaughtException|AssertionError|Assertion failed/;

/** Where it was logged and what it says, without what differs per file, so that one defect has one name. */
function nameOfLogged([context, message = ""]: string[]): string {
  const what = message.trim().split("\n")[0].replace(/["(].*/, "").trim();
  return `${context.replace(/\(?file:[^\s)]*\)?/, "").trim()} ${what}`;
}

export class FuzzServer {
  readonly diagnostics = new Map<string, unknown[]>();
  /** When diagnostics last arrived, for waiting until they stop. */
  publishedAt = performance.now();
  /** The slowest answer per method, in milliseconds. */
  readonly slowest = new Map<string, number>();
  private broken: Failure | null = null;
  private stopping = false;
  private stderr = "";
  private readonly exited: Promise<string>;

  private constructor(
    private readonly process: ChildProcess, private readonly client: StdioClient, private readonly directory: string,
    private readonly answerMsMax: number, private readonly isHarmless: (failure: Failure) => boolean,
  ) {
    this.exited = new Promise(done => {
      process.once("error", error => done(error.message));
      process.once("exit", (code, signal) => done(signal ?? `code ${code}`));
    });
    process.stdin?.on("error", () => {}); // The exit says more.
    process.stderr?.on("data", chunk => {
      this.stderr = (this.stderr + chunk).slice(-4000);
      if (FATAL_OUTPUT.test(this.stderr)) this.note({ kind: "logged-error", where: "stderr", detail: this.stderr });
    });
    void this.exited.then(how => {
      if (!this.stopping) this.note({ kind: "exit", where: "process", detail: `${how}\n${this.stderr}` });
    });
  }

  static async start({ command, root, scratch, answerMsMax, isHarmless = () => false }: ServerOptions): Promise<FuzzServer> {
    mkdirSync(scratch, { recursive: true });
    const directory = mkdtempSync(join(scratch, "server-"));
    const process_ = spawn(command[0], command.slice(1), {
      env: { ...process.env, XDG_CACHE_HOME: directory }, stdio: ["pipe", "pipe", "pipe"],
    });
    const client = createClient(process_, {
      timeoutMs: answerMsMax,
      onNotification: ({ method, params }) => server.onNotification(method, params),
    });
    const server = new FuzzServer(process_, client, directory, answerMsMax, isHarmless);
    const rootUri = pathToFileURL(root).href;
    await server.ask("initialize", {
      processId: process.pid, rootUri, workspaceFolders: [{ uri: rootUri, name: "fuzz" }],
      capabilities: { textDocument: { publishDiagnostics: {} } }, initializationOptions: INITIALIZATION_OPTIONS,
    });
    server.notify("initialized", {});
    return server;
  }

  private note(failure: Failure): void {
    if (failure.kind === "logged-error" && this.isHarmless(failure)) return;
    this.broken ??= failure;
  }

  /** Throw what went wrong outside a request, if anything did. */
  check(): void { if (this.broken) throw new InvariantBroken(this.broken); }

  private onNotification(method: string, params: any): void {
    if (method === "textDocument/publishDiagnostics") {
      this.diagnostics.set(params.uri, params.diagnostics);
      this.publishedAt = performance.now();
    } else if (method === "pike/log") {
      const text = params.lines.join("\n");
      if (params.level !== "ERROR" && !FATAL_OUTPUT.test(text)) return;
      this.note({ kind: "logged-error", where: nameOfLogged(params.lines), detail: text });
    }
  }

  notify(method: string, params: unknown): void { this.client.notify(method, params); }

  /** The answer. A refusal the protocol allows, such as ContentModified, answers its code. */
  async ask(method: string, params: unknown): Promise<any> {
    this.check();
    const askedAt = performance.now();
    const died = this.exited.then(() => { this.check(); throw new Error("the server is stopped"); });
    try {
      return await Promise.race([this.client.request(method, params), died]);
    } catch (error) {
      if (error instanceof InvariantBroken) throw error;
      const { code, message } = error as ResponseFailure;
      if (code === undefined) {
        throw new InvariantBroken({ kind: "timeout", where: method, detail: `no answer in ${this.answerMsMax} ms` });
      }
      if (code === INTERNAL_ERROR) throw new InvariantBroken({ kind: "internal-error", where: method, detail: message });
      return { refused: code };
    } finally {
      this.slowest.set(method, Math.max(this.slowest.get(method) ?? 0, performance.now() - askedAt));
    }
  }

  /** Shut down as an editor does. A server that does not end is a failure too. */
  async stop(): Promise<void> {
    this.stopping = true;
    try {
      if (this.broken?.kind === "exit") return;
      await this.ask("shutdown", null).catch(() => {});
      this.notify("exit", undefined);
      const isOver = await Promise.race([this.exited, Bun.sleep(EXIT_MS_MAX).then(() => null)]);
      if (isOver === null) {
        throw new InvariantBroken({ kind: "timeout", where: "exit", detail: `still running ${EXIT_MS_MAX} ms after exit` });
      }
    } finally {
      this.process.kill("SIGKILL");
      await this.exited;
      rmSync(this.directory, { recursive: true, force: true });
    }
  }
}

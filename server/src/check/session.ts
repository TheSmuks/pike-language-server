/**
 * An editor without a window: the language server and a client in one process.
 *
 * The client opens a file, waits until the server has nothing left to do for
 * it, and keeps what was published. So a check has the editor's diagnostics,
 * and no path of its own to them (ADR 0060).
 */

import { readFileSync, rmSync, statSync } from "node:fs";
import { PassThrough } from "node:stream";
import {
  createMessageConnection, StreamMessageReader, StreamMessageWriter, type MessageConnection,
} from "vscode-jsonrpc/node";
import {
  createConnection, DiagnosticSeverity, ProposedFeatures,
  type Connection, type Diagnostic, type InitializeParams, type PublishDiagnosticsParams,
} from "vscode-languageserver/node";
import { createPikeServer, type PikeServer } from "../server";
import { initParser } from "../parser";
import { leaveIndexCacheAlone } from "../features/cachePaths";
import { resetEmbeddedPikeRuntime } from "../features/pikeWorkerPaths";
import type { CompilerOutcome } from "../features/diagnosticTypes";
import type { Settings } from "../settings";
import { decodeSource } from "../util/sourceDecoder";
import { pathToUri } from "../util/uri";
import { CannotCheck } from "./options";

export interface CheckedFile {
  /** Absolute. */
  path: string;
  uri: string;
  diagnostics: Diagnostic[];
  /** Why the diagnostics do not say all there is. Absent when the compiler has answered. */
  notChecked?: { reason: string; isRoxen: boolean };
}

/** Opening a file asks Pike for its documentation, then for its mistakes; the server's own work is the rest. */
const COMPILES_PER_FILE_MAX = 3;

/** Lines of `pike/log` that say a part of the server failed. Those of the worker reach the compile's outcome. */
const INTERNAL_FAILURE = /^\[(?:parse|diagnostics|index|system)\] /;

const asked = "pike/check/reached";

export class CheckSession {
  pikeVersion = "";
  /** Published last about that file. */
  private published: Diagnostic[] | null = null;
  /** The file that is open. */
  private uri = "";
  /** What went wrong in the server since that file was opened. */
  private failure: string | null = null;
  private readonly settingProblems: string[] = [];

  private constructor(
    private readonly server: PikeServer,
    private readonly client: MessageConnection,
    private readonly settings: Settings,
    private readonly initialize: InitializeParams,
  ) {
    client.onNotification("textDocument/publishDiagnostics", (params: PublishDiagnosticsParams) => {
      if (params.uri === this.uri) this.published = params.diagnostics;
    });
    client.onNotification("window/logMessage", ({ message }: { message: string }) => {
      if (message.startsWith("Pike settings: ") && this.settingProblems.length < 20) this.settingProblems.push(message);
    });
    client.onNotification("pike/log", ({ level, lines }: { level: string; lines: string[] }) => {
      if (level === "ERROR" && INTERNAL_FAILURE.test(lines[0])) this.failure ??= lines.slice(0, 2).join(" ").replace(/\s+/g, " ");
    });
  }

  /** Apart from start(), so that a start that fails or is interrupted can be stopped. */
  static create(root: string, settings: Settings, isTrusted: boolean): CheckSession {
    leaveIndexCacheAlone();
    const toServer = new PassThrough();
    const toClient = new PassThrough();
    // As readers and writers: for a stream the library ends this process when it closes.
    const connection: Connection = createConnection(
      ProposedFeatures.all, new StreamMessageReader(toServer), new StreamMessageWriter(toClient));
    const server = createPikeServer(connection);
    connection.onRequest(asked, () => null);
    connection.listen();
    const client = createMessageConnection(new StreamMessageReader(toClient), new StreamMessageWriter(toServer));
    client.listen();
    return new CheckSession(server, client, settings, initializeParams(root, settings, isTrusted));
  }

  /** Start the server and Pike. */
  async start(): Promise<void> {
    await this.client.sendRequest("initialize", this.initialize);
    await this.client.sendNotification("initialized", {});
    await this.serverIsHere();
    await this.server.context.settings.update;
    await initParser();
    if (this.settingProblems.length > 0) throw new CannotCheck(this.settingProblems.join("\n"));
    await this.startPike();
  }

  private async startPike(): Promise<void> {
    try {
      this.pikeVersion = (await this.server.worker.ping()).pike_version;
    } catch (error) {
      throw new CannotCheck(`Pike does not start (${this.settings.pikeBinaryPath}): ${(error as Error).message}. `
        + "Install Pike, or name its program in PIKE_BINARY or the setting pike.languageServer.path.");
    }
  }

  async check(path: string): Promise<CheckedFile> {
    const uri = pathToUri(path);
    const file: CheckedFile = { path, uri, diagnostics: [] };
    let text: string;
    try {
      const { size } = statSync(path);
      const sizeMax = this.settings.indexMaxFileSizeBytes;
      if (size > sizeMax) return notChecked(file, `${size} bytes, over the limit of ${sizeMax} (pike.languageServer.indexing.maxFileSizeBytes)`);
      const source = decodeSource(readFileSync(path));
      if (source.declaredButUnsupported) return notChecked(file, `#charset ${source.declaredButUnsupported} is not supported`);
      text = source.text;
    } catch (error) {
      return notChecked(file, (error as Error).message);
    }
    this.uri = uri;
    this.failure = null;
    await this.client.sendNotification("textDocument/didOpen", { textDocument: { uri, languageId: "pike", version: 1, text } });
    const outcome = await this.outcomeInTime(uri);
    await this.serverIsHere();
    const diagnostics = this.takePublished();
    this.uri = "";
    await this.client.sendNotification("textDocument/didClose", { textDocument: { uri } });
    if (this.failure !== null && outcome.kind !== "failed") return notChecked(file, `the server failed: ${this.failure}`);
    if (diagnostics === null) return notChecked(file, "the server published nothing");
    return withOutcome({ ...file, diagnostics }, outcome);
  }

  private takePublished(): Diagnostic[] | null {
    const taken = this.published;
    this.published = null;
    return taken;
  }

  /** Everything the server does after a file was opened, up to its last word about it. */
  private async outcomeOf(uri: string): Promise<CompilerOutcome> {
    const { context, diagnosticManager } = this.server;
    await this.serverIsHere();
    await context.editsInFlight.get(uri);
    // Which names are deprecated is in the files it depends on. The editor marks them when it has read those.
    await context.dependenciesInFlight.get(uri);
    await diagnosticManager.onDidSave(uri);
    return diagnosticManager.compilerOutcome(uri) ?? { kind: "failed", reason: "Pike was not asked" };
  }

  private async outcomeInTime(uri: string): Promise<CompilerOutcome> {
    const limitMs = COMPILES_PER_FILE_MAX * this.settings.workerRequestTimeoutMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<CompilerOutcome>((done) => {
      timer = setTimeout(done, limitMs, { kind: "failed", reason: `the server was not done after ${limitMs} ms` });
    });
    try {
      return await Promise.race([this.outcomeOf(uri), late]);
    } catch (error) {
      return { kind: "failed", reason: (error as Error).message };
    } finally {
      clearTimeout(timer);
    }
  }

  /** Both pipes keep their order: with this answer, all that was sent before it has arrived, each way. */
  private async serverIsHere(): Promise<void> {
    await this.client.sendRequest(asked);
  }

  /** End Pike. Not through `shutdown` and `exit`, which save the index and end this process with a status of their own. */
  stop(): void {
    this.server.diagnosticManager.dispose();
    this.server.worker.stop();
    const runtime = resetEmbeddedPikeRuntime();
    if (runtime !== undefined) rmSync(runtime, { recursive: true, force: true });
  }
}

function notChecked(file: CheckedFile, reason: string): CheckedFile {
  return { ...file, notChecked: { reason, isRoxen: false } };
}

function withOutcome(file: CheckedFile, outcome: CompilerOutcome): CheckedFile {
  switch (outcome.kind) {
    case "failed": return notChecked(file, outcome.reason);
    case "roxen": return { ...file, notChecked: { reason: "Roxen code, which Pike cannot compile outside a running Roxen (--allow-roxen accepts that)", isRoxen: true } };
    case "compiled": return outcome.truncated && !file.diagnostics.some(({ severity }) => severity === DiagnosticSeverity.Error)
      ? notChecked(file, "Pike stopped at its limit of errors, and none of those it printed is an error here")
      : file;
  }
}

/** What VS Code says about diagnostics, so that they come with all they have. */
// `isTrusted` is passed on: the gate stays closed unless the user has opened it.
function initializeParams(root: string, settings: Settings, isTrusted: boolean): InitializeParams {
  const rootUri = pathToUri(root);
  return {
    // Null: the library would watch that process, and end this one with it.
    processId: null,
    rootUri,
    workspaceFolders: [{ uri: rootUri, name: "check" }],
    capabilities: {
      textDocument: {
        publishDiagnostics: { relatedInformation: true, codeDescriptionSupport: true, tagSupport: { valueSet: [1, 2] } },
      },
    },
    initializationOptions: { ...settings, trust: isTrusted ? "full" : "syntaxOnly" },
  };
}

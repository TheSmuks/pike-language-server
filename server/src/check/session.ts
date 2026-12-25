/**
 * An editor without a window: the language server and a client in one process.
 *
 * The client opens a file, waits until the server has nothing left to do for
 * it, and keeps what was published. So a check has the editor's diagnostics,
 * and no path of its own to them (ADR 0060).
 */

import { rmSync } from "node:fs";
import { PassThrough } from "node:stream";
import {
  createMessageConnection, StreamMessageReader, StreamMessageWriter, type MessageConnection,
} from "vscode-jsonrpc/node";
import {
  createConnection, DiagnosticSeverity, ProposedFeatures,
  type Connection, type Diagnostic, type InitializeParams, type PublishDiagnosticsClientCapabilities, type PublishDiagnosticsParams,
} from "vscode-languageserver/node";
import { createPikeServer, type PikeServer } from "../server";
import { initParser } from "../parser";
import { leaveIndexCacheAlone } from "../features/cachePaths";
import { resetEmbeddedPikeRuntime } from "../features/pikeWorkerPaths";
import type { CompilerOutcome } from "../features/diagnosticTypes";
import type { Settings } from "../settings";
import { decodeSource } from "../util/sourceDecoder";
import { normalizeUri, pathToUri, uriToPath } from "../util/uri";
import { COMPILES_PER_FILE_MAX } from "./jobProtocol";
import type { NotChecked } from "./notChecked";
import { CannotCheck } from "./options";
import { readRegularFile, TooLarge } from "./regularFile";

export interface CheckedFile {
  /** Absolute. */
  path: string;
  uri: string;
  /** As the editor has them: at most `maxNumberOfProblems`, with a notice when there are more. */
  diagnostics: Diagnostic[];
  /** The severity of each that was found, also of those that the list leaves out. */
  found: DiagnosticSeverity[];
  /** Why the diagnostics do not say all there is. Absent when the compiler has looked at the whole file. */
  notChecked?: Omit<NotChecked, "path">;
  /** The files its diagnostics depend on, itself included, where links lead. Null when there are more than the limit. Itself only, when it has none. */
  uses: string[] | null;
}

export interface SessionOptions {
  /** The workspace folders an editor would have open. Absolute. */
  folders: readonly string[];
  settings: Settings;
  /** Without it Pike is not started, and the diagnostics are those of the syntax. */
  isTrusted: boolean;
  /** What the reader of the diagnostics can show. */
  shows: PublishDiagnosticsClientCapabilities;
}

/** What VS Code says about diagnostics, so that they come with all they have. */
export const SHOWS_ALL: PublishDiagnosticsClientCapabilities = {
  relatedInformation: true, codeDescriptionSupport: true, tagSupport: { valueSet: [1, 2] },
};

/** A file that depends on more than these is looked at again after every change. */
const USES_MAX = 1_000;

/** Lines of `pike/log` that say a part of the server failed. Those of the worker reach the compile's outcome. */
const INTERNAL_FAILURE = /^\[(?:parse|diagnostics|index|system)\] /;

const asked = "pike/check/reached";

export class CheckSession {
  pikeVersion = "";
  /** Published last about that file. */
  private published: Diagnostic[] | null = null;
  /** Found last in that file. */
  private found: DiagnosticSeverity[] = [];
  /** The file that is open. */
  private uri = "";
  /** What went wrong in the server since that file was opened. */
  private failure: string | null = null;
  private readonly settingProblems: string[] = [];

  private constructor(
    private readonly server: PikeServer,
    private readonly client: MessageConnection,
    private readonly options: SessionOptions,
  ) {
    server.diagnosticManager.setPublishing({
      onFound: (uri, found) => {
        if (uri === this.uri) this.found = found.map(({ severity }) => severity ?? DiagnosticSeverity.Error);
      },
    });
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
  static create(options: SessionOptions): CheckSession {
    leaveIndexCacheAlone();
    const toServer = new PassThrough();
    const toClient = new PassThrough();
    // As readers and writers: for a stream the library ends this process when it closes.
    const connection: Connection = createConnection(
      ProposedFeatures.all, new StreamMessageReader(toServer), new StreamMessageWriter(toClient));
    const server = createPikeServer(connection);
    // Pike judges the bytes. The text the server gets is what an editor would make of them.
    server.worker.compilesFilesOnDisk = true;
    connection.onRequest(asked, () => null);
    connection.listen();
    const client = createMessageConnection(new StreamMessageReader(toClient), new StreamMessageWriter(toServer));
    client.listen();
    return new CheckSession(server, client, options);
  }

  /** Start the server and Pike. */
  async start(): Promise<void> {
    await this.client.sendRequest("initialize", initializeParams(this.options));
    await this.client.sendNotification("initialized", {});
    await this.serverIsHere();
    await this.server.context.settings.update;
    await initParser();
    if (this.settingProblems.length > 0) throw new CannotCheck(this.settingProblems.join("\n"));
    if (this.options.isTrusted) await this.startPike();
  }

  private async startPike(): Promise<void> {
    try {
      this.pikeVersion = (await this.server.worker.ping()).pike_version;
    } catch (error) {
      throw new CannotCheck(`Pike does not start (${this.options.settings.pikeBinaryPath}): ${(error as Error).message}. `
        + "Install Pike, or name its program in PIKE_BINARY or the setting pike.languageServer.path.");
    }
  }

  async check(path: string): Promise<CheckedFile> {
    const uri = pathToUri(path);
    const file: CheckedFile = { path, uri, diagnostics: [], found: [], uses: [uriToPath(normalizeUri(uri))] };
    let text: string;
    try {
      const source = decodeSource(await readRegularFile(path, this.options.settings.indexMaxFileSizeBytes));
      if (source.declaredButUnsupported) return notChecked(file, `#charset ${source.declaredButUnsupported} is not supported`);
      text = source.text;
    } catch (error) {
      const reason = (error as Error).message;
      if (!(error instanceof TooLarge)) return notChecked(file, reason);
      return { ...file, notChecked: { kind: "too-large", reason: `${reason} (pike.languageServer.indexing.maxFileSizeBytes)` } };
    }
    this.uri = uri;
    this.failure = null;
    this.found = [];
    await this.client.sendNotification("textDocument/didOpen", { textDocument: { uri, languageId: "pike", version: 1, text } });
    const outcome = await this.outcomeInTime(uri);
    await this.serverIsHere();
    const diagnostics = this.takePublished();
    this.uri = "";
    // Before the file is closed: the server forgets it then.
    if (diagnostics !== null && diagnostics.length > 0) file.uses = await this.usesOf(uri);
    await this.client.sendNotification("textDocument/didClose", { textDocument: { uri } });
    if (this.failure !== null && outcome.kind !== "failed") return notChecked(file, `the server failed: ${this.failure}`);
    if (diagnostics === null) return notChecked(file, "the server published nothing");
    return withOutcome({ ...file, diagnostics, found: this.found }, outcome);
  }

  /**
   * With every file that one of its files depends on. Those the server has not
   * read, because they are too far away for an editor, are read now.
   */
  private async usesOf(uri: string): Promise<string[] | null> {
    const { index } = this.server;
    const uses = new Set([normalizeUri(uri)]);
    // Bounded: each file is in the set once, and the walk ends when it holds too many.
    for (const used of uses) {
      if (uses.size > USES_MAX) return null;
      if (used !== normalizeUri(uri)) await index.getOrIndexSymbolTable(used);
      for (const dependency of index.getFile(used)?.dependencies ?? []) uses.add(normalizeUri(dependency));
    }
    return [...uses].map(uriToPath);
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
    if (!this.options.isTrusted) return { kind: "compiled", truncated: false, uncheckedLines: [] };
    return diagnosticManager.compilerOutcome(uri) ?? { kind: "failed", reason: "Pike was not asked" };
  }

  private async outcomeInTime(uri: string): Promise<CompilerOutcome> {
    const limitMs = COMPILES_PER_FILE_MAX * this.options.settings.workerRequestTimeoutMs;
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
  return { ...file, notChecked: { kind: "failed", reason } };
}

function withOutcome(file: CheckedFile, outcome: CompilerOutcome): CheckedFile {
  switch (outcome.kind) {
    case "failed": return notChecked(file, outcome.reason);
    case "roxen": return { ...file, notChecked: { kind: "roxen", reason: "Roxen code, which Pike cannot compile outside a running Roxen (--allow-roxen accepts that)" } };
    case "optedOut": return { ...file, notChecked: { kind: "require", reason: "Pike compiles nothing of it, because a #require in it is not met" } };
    case "compiled": return outcome.truncated && !file.found.includes(DiagnosticSeverity.Error)
      ? notChecked(file, "Pike stopped at its limit of errors, and none of those it printed is an error here")
      : withUncheckedLines(file, outcome.uncheckedLines);
  }
}

function withUncheckedLines(file: CheckedFile, lines: { file?: string; line: number }[]): CheckedFile {
  if (lines.length === 0) return file;
  const places = lines.map(({ file: included, line }) => included === undefined ? line : `${included}:${line}`);
  return {
    ...file,
    notChecked: {
      kind: "roxen-lines",
      reason: `lines with names that only Roxen provides: ${places.join(", ")} (--allow-roxen accepts that)`,
      lines: lines.filter(({ file: included }) => included === undefined).map(({ line }) => line).sort((a, b) => a - b),
    },
  };
}

// `isTrusted` is passed on: the gate stays closed unless the user has opened it.
function initializeParams({ folders, settings, isTrusted, shows }: SessionOptions): InitializeParams {
  return {
    // Null: the library would watch that process, and end this one with it.
    processId: null,
    rootUri: folders.length > 0 ? pathToUri(folders[0]) : null,
    workspaceFolders: folders.map((folder) => ({ uri: pathToUri(folder), name: folder })),
    capabilities: { textDocument: { publishDiagnostics: shows } },
    initializationOptions: { ...settings, trust: isTrusted ? "full" : "syntaxOnly" },
  };
}

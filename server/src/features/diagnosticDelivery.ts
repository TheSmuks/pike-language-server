/**
 * How the diagnostics of a file reach the client: pulled or pushed (ADR 0064).
 *
 * The diagnostic manager makes one list for a file and hands it over here. A
 * client keeps what it pulled and what it was sent apart and shows both, so a
 * file is in one of the two: pulled from the client's first request for it
 * until it is closed, and pushed otherwise.
 */

import {
  DiagnosticRefreshRequest, DocumentDiagnosticRequest, LSPErrorCodes, ResponseError,
  type CancellationToken, type Connection, type Diagnostic, type DiagnosticServerCancellationData,
  type DocumentDiagnosticParams, type DocumentDiagnosticReport, type PublishDiagnosticsParams, type TextDocuments,
} from "vscode-languageserver/node";
import type { TextDocument } from "vscode-languageserver-textdocument";
import type { ServerContext } from "../serverContext";
import { ErrorCategory, logError } from "../util/errorLog";
import { isConnectionClosed } from "../util/connectionClosed";
import { computeContentHash } from "./diagnosticUtils";
import { waitForEdits } from "./requestPriority";

/** Several files change together after an edit. One request makes the client ask for all. */
const REFRESH_AFTER_MS = 20;

/** A file that the client pulls. */
interface PulledFile {
  /** Of the answer the client has. Empty before the first. */
  resultId: string;
  /** Requests that are not answered yet. They will have what changes meanwhile. */
  waiting: number;
}

export class DiagnosticDelivery {
  /** The list of each open file. */
  private readonly current = new Map<string, Diagnostic[]>();
  /** Open files only. */
  private readonly pulled = new Map<string, PulledFile>();
  /** Files whose last list that was pushed is not empty. */
  private readonly pushed = new Set<string>();
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly connection: Connection,
    private readonly documents: TextDocuments<TextDocument>,
    private readonly isAnnounced: () => boolean,
  ) {}

  /** The list of a file is now this one. */
  send(params: PublishDiagnosticsParams): Promise<void> {
    const { uri, diagnostics } = params;
    if (!this.documents.get(uri)) return this.push(params);
    this.current.set(uri, diagnostics);
    if (!this.pulled.has(uri)) return this.push(params);
    this.refreshSoon();
    return Promise.resolve();
  }

  /** To be called before anything is sent for the closed file. Returns whether it had problems. */
  closed(uri: string): boolean {
    const hadProblems = (this.current.get(uri)?.length ?? 0) > 0;
    this.current.delete(uri);
    this.pulled.delete(uri);
    return hadProblems;
  }

  dispose(): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
  }

  /**
   * The answer to a pull. To be called when the request arrives: what is sent
   * from then on for the file is not pushed any more. `ready` resolves when
   * the list is what the client should see; it is told whether the client can
   * be asked to pull again.
   */
  async answer(uri: string, previousResultId: string | undefined, token: CancellationToken, ready: (isRefreshed: boolean) => Promise<void>): Promise<DocumentDiagnosticReport> {
    const file = this.follow(uri);
    if (file) file.waiting++;
    try {
      await ready(file !== undefined);
    } finally {
      if (file) file.waiting--;
    }
    const items = this.current.get(uri);
    if (!items || !this.documents.get(uri)) throw cannotTell(uri);
    const resultId = this.resultId(uri);
    // A client that has cancelled throws the answer away.
    if (file && !token.isCancellationRequested) file.resultId = resultId;
    return resultId === previousResultId ? { kind: "unchanged", resultId } : { kind: "full", resultId, items };
  }

  /** From now on the client pulls this file. It loses what it was sent. */
  private follow(uri: string): PulledFile | undefined {
    if (!this.isAnnounced() || !this.documents.get(uri)) return undefined;
    let file = this.pulled.get(uri);
    if (!file) {
      file = { resultId: "", waiting: 0 };
      this.pulled.set(uri, file);
      if (this.pushed.has(uri)) void this.push({ uri, diagnostics: [] });
    }
    return file;
  }

  /** The text is in it: a client may have lost places of an earlier answer in an edit that was undone. */
  private resultId(uri: string): string {
    return computeContentHash(`${this.documents.get(uri)?.getText()}\0${JSON.stringify(this.current.get(uri))}`);
  }

  private push(params: PublishDiagnosticsParams): Promise<void> {
    if (params.diagnostics.length > 0) this.pushed.add(params.uri);
    else this.pushed.delete(params.uri);
    return this.connection.sendDiagnostics(params);
  }

  private refreshSoon(): void {
    this.refreshTimer ??= setTimeout(() => {
      this.refreshTimer = null;
      const isBehind = [...this.pulled].some(([uri, { resultId, waiting }]) => waiting === 0 && resultId !== this.resultId(uri));
      if (isBehind) void this.refresh();
    }, REFRESH_AFTER_MS);
    this.refreshTimer.unref?.();
  }

  private async refresh(): Promise<void> {
    try {
      await this.connection.sendRequest(DiagnosticRefreshRequest.type);
    } catch (error) {
      if (!isConnectionClosed(error)) logError(this.connection, ErrorCategory.Diagnostics, "workspace/diagnostic/refresh", error);
    }
  }
}

/** Nothing is known about a file that is not open. An empty list would say that it has no problems. */
function cannotTell(uri: string): ResponseError<DiagnosticServerCancellationData> {
  return new ResponseError(LSPErrorCodes.ServerCancelled, `Not open: ${uri}`, { retriggerRequest: false });
}

/** `connection`, with its diagnostics going through `delivery`. */
export function throughDelivery(connection: Connection, delivery: DiagnosticDelivery): Connection {
  const sendDiagnostics: Connection["sendDiagnostics"] = (params) => delivery.send(params);
  return new Proxy(connection, {
    get: (target, name) => name === "sendDiagnostics" ? sendDiagnostics : Reflect.get(target, name),
  });
}

/**
 * `beforeRequest` as for every request. Not in `requestsRunning`: the walk
 * through a file's dependencies gives way to those, and this one can wait for it.
 */
export function registerPullDiagnostics(connection: Connection, ctx: ServerContext, beforeRequest: () => Promise<void>): void {
  connection.onRequest(DocumentDiagnosticRequest.type, ({ textDocument: { uri }, previousResultId }: DocumentDiagnosticParams, token) =>
    ctx.diagnosticDelivery.answer(uri, previousResultId, token, async (isRefreshed) => {
      await beforeRequest();
      await ctx.foldersChanging;
      await waitForEdits(ctx);
      // Who cannot be asked to pull again gets the finished list.
      if (isRefreshed) return;
      await ctx.dependenciesInFlight.get(uri);
      await ctx.diagnosticManager.settled(uri);
    }));
}

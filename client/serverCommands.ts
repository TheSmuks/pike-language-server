/**
 * The palette commands about the server. What it knows, it is asked for with
 * `workspace/executeCommand`, as from any other editor (ADR 0063).
 */

import * as vscode from "vscode";
import { ExecuteCommandRequest, State, type LanguageClient } from "vscode-languageclient/node";
import type { ServerCommand } from "../server/src/serverCommands";

export interface ServerAccess {
  client(): LanguageClient | undefined;
  /** Resolves when no restart is under way. */
  settled(): Promise<void>;
  /** Resolves when a new server answers. */
  restart(reason: string): Promise<void>;
}

/** A server that hangs is when these commands are needed most. */
const ANSWER_MS_MAX = 5_000;
const STATUS_URI = vscode.Uri.from({ scheme: "pike-status", path: "Pike Server Status" });

/** Resolves when the server has done it, however long that takes. */
async function runOnServer<T>(server: ServerAccess, command: ServerCommand, args: unknown[] = []): Promise<T> {
  await server.settled();
  const client = server.client();
  if (!client || client.state === State.Stopped) throw new Error("The Pike server is not running.");
  await client.start(); // Returns at once when it has started.
  return client.sendRequest(ExecuteCommandRequest.type, { command, arguments: args }) as Promise<T>;
}

async function askServer<T>(server: ServerAccess, command: ServerCommand, ...args: unknown[]): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`The Pike server did not answer in ${ANSWER_MS_MAX / 1000} s.`)), ANSWER_MS_MAX);
  });
  try {
    return await Promise.race([runOnServer<T>(server, command, args), limit]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Only the server knows where its cache is. One that crashed or hangs is
 * replaced first; the new one can clear the cache before anything else.
 */
async function clearCacheAndRestart(server: ServerAccess): Promise<void> {
  const clear = (): Promise<unknown> => askServer(server, "pike.clearCache");
  await clear().catch(async () => {
    await server.restart("The server does not answer");
    await clear();
  });
  await server.restart("Cache cleared");
}

function editorLine(): string {
  const remote = vscode.env.remoteName ? `, remote: ${vscode.env.remoteName}` : "";
  return `${vscode.env.appName} ${vscode.version}${remote}`;
}

/** Without a server there is still a report to make: that it does not run. */
async function issueReport(server: ServerAccess, extensionVersion: string): Promise<string> {
  const status = await askServer<string>(server, "pike.serverStatus", { redactPaths: true })
    .catch(() => `Server: does not answer (state: ${State[server.client()?.state ?? State.Stopped]})`);
  return ["```text", `Extension: ${extensionVersion}`, `Editor: ${editorLine()}`, status, "```", ""].join("\n");
}

export function registerServerCommands(context: vscode.ExtensionContext, server: ServerAccess): void {
  let statusText = "";
  const statusChanged = new vscode.EventEmitter<vscode.Uri>();
  context.subscriptions.push(
    statusChanged,
    vscode.workspace.registerTextDocumentContentProvider(STATUS_URI.scheme, {
      onDidChange: statusChanged.event,
      provideTextDocumentContent: () => statusText,
    }),
    vscode.commands.registerCommand("pike.restartServer", () => server.restart("Asked to restart")),
    vscode.commands.registerCommand("pike.clearCacheAndRestart", () => clearCacheAndRestart(server)),
    // The server shows the progress, with a way to cancel, and says what it found.
    vscode.commands.registerCommand("pike.checkWholeWorkspace", () => runOnServer(server, "pike.checkWorkspace")),
    vscode.commands.registerCommand("pike.showServerStatus", async () => {
      statusText = await askServer<string>(server, "pike.serverStatus");
      statusChanged.fire(STATUS_URI);
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(STATUS_URI), { preview: true });
    }),
    vscode.commands.registerCommand("pike.copyIssueReport", async () => {
      await vscode.env.clipboard.writeText(await issueReport(server, context.extension.packageJSON.version));
      void vscode.window.showInformationMessage("The report is on the clipboard, without your name and paths. Read it before you post it.");
    }),
  );
}

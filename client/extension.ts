/**
 * Pike Language Server — VSCode extension entry point.
 *
 * Starts the LSP server as a child process communicating over stdio.
 */

import * as path from "node:path";
import * as fs from "node:fs";
import * as vscode from "vscode";
import {
  type StateChangeEvent,
  type ErrorHandler,
  type ErrorHandlerResult,
  type CloseHandlerResult,
  ErrorAction,
  CloseAction,
  State,
  LanguageClient,
  ServerOptions,
  TransportKind,
  Trace,
} from "vscode-languageclient/node";
import { RestartPolicy, type ServerState } from "./restartPolicy";

import {
  setErrorCount,
  onErrorCountChange,
  resetListeners,
} from "./errorNotificationState";
import {
  setResourceState,
  onResourceStateChange,
  resetResourceListeners,
} from "./resourceNotificationState";

import { setCompilerChecks, onCompilerChecksChange, onServerState } from "./compilerChecksState";
import { registerPikeCommands } from "./runPike";
import { registerPikeSetup, showPikeNotFound } from "./pikeSetup";
import { registerServerCommands } from "./serverCommands";
import { drawStatusBar, showResourceState, statusBarItem, updateStatusBar } from "./statusBar";

let client: LanguageClient | undefined;

/** Tracked FileSystemWatcher so it can be disposed on restart. */
let fileWatcher: vscode.FileSystemWatcher | undefined;

/**
 * Yield to VSCode and vscode-languageclient after a text edit.
 *
 * Built-in line moves update the editor immediately, while LSP document sync is
 * delivered through VSCode's event queue. Formatting in the same tick can race
 * the server's didChange handler and format the stale pre-move document.
 */
function waitForDocumentSyncTurn(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** Move selected lines, then format after the LSP has seen the moved text. */
async function moveLinesThenFormat(editor: vscode.TextEditor, command: string): Promise<void> {
  const beforeText = editor.document.getText();
  await vscode.commands.executeCommand(command);
  if (editor.document.getText() === beforeText) return;

  await waitForDocumentSyncTurn();
  await vscode.commands.executeCommand("editor.action.formatDocument");

  // A second pass is intentional: the first request can still race didChange on
  // slow extension hosts. One more event-loop turn lets the server process the
  // move and the first formatting edit, so indentation stabilizes deterministically.
  await waitForDocumentSyncTurn();
  await vscode.commands.executeCommand("editor.action.formatDocument");
}

/**
 * Open the references peek for the declaration at `position`.
 *
 * `vscode.executeReferenceProvider` only answers with locations; the peek is a
 * second command. The provider lists the declaration too. The lens does not
 * count it and the peek opens on it, so it is left out here.
 */
async function showReferences(uri: string, position: { line: number; character: number }): Promise<vscode.Location[]> {
  const target = vscode.Uri.parse(uri);
  const start = new vscode.Position(position.line, position.character);
  const found = await vscode.commands.executeCommand<vscode.Location[]>("vscode.executeReferenceProvider", target, start);
  const uses = found.filter((location) =>
    location.uri.toString() !== target.toString() || !location.range.start.isEqual(start));
  await vscode.commands.executeCommand("editor.action.showReferences", target, start, uses);
  return uses;
}

// ─── Observability ──────────────────────────────────────────────────────────

/**
 * Log output channel with native VSCode coloring.
 * Using `{ log: true }` creates a LogOutputChannel which renders
 * [INFO] [WARN] [ERROR] [DEBUG] level tags in their respective colors.
 * VSCode adds its own timestamp, so we only provide the label + message.
 */
const outputChannel = vscode.window.createOutputChannel("Pike Language Server", { log: true });

/** Log level matching VSCode LogOutputChannel methods. */
type LogLevel = "info" | "warn" | "error" | "debug";

/**
 * Log a message to the output channel with a colored level tag.
 * VSCode's LogOutputChannel adds the timestamp and renders [INFO]/[WARN]/etc.
 * in their native colors (blue, yellow, red, gray).
 */
function log(level: LogLevel, label: string, message: string): void {
  const formatted = `[${label}] ${message}`;
  switch (level) {
    case "debug": outputChannel.debug(formatted); break;
    case "info":  outputChannel.info(formatted); break;
    case "warn":  outputChannel.warn(formatted); break;
    case "error": outputChannel.error(formatted); break;
  }
}

/** Map the `pike.languageServer.trace.server` value to a vscode-languageclient Trace. */
function applyTraceSetting(langClient: LanguageClient): void {
  const raw = vscode.workspace.getConfiguration("pike.languageServer").get<string>("trace.server", "off");
  const trace = raw === "verbose" ? Trace.Verbose
    : raw === "messages" ? Trace.Messages
    : Trace.Off;
  langClient.setTrace(trace);
}

/**
 * Custom error handler that logs to the output channel instead of
 * showing transient popup errors for every server hiccup.
 */
function makeErrorHandler(label: string): ErrorHandler {
  return {
    error(_error: Error, message: unknown): ErrorHandlerResult {
      // message is the LSP Message (or derived type) in-flight when the error occurred.
      // Narrow safely — only Request/Notification types carry a `method` field.
      const method =
        typeof message === "object" && message !== null && "method" in message
          ? (message as { method: string }).method
          : "unknown";
      log("error", label, `Server error during ${method}`);
      return { action: ErrorAction.Continue };
    },

    closed(): CloseHandlerResult {
      log("warn", label, "Server process exited");
      return { action: CloseAction.DoNotRestart };
    },
  };
}

// ─── Settings ────────────────────────────────────────────────────────────────

/**
 * Compute the V8 old-space cap (MB) for the server process from memory.budgetMb.
 *
 * The soft governor demotes at ~0.8× the budget, so the hard cap sits above the
 * budget (1.5×, min budget+256) to leave headroom for young-gen and native
 * (tree-sitter WASM) memory that RSS counts but --max-old-space-size does not.
 * Mirrors the server-side clamp bounds (64–8192 MB).
 */
function computeHeapCapMb(): number {
  const config = vscode.workspace.getConfiguration("pike.languageServer");
  const raw = config.get<number>("memory.budgetMb", 512);
  const budget = Number.isFinite(raw) ? Math.min(8192, Math.max(64, raw)) : 512;
  return Math.max(budget + 256, Math.round(budget * 1.5));
}

/**
 * What the server is told when it starts: about this extension, and the user's
 * settings as they are. The server has the list of them (server/src/settings.ts).
 */
function getSettings(): Record<string, unknown> {
  return {
    // Compiling runs workspace code, so the server starts Pike only in a
    // trusted workspace. Granting trust restarts it.
    trust: vscode.workspace.isTrusted ? "full" : "syntaxOnly",
    // This extension registers pike.showReferences, so the lens may run it.
    showReferencesCommand: true,
    // It also shows pike/compilerChecks in the status bar.
    compilerChecksNotification: true,
    // It asks the user itself what to do when there is no Pike: it can open the setting.
    pikeNotFoundNotification: true,
    pike: vscode.workspace.getConfiguration("pike"),
  };
}

/** Create a state-change handler with crash auto-restart and exponential backoff. */
function handleClientStateChange(label: string): (event: StateChangeEvent) => void {
  const policy = new RestartPolicy();
  const toPolicyState = (s: State): ServerState =>
    s === State.Running ? "running" : s === State.Starting ? "starting" : "stopped";
  return (event: StateChangeEvent) => {
    onServerState(event.newState === State.Running);
    updateStatusBar(event.newState);
    const stateLabel = event.newState === State.Starting ? "Starting"
      : event.newState === State.Running ? "Running"
      : event.newState === State.Stopped ? "Stopped"
      : `unknown(${event.newState})`;
    log("info", "CLIENT", `[${label}] state change: ${stateLabel}`);

    // Stopped by the extension, for a new one.
    if (replacing) return;

    // Auto-restart on unexpected server crash. The decision lives in
    // RestartPolicy so it can be unit-tested: resetting the attempt counter the
    // moment the server reported Running let a crash loop restart forever, and
    // every restart re-ran server init and re-notified the user.
    const decision = policy.onStateChange(
      toPolicyState(event.newState as State),
      toPolicyState(event.oldState as State),
    );
    if (decision.action === "restart") {
      log("warn", "CLIENT", `Server crashed — restarting in ${decision.delayMs}ms (attempt ${decision.attempt}/${decision.maxAttempts})`);
      setTimeout(() => {
        if (client) {
          client.start();
        }
      }, decision.delayMs);
    } else if (decision.action === "give-up") {
      log("error", "CLIENT", `Server crashed ${decision.maxAttempts} times — giving up. Run "Pike: Restart Server" to try again.`);
    }
  };
}

/** What the extension shows of what the server says without being asked. */
function listenToServer(newClient: LanguageClient): void {
  newClient.onNotification("pike/errorCount", ({ count }: { count: number }) => setErrorCount(count));
  newClient.onNotification("pike/resourceState", setResourceState);
  newClient.onNotification("pike/compilerChecks", setCompilerChecks);
  newClient.onNotification("pike/pikeNotFound", ({ message }: { message: string }) => showPikeNotFound(message));
  // In the same output channel, tagged [SERVER], so that both sides read alike.
  newClient.onNotification("pike/log", ({ level, lines }: { level: string; lines: string[] }) => {
    const shown = level === "WARN" ? "warn" : level === "ERROR" ? "error" : level === "DEBUG" ? "debug" : "info";
    for (const line of lines) log(shown, "SERVER", line);
  });
}

function serverOptionsOf(context: vscode.ExtensionContext): ServerOptions {
  const run = {
    module: context.asAbsolutePath(path.join("server", "dist", "server.mjs")),
    transport: TransportKind.stdio,
  };
  // Hard-cap the server's V8 old-space so a single window cannot balloon toward
  // Node's ~2GB default ceiling. The soft governor (memory.budgetMb) evicts under
  // pressure first; this is a last-resort ceiling sized with headroom above the
  // budget for young-gen + native (tree-sitter WASM) allocations that RSS also counts.
  // --expose-gc lets the server's memory governor force a collection after
  // demoting files under pressure, so the reclaim shows up in RSS immediately.
  const heapCapArgs = [`--max-old-space-size=${computeHeapCapMb()}`, "--expose-gc"];
  const env = { PIKE_LSP_STDIO: "1" };
  return {
    run: { ...run, options: { execArgv: heapCapArgs, env } },
    debug: { ...run, options: { execArgv: ["--nolazy", "--inspect=6009", ...heapCapArgs], env } },
  };
}

/** A client for the settings and the trust of this moment, not started yet. */
function createClient(context: vscode.ExtensionContext, label: string): LanguageClient {
  const newClient = new LanguageClient("pikeLanguageServer", "Pike Language Server", serverOptionsOf(context), {
    documentSelector: [{ scheme: "file", language: "pike" }],
    synchronize: { fileEvents: fileWatcher },
    initializationOptions: getSettings(),
    // Route server errors through our custom handler (no popup spam).
    errorHandler: makeErrorHandler("SERVER"),
    // Share our LogOutputChannel so the LanguageClient doesn't create
    // a second one with the same name.
    outputChannel,
  });
  context.subscriptions.push(newClient.onDidChangeState(handleClientStateChange(label)));
  listenToServer(newClient);
  return newClient;
}

/** How long a server that is still starting may take before it counts as hanging. */
const START_MS_MAX = 5_000;
let replacing: Promise<void> | undefined;

/**
 * End the server, however it is doing, and wait until a new one answers.
 *
 * Calls that come while the old one ends share the new one. None is lost:
 * settings and trust are read after the old server has stopped, and nothing is
 * awaited between that and the end of `replacing`.
 */
async function restartServer(context: vscode.ExtensionContext, reason: string): Promise<void> {
  replacing ??= replaceClient(context, reason).finally(() => { replacing = undefined; });
  await replacing;
  await client?.start();
}

/** For what is not a command, so that nobody waits: a failure is in the log. */
function restartInBackground(context: vscode.ExtensionContext, reason: string): void {
  restartServer(context, reason).catch((error: unknown) => log("error", "EXT", `Restart failed: ${String(error)}`));
}

async function replaceClient(context: vscode.ExtensionContext, reason: string): Promise<void> {
  log("info", "EXT", `${reason} — restarting server...`);
  try {
    if (client) await stopClientForRestart(client);
  } catch (error) {
    // It hangs, which is a reason to restart it. The language client ends its process.
    log("warn", "EXT", `The old server did not stop: ${String(error)}`);
  }
  client = createClient(context, "restart");
  startClient(client);
}

function startClient(newClient: LanguageClient): void {
  newClient.start().catch((error: unknown) => log("error", "EXT", `The server did not start: ${String(error)}`));
  applyTraceSetting(newClient);
}

/**
 * `start()` resolves later than the state says Running. A client stopped in
 * between registers its features after it has cleared them: they stay behind,
 * and the next client cannot register the commands of the server.
 *
 * `stop()` reports "Stopped" before it returns. By then `replacing` is set, as
 * something was awaited, and the restart is not taken for a crash.
 */
async function stopClientForRestart(activeClient: LanguageClient): Promise<void> {
  if (activeClient.state === State.Stopped) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([activeClient.start(), new Promise<void>((resolve) => { timer = setTimeout(resolve, START_MS_MAX); })]);
  clearTimeout(timer);
  await activeClient.stop();
}

export function activate(context: vscode.ExtensionContext): void {
  // Clear stale output from previous activations (OutputChannel content
  // survives window reloads, which makes it look like multiple versions
  // are running simultaneously).
  // Append a session separator instead of clearing — crash logs from the
  // previous session may be valuable for debugging.
  outputChannel.appendLine('');
  outputChannel.appendLine('─'.repeat(60));
  outputChannel.appendLine(`Pike LSP v${context.extension.packageJSON.version} — session started`);
  outputChannel.appendLine('─'.repeat(60));
  context.subscriptions.push(outputChannel);

  log("info", "EXT", "[init] step 1/6: activate() called");
  const version = context.extension.packageJSON.version as string;
  log("info", "EXT", `[init] version ${version}`);

  // step 2: language configuration
  try {
    // Dev layout keeps the file under client/, packaged VSIX copies it to root.
    const candidatePaths = [
      context.asAbsolutePath("client/language-configuration.json"),
      context.asAbsolutePath("language-configuration.json"),
    ];

    let langConfigPath: string | null = null;
    for (const candidatePath of candidatePaths) {
      if (fs.existsSync(candidatePath)) {
        langConfigPath = candidatePath;
        break;
      }
    }

    if (!langConfigPath) {
      throw new Error(`not found in any expected location: ${candidatePaths.join(", ")}`);
    }

    const langConfig = JSON.parse(fs.readFileSync(langConfigPath, "utf8"));
    context.subscriptions.push(
      vscode.languages.setLanguageConfiguration("pike", langConfig),
    );
    log("info", "EXT", `[init] step 2/6: language configuration loaded (${langConfigPath})`);
  } catch (err) {
    log("info", "EXT", `[init] step 2/6: language-configuration.json not loaded — ${(err as Error).message}`);
  }

  // step 3: tree-sitter syntactic provider removed (the LSP server provides
  // semantic tokens via the symbol table; VSCode's TextMate grammar handles
  // basic keyword/comment/string highlighting).
  log("info", "EXT", "[init] step 3/6: skipped (server-side semantic tokens)");

  // step 4: status bar
  updateStatusBar(State.Starting);
  statusBarItem.command = "workbench.action.output.toggleOutput";
  statusBarItem.show();
  context.subscriptions.push(statusBarItem);
  log("info", "EXT", "[init] step 4/6: status bar created");

  // Dispose any previous watcher before creating a new one (prevents leak on restart).
  fileWatcher?.dispose();
  fileWatcher = vscode.workspace.createFileSystemWatcher("**/*.{pike,pmod,mmod,h,inc}");
  context.subscriptions.push(fileWatcher);

  // step 5: create and start LanguageClient
  log("info", "EXT", "[init] step 5/6: starting server process...");
  client = createClient(context, "init");
  startClient(client);

  // step 6: register commands and notification handlers
  log("info", "EXT", "[init] step 6/6: registering commands and notification handlers");

  // Register a command that shows the output channel and resets error count.
  // The user can run this from the Command Palette to see full error details.
  context.subscriptions.push(
    vscode.commands.registerCommand("pike.showErrorLog", () => {
      outputChannel.show(true);
      setErrorCount(0); // Dismiss badge on view
    }),
  );

  registerServerCommands(context, {
    client: () => client,
    settled: async () => { await replacing?.catch(() => {}); },
    restart: (reason) => restartServer(context, reason),
  });
  registerPikeCommands(context);
  registerPikeSetup(context);

  // The command behind the "N references" lens; see showReferencesCommand.
  context.subscriptions.push(
    vscode.commands.registerCommand("pike.showReferences", showReferences),
  );

  // ALT+UP/DOWN line-move wrappers: move the line, then format the document.
  // Without this, VSCode uses regex-based indentationRules from
  // language-configuration.json which cannot track actual nesting and
  // produces wrong indentation when lines cross block boundaries.
  context.subscriptions.push(
    vscode.commands.registerTextEditorCommand("pike.moveLinesUp", async (editor) => {
      await moveLinesThenFormat(editor, "editor.action.moveLinesUpAction");
    }),
  );
  context.subscriptions.push(
    vscode.commands.registerTextEditorCommand("pike.moveLinesDown", async (editor) => {
      await moveLinesThenFormat(editor, "editor.action.moveLinesDownAction");
    }),
  );

  // Keep status bar updated when error count changes.
  const unsubscribeErrors = onErrorCountChange((count) => {
    updateStatusBar(State.Running, count);
  });
  context.subscriptions.push({ dispose: unsubscribeErrors });

  // Update status bar with resource state (non-modal indicator).
  const unsubscribeResource = onResourceStateChange(showResourceState);
  context.subscriptions.push({ dispose: unsubscribeResource });

  // The note belongs to the file in view.
  context.subscriptions.push(
    { dispose: onCompilerChecksChange(drawStatusBar) },
    vscode.window.onDidChangeActiveTextEditor(drawStatusBar),
  );

  // Restart the server when settings change or the workspace becomes trusted.
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      // pike.roxen is watched alongside pike.languageServer: both are delivered
      // as initializationOptions, so both only take effect on a restart.
      if (event.affectsConfiguration("pike.languageServer") || event.affectsConfiguration("pike.roxen")) {
        restartInBackground(context, "Settings changed");
      }
    }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => {
      restartInBackground(context, "Workspace trusted");
    }),
  );

  log("info", "EXT", "[init] activate() complete — server starting in background");
}

export function deactivate(): Thenable<void> | undefined {
  log("info", "EXT", "deactivate() — shutting down");
  resetListeners();
  if (!client) return undefined;
  const c = client;
  return c.stop().then(() => {
    c.dispose();
  });
}

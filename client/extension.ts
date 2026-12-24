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
  LanguageClientOptions,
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
  resourceMetricsLabel,
  resourceStateLabel,
} from "./resourceNotificationState";

import {
  setCompilerChecks,
  onCompilerChecksChange,
  resetCompilerChecks,
  compilerChecksNote,
} from "./compilerChecksState";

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
/** Status bar item reflecting server state. */
const statusBarItem = vscode.window.createStatusBarItem(
  vscode.StatusBarAlignment.Right,
  /* priority */ 99,
);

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

/** What the server is doing; the note about compiler checks is added when it is drawn. */
let serverStatusText = "";

/** Draw the status bar, and say why the file in view has no compiler errors (ADR 0046, ADR 0049). */
function drawStatusBar(): void {
  const activeUri = vscode.window.activeTextEditor?.document.uri.toString();
  statusBarItem.text = serverStatusText + compilerChecksNote(vscode.workspace.isTrusted, activeUri);
}

/** Update the status bar to reflect server state and optional error count. */
function updateStatusBar(state: State, errorCount = 0): void {
  const errorSuffix = errorCount > 0 ? ` (${errorCount} error${errorCount === 1 ? "" : "s"})` : "";
  switch (state) {
    case State.Starting: {
      serverStatusText = `$(sync~spin) Pike LSP${errorSuffix}`;
      statusBarItem.backgroundColor = undefined;
      statusBarItem.color = undefined;
      break;
    }
    case State.Running: {
      if (errorCount > 0) {
        serverStatusText = `$(error) Pike LSP${errorSuffix}`;
        statusBarItem.backgroundColor = new vscode.ThemeColor("statusBarItem.errorBackground");
        statusBarItem.color = new vscode.ThemeColor("statusBarItem.errorForeground");
      } else {
        serverStatusText = `$(zap) Pike LSP`;
        statusBarItem.backgroundColor = undefined;
        statusBarItem.color = undefined;
      }
      break;
    }
    case State.Stopped: {
      serverStatusText = `$(warning) Pike LSP${errorSuffix}`;
      statusBarItem.backgroundColor = new vscode.ThemeColor("statusBarItem.errorBackground");
      statusBarItem.color = new vscode.ThemeColor("statusBarItem.errorForeground");
      break;
    }
    default: {
      serverStatusText = `$(question) Pike LSP${errorSuffix}`;
      break;
    }
  }
  drawStatusBar();
}

/** Map the `pike.languageServer.trace.server` value to a vscode-languageclient Trace. */
function applyTraceSetting(langClient: LanguageClient): void {
  const raw = vscode.workspace.getConfiguration("pike.languageServer").get<string>("trace.server", "off");
  const trace = raw === "verbose" ? Trace.Verbose
    : raw === "messages" ? Trace.Messages
    : Trace.Off;
  langClient.setTrace(trace);
}

/** Convenience wrapper for updating status bar with error count. */
function updateStatusBarWithErrors(state: State, errorCount: number): void {
  updateStatusBar(state, errorCount);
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
 * Read language server settings from VSCode configuration.
 */
function getSettings(): Record<string, unknown> {
  const config = vscode.workspace.getConfiguration("pike.languageServer");
  // Roxen settings sit under pike.roxen, not pike.languageServer: they describe
  // the code being edited, not the server's own behaviour.
  const roxen = vscode.workspace.getConfiguration("pike.roxen");
  return {
    // Compiling runs workspace code, so the server starts Pike only in a
    // trusted workspace. Granting trust restarts it.
    trust: vscode.workspace.isTrusted ? "full" : "syntaxOnly",
    // This extension registers pike.showReferences, so the lens may run it.
    showReferencesCommand: true,
    pikeBinaryPath: config.get<string>("path", "pike"),
    diagnosticMode: config.get<string>("diagnosticMode", "realtime"),
    diagnosticDebounceMs: config.get<number>("diagnosticDebounceMs", 500),
    maxNumberOfProblems: config.get<number>("maxNumberOfProblems", 100),

    // Pike path overrides — when set, bypass auto-detection
    pikeHome: config.get<string>("pikeHome", ""),
    modulePaths: config.get<string[]>("modulePaths", []),
    includePaths: config.get<string[]>("includePaths", []),
    programPaths: config.get<string[]>("programPaths", []),

    // Background indexing
    backgroundIndexEnabled: config.get<boolean>("backgroundIndex.enabled", true),
    backgroundIndexBatchSize: config.get<number>("backgroundIndex.batchSize", 8),

    // Pike worker lifecycle
    workerRequestTimeoutMs: config.get<number>("worker.requestTimeoutMs", 5000),
    workerIdleTimeoutMs: config.get<number>("worker.idleTimeoutMs", 300000),
    workerMaxRequestsBeforeRestart: config.get<number>("worker.maxRequestsBeforeRestart", 100),
    workerMaxActiveMinutes: config.get<number>("worker.maxActiveMinutes", 30),
    workerNiceValue: config.get<number>("worker.niceValue", 5),
    workerLdLibraryPath: config.get<string>("worker.ldLibraryPath", ""),

    // Formatting
    formatInsertFinalNewline: config.get<boolean>("format.insertFinalNewline", true),
    formatOperatorSpacing: config.get<boolean>("format.operatorSpacing", false),

    // Debug telemetry
    debugTelemetry: config.get<boolean>("debug.telemetry", false),

    // Logging
    logPathRedactionEnabled: config.get<boolean>("log.redactPaths", true),

    // Roxen
    roxenMode: roxen.get<string>("mode", "auto"),
    roxenPath: roxen.get<string>("path", ""),

    // Resource-resilience settings
    indexingMode: config.get<string>("indexing.mode", "openFiles"),
    indexIgnoreGlobs: config.get<string[]>("indexing.ignoreGlobs", []),
    indexMaxFileSizeBytes: config.get<number>("indexing.maxFileSizeBytes", 1048576),
    memoryBudgetMb: config.get<number>("memory.budgetMb", 512),
    workerHeartbeatIntervalMs: config.get<number>("worker.heartbeatIntervalMs", 10000),
    workerWatchdogTimeoutMs: config.get<number>("worker.watchdogTimeoutMs", 60000),
    hibernationIdleThresholdMs: config.get<number>("hibernation.idleThresholdMs", 600000),
  };
}

/** Create a state-change handler with crash auto-restart and exponential backoff. */
function handleClientStateChange(label: string): (event: StateChangeEvent) => void {
  const policy = new RestartPolicy();
  const toPolicyState = (s: State): ServerState =>
    s === State.Running ? "running" : s === State.Starting ? "starting" : "stopped";
  return (event: StateChangeEvent) => {
    updateStatusBar(event.newState);
    const stateLabel = event.newState === State.Starting ? "Starting"
      : event.newState === State.Running ? "Running"
      : event.newState === State.Stopped ? "Stopped"
      : `unknown(${event.newState})`;
    log("info", "CLIENT", `[${label}] state change: ${stateLabel}`);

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
      log("error", "CLIENT", `Server crashed ${decision.maxAttempts} times — giving up. Reload window to retry.`);
    }
  };
}

async function stopClientForRestart(activeClient: LanguageClient): Promise<void> {
  if (activeClient.state === State.Stopped) return;
  if (activeClient.state === State.Starting) {
    await waitForClientStateSettled(activeClient);
    const settledState = getClientState(activeClient);
    if (settledState !== State.Running) return;
  }
  await activeClient.stop();
}

function getClientState(activeClient: LanguageClient): State {
  return activeClient.state as State;
}

function waitForClientStateSettled(activeClient: LanguageClient): Promise<void> {
  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      disposable.dispose();
      resolve();
    }, 10_000);
    const disposable = activeClient.onDidChangeState((event) => {
      if (event.newState === State.Starting) return;
      clearTimeout(timeout);
      disposable.dispose();
      resolve();
    });
  });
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

  const serverModule = context.asAbsolutePath(path.join("server", "dist", "server.mjs"));

  // Hard-cap the server's V8 old-space so a single window cannot balloon toward
  // Node's ~2GB default ceiling. The soft governor (memory.budgetMb) evicts under
  // pressure first; this is a last-resort ceiling sized with headroom above the
  // budget for young-gen + native (tree-sitter WASM) allocations that RSS also counts.
  // --expose-gc lets the server's memory governor force a collection after
  // demoting files under pressure, so the reclaim shows up in RSS immediately.
  const heapCapArgs = [`--max-old-space-size=${computeHeapCapMb()}`, "--expose-gc"];

  const serverOptions: ServerOptions = {
    run: {
      module: serverModule,
      transport: TransportKind.stdio,
      options: { execArgv: heapCapArgs, env: { PIKE_LSP_STDIO: "1" } },
    },
    debug: {
      module: serverModule,
      transport: TransportKind.stdio,
      options: {
        execArgv: ["--nolazy", "--inspect=6009", ...heapCapArgs],
        env: { PIKE_LSP_STDIO: "1" },
      },
    },
  };

  // Dispose any previous watcher before creating a new one (prevents leak on restart).
  fileWatcher?.dispose();
  fileWatcher = vscode.workspace.createFileSystemWatcher("**/*.{pike,pmod,mmod}");
  context.subscriptions.push(fileWatcher);

  const clientOptions: LanguageClientOptions = {
    documentSelector: [
      { scheme: "file", language: "pike" },
    ],
    synchronize: {
      fileEvents: fileWatcher,
    },
    initializationOptions: getSettings(),
    // Route server errors through our custom handler (no popup spam).
    errorHandler: makeErrorHandler("SERVER"),
    // Share our LogOutputChannel so the LanguageClient doesn't create
    // a second one with the same name.
    outputChannel,
  };

  // step 5: create and start LanguageClient
  log("info", "EXT", "[init] step 5/6: creating LanguageClient");
  client = new LanguageClient(
    "pikeLanguageServer",
    "Pike Language Server",
    serverOptions,
    clientOptions,
  );

  // Listen for state transitions to update status bar.
  context.subscriptions.push(
    client.onDidChangeState(handleClientStateChange("init")),
  );

  log("info", "EXT", "[init] step 5/6: starting server process...");
  client.start();

  // Apply initial trace setting.
  applyTraceSetting(client);

  // step 6: register commands and notification handlers
  log("info", "EXT", "[init] step 6/6: registering commands and notification handlers");

  client.onNotification(
    "pike/errorCount",
    (params: { count: number }) => {
      setErrorCount(params.count);
    },
  );

  client.onNotification(
    "pike/resourceState",
    (params: import("../server/src/features/resourceTypes").ResourceStateNotification) => {
      setResourceState(params);
    },
  );

  client.onNotification("pike/compilerChecks", setCompilerChecks);

  // Server log lines — written to the same output channel with [SERVER] tag
  // so the format is consistent with client-side logs.
  client.onNotification(
    "pike/log",
    (params: { level: string; lines: string[] }) => {
      const level = params.level === "WARN" ? "warn"
        : params.level === "ERROR" ? "error"
        : params.level === "DEBUG" ? "debug"
        : "info";
      for (const line of params.lines) {
        log(level, "SERVER", line);
      }
    },
  );

  // Register a command that shows the output channel and resets error count.
  // The user can run this from the Command Palette to see full error details.
  context.subscriptions.push(
    vscode.commands.registerCommand("pike.showErrorLog", () => {
      outputChannel.show(true);
      setErrorCount(0); // Dismiss badge on view
    }),
  );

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
    updateStatusBarWithErrors(State.Running, count);
  });
  context.subscriptions.push({ dispose: unsubscribeErrors });

  // Update status bar with resource state (non-modal indicator).
  const unsubscribeResource = onResourceStateChange((state, detail, metrics) => {
    const label = resourceStateLabel(state);
    if (label) {
      const metricLabel = resourceMetricsLabel(metrics);
      serverStatusText = `$(server) Pike LSP (${label})`;
      drawStatusBar();
      statusBarItem.tooltip = [detail, metricLabel].filter(Boolean).join("\n");
    }
  });
  context.subscriptions.push({ dispose: unsubscribeResource });

  // The note belongs to the file in view.
  context.subscriptions.push(
    { dispose: onCompilerChecksChange(drawStatusBar) },
    vscode.window.onDidChangeActiveTextEditor(drawStatusBar),
  );

  // Restart the server when settings change or the workspace becomes trusted.
  // Guard against rapid-fire changes creating duplicate clients. None is lost:
  // settings and trust are read after the old server has stopped, and nothing
  // is awaited between that and the end of the guard.
  let restarting = false;
  const restartServer = async (reason: string): Promise<void> => {
    if (restarting) return;
    restarting = true;
    log("info", "EXT", `${reason} — restarting server...`);
    try {
      if (client) await stopClientForRestart(client);
      // The new server reports the open files again.
      resetCompilerChecks();
      client = new LanguageClient(
        "pikeLanguageServer",
        "Pike Language Server",
        serverOptions,
        {
          ...clientOptions,
          initializationOptions: getSettings(),
          // Re-apply custom error handler after restart.
          errorHandler: makeErrorHandler("SERVER"),
          // Re-share the output channel.
          outputChannel,
        },
      );
      const stateDisposable = client.onDidChangeState(handleClientStateChange("restart"));
      context.subscriptions.push(stateDisposable);

      // Re-register notification handlers on the new client.
      context.subscriptions.push(
        client.onNotification(
          "pike/errorCount",
          (params: { count: number }) => {
            setErrorCount(params.count);
          },
        ),
      );
      context.subscriptions.push(
        client.onNotification(
          "pike/resourceState",
          (params: import("../server/src/features/resourceTypes").ResourceStateNotification) => {
            setResourceState(params);
          },
        ),
      );
      context.subscriptions.push(client.onNotification("pike/compilerChecks", setCompilerChecks));
      context.subscriptions.push(
        client.onNotification(
          "pike/log",
          (params: { level: string; lines: string[] }) => {
            const level = params.level === "WARN" ? "warn"
              : params.level === "ERROR" ? "error"
              : params.level === "DEBUG" ? "debug"
              : "info";
            for (const line of params.lines) {
              log(level, "SERVER", line);
            }
          },
        ),
      );

      client.start();
      applyTraceSetting(client);
    } finally {
      restarting = false;
    }
  };
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      // pike.roxen is watched alongside pike.languageServer: both are delivered
      // as initializationOptions, so both only take effect on a restart.
      if (event.affectsConfiguration("pike.languageServer") || event.affectsConfiguration("pike.roxen")) {
        void restartServer("Settings changed");
      }
    }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => {
      void restartServer("Workspace trusted");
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

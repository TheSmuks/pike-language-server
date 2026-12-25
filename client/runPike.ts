/**
 * Pike on the user's code: a file as a task, a selection in Hilfe.
 *
 * Paths and code reach Pike as they are. Neither goes through a shell: a task
 * and a terminal here are a program with a list of arguments.
 */

import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import { hilfeInput } from "./hilfeInput";

const TASK_TYPE = "pike";
const HILFE = "Hilfe";
/** Only for looks: a terminal shows what it gets before Hilfe has taken it over, and then Hilfe shows it again. */
const HILFE_START_MS = 500;
let hilfe: vscode.Terminal | undefined;
let hilfeStarted = Promise.resolve();

/**
 * Running Pike runs the workspace's code, so it waits for the user's trust, as
 * the server does (ADR 0046).
 */
function mayRunPike(): boolean {
  if (vscode.workspace.isTrusted) return true;
  const manage = "Manage Workspace Trust";
  void vscode.window.showWarningMessage("Pike is not started, because this workspace is not trusted. Running it runs code from the workspace.", manage)
    .then((picked) => picked === manage && vscode.commands.executeCommand("workbench.trust.manage"));
  return false;
}

/** The Pike of the settings and the paths it is given, so that a program finds what the editor finds. */
function pikeCommand(): { pike: string; pathArgs: string[] } {
  const config = vscode.workspace.getConfiguration("pike.languageServer");
  const flags = (flag: string, paths: string[]): string[] => paths.flatMap((folder) => [flag, folder]);
  return {
    pike: config.get<string>("path", "pike") || "pike",
    pathArgs: [
      ...flags("-M", config.get<string[]>("modulePaths", [])),
      ...flags("-I", config.get<string[]>("includePaths", [])),
      ...flags("-P", config.get<string[]>("programPaths", [])),
    ],
  };
}

interface PikeTaskDefinition extends vscode.TaskDefinition {
  file: string;
  args?: string[];
}

/** `file` and `args` may hold variables of VS Code, such as `${file}`, when they come from tasks.json. */
function pikeTask(definition: PikeTaskDefinition, folder: vscode.WorkspaceFolder | undefined, name: string, cwd?: string): vscode.Task {
  const { pike, pathArgs } = pikeCommand();
  const execution = new vscode.ProcessExecution(pike, [...pathArgs, definition.file, ...definition.args ?? []], {
    ...(cwd !== undefined && { cwd }),
    // Whole paths in the messages, whatever the folder it runs in, and also when no folder is open.
    env: { LONG_PIKE_ERRORS: "1" },
  });
  return new vscode.Task(definition, folder ?? vscode.TaskScope.Workspace, name, TASK_TYPE, execution, "$pike-absolute");
}

const taskProvider: vscode.TaskProvider = {
  provideTasks: () => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    return folder && vscode.workspace.isTrusted
      ? [pikeTask({ type: TASK_TYPE, file: "${file}" }, folder, "run the current file")] : [];
  },
  resolveTask: (task) => {
    if (!vscode.workspace.isTrusted || typeof task.definition.file !== "string") return undefined;
    const folder = typeof task.scope === "object" ? task.scope : undefined;
    // VS Code wants the same definition back.
    return pikeTask(task.definition as PikeTaskDefinition, folder, task.name);
  },
};

/** The document of the active editor, or a message why there is none. */
function activePikeDocument(): vscode.TextDocument | undefined {
  const document = vscode.window.activeTextEditor?.document;
  if (document?.languageId === "pike") return document;
  void vscode.window.showInformationMessage("Open a Pike file first.");
  return undefined;
}

async function runFile(): Promise<void> {
  const document = activePikeDocument();
  if (!document || !mayRunPike()) return;
  // Pike reads the file. A new one gets its name here; without one there is nothing to run.
  const saved = await vscode.workspace.save(document.uri);
  if (!saved) return;
  if (saved.scheme !== "file") {
    void vscode.window.showErrorMessage("Pike can only run a file that is on disk.");
    return;
  }
  const file = saved.fsPath;
  const folder = vscode.workspace.getWorkspaceFolder(saved);
  // VS Code replaces ${...} in the arguments of every task, and one can name a command to run.
  if (file.includes("${")) {
    void vscode.window.showErrorMessage("VS Code cannot run a file with ${ in its path: it would take that for a variable.");
    return;
  }
  // Without an open folder VS Code starts a terminal in the home directory and nowhere else.
  const cwd = vscode.workspace.workspaceFolders ? folder?.uri.fsPath ?? path.dirname(file) : os.homedir();
  await vscode.tasks.executeTask(pikeTask({ type: TASK_TYPE, file }, folder, `run ${path.basename(file)}`, cwd));
}

function hilfeTerminal(document: vscode.TextDocument): vscode.Terminal {
  if (hilfe?.exitStatus === undefined && hilfe) return hilfe;
  const { pike, pathArgs } = pikeCommand();
  const folder = vscode.workspace.getWorkspaceFolder(document.uri);
  hilfe = vscode.window.createTerminal({
    name: HILFE, shellPath: pike, shellArgs: [...pathArgs, "-x", "hilfe"], isTransient: true, ...(folder && { cwd: folder.uri }),
  });
  hilfeStarted = new Promise((resolve) => { setTimeout(resolve, HILFE_START_MS); });
  return hilfe;
}

/** The selection, or the line the caret is on. */
async function sendSelectionToHilfe(): Promise<void> {
  const document = activePikeDocument();
  if (!document || !mayRunPike()) return;
  const { selection } = vscode.window.activeTextEditor!;
  const text = selection.isEmpty ? document.lineAt(selection.active.line).text : document.getText(selection);
  const terminal = hilfeTerminal(document);
  terminal.show(true);
  await hilfeStarted;
  terminal.sendText(hilfeInput(text), false);
}

export function registerPikeCommands(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.tasks.registerTaskProvider(TASK_TYPE, taskProvider),
    vscode.commands.registerCommand("pike.runFile", runFile),
    vscode.commands.registerCommand("pike.sendSelectionToHilfe", sendSelectionToHilfe),
  );
}

/**
 * The commands of the palette, the task type, the walkthrough and the buttons
 * of the message that Pike is missing, in a real VS Code.
 *
 * Each test runs the command and looks at what it left behind: a process, a
 * directory, a file that a Pike program wrote, an open tab. Names of files and
 * selections are chosen to go wrong if a shell saw them. Dialogs are answered by
 * replacing the function of `vscode.window` that shows them; the extension and
 * these tests share that object.
 */
/// <reference types="vscode" />
/// <reference types="mocha" />

import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";

const WAIT_MS_MAX = 10_000;
const TEST_MS_MAX = 60_000;
/** No slash, which cannot be in a name. Everything else that a shell acts on. */
const TRAP = "a b;'q' \"$(touch pwned)\" `touch pwned` & | > c";

let scratch = "";

export async function until<T>(what: string, ask: () => T | undefined | false | Promise<T | undefined | false>): Promise<T> {
  for (const end = Date.now() + WAIT_MS_MAX; Date.now() < end; await new Promise((next) => setTimeout(next, 50))) {
    const answer = await ask();
    if (answer) return answer;
  }
  throw new Error(`Did not happen in ${WAIT_MS_MAX} ms: ${what}`);
}

const extension = (): vscode.Extension<unknown> => vscode.extensions.all.find(({ id }) => id.includes("pike-language-server"));
const fileText = (file: string): string | undefined => fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined;

async function openFile(name: string, content: string): Promise<vscode.TextEditor> {
  const file = path.join(scratch, name);
  fs.writeFileSync(file, content);
  return vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file), { preview: false });
}

/** Run `use` while a property of the API has another value. */
async function replacing<T extends object>(target: T, key: keyof T, value: unknown, use: () => Promise<void>): Promise<void> {
  const original = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, get: () => value });
  try {
    await use();
  } finally {
    Object.defineProperty(target, key, original);
  }
}

/** Answer every message of one kind with `answer`, and keep what was said. */
export async function answering(kind: "showWarningMessage" | "showErrorMessage", answer: string | undefined, use: (said: string[]) => Promise<void>): Promise<void> {
  const said: string[] = [];
  await replacing(vscode.window, kind, async (message: string) => { said.push(message); return answer; }, () => use(said));
}

async function status(): Promise<string> {
  await vscode.commands.executeCommand("pike.showServerStatus");
  const { document } = vscode.window.activeTextEditor;
  assert.equal(document.uri.scheme, "pike-status");
  return document.getText();
}

/** The process of a server other than `before`. An open status is refreshed a moment after the command. */
const serverPid = (before = 0): Promise<number> => until("another server answers", async () => {
  const pid = Number(/process (\d+)/.exec(await status())[1]);
  return pid !== before && pid;
});

function isAlive(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

/** The exit code of the next task that ends. */
function taskEnd(): Promise<number | undefined> {
  return new Promise((resolve) => {
    const listener = vscode.tasks.onDidEndTaskProcess(({ exitCode }) => { listener.dispose(); resolve(exitCode); });
  });
}

const hilfeTerminals = (): vscode.Terminal[] => vscode.window.terminals.filter(({ name }) => name === "Hilfe");

function serverCommandTests(): void {
  const states = [
    { name: "a server that answers", stop: (_pid: number) => {} },
    { name: "a server that hangs", stop: (pid: number) => { process.kill(pid, "SIGSTOP"); } },
  ];
  for (const { name, stop } of states) {
    it(`Restart Server replaces ${name}`, async function () {
      this.timeout(TEST_MS_MAX);
      const before = await serverPid();
      stop(before);
      await vscode.commands.executeCommand("pike.restartServer");
      await serverPid(before);
      await until("the old server is gone", () => !isAlive(before));
    });

    it(`Clear Cache and Restart Server empties the cache of ${name}`, async function () {
      this.timeout(TEST_MS_MAX);
      const text = await status();
      const cache = /^Cache: +(.*)$/m.exec(text)[1];
      const other = path.join(path.dirname(cache), "other-0123456789abcdef");
      for (const directory of [cache, other]) {
        fs.mkdirSync(directory, { recursive: true });
        fs.writeFileSync(path.join(directory, "left-over"), "");
      }
      const before = await serverPid();
      stop(before);
      await vscode.commands.executeCommand("pike.clearCacheAndRestart");
      await serverPid(before);
      assert.equal(fs.existsSync(path.join(cache, "left-over")), false);
      assert.equal(fs.existsSync(path.join(other, "left-over")), true, "the cache of another workspace");
    });
  }

  it("Show Server Status says which Pike runs", async function () {
    const text = await status();
    assert.match(text, /^Pike version: +8\.0\.\d+$/m);
    assert.match(text, /^Trust: +full$/m);
    assert.ok(text.includes(vscode.workspace.workspaceFolders[0].uri.fsPath), text);
  });

  it("Copy Report for an Issue leaves out who and where", async function () {
    const folder = vscode.workspace.workspaceFolders[0].uri.fsPath;
    assert.ok((await status()).includes(folder), "the status itself has whole paths");
    await vscode.commands.executeCommand("pike.copyIssueReport");
    const report = await vscode.env.clipboard.readText();
    assert.ok(report.includes(`Extension: ${extension().packageJSON.version}\n`), report);
    assert.ok(report.includes(vscode.version), report);
    assert.match(report, /^Pike version: +8\.0\.\d+$/m);
    for (const secret of [os.homedir(), os.userInfo().username, folder]) {
      assert.equal(report.includes(secret), false, `${secret} in ${report}`);
    }
  });
}

function runFileTests(): void {
  it("Run File in Terminal saves the file and hands Pike its name as it is", async function () {
    this.timeout(TEST_MS_MAX);
    const editor = await openFile(`${TRAP}.pike`, "int main() { return 3; }\n");
    const program = 'int main(int argc, array(string) argv) { Stdio.write_file(argv[0] + ".out", "ran"); return argc; }\n';
    await editor.edit((edit) => edit.replace(new vscode.Range(0, 0, 1, 0), program));
    const ended = taskEnd();
    await vscode.commands.executeCommand("pike.runFile");
    assert.equal(await ended, 1, "one argument: the file");
    assert.equal(fileText(path.join(scratch, `${TRAP}.pike.out`)), "ran");
    assert.deepEqual(fs.readdirSync(scratch).filter((name) => name === "pwned"), []);
  });

  it("Run File in Terminal does not let VS Code replace a part of the name", async function () {
    const started: string[] = [];
    const listener = vscode.tasks.onDidStartTask(({ execution }) => started.push(execution.task.name));
    await openFile("a${command:pike.restartServer}.pike", "int main() { return 0; }\n");
    await answering("showErrorMessage", undefined, async (said) => {
      await vscode.commands.executeCommand("pike.runFile");
      assert.match(said.join(), /\$\{ in its path/);
    });
    listener.dispose();
    assert.deepEqual(started, []);
  });

  it("Run File in Terminal does not list a problem twice that the server shows already", async function () {
    this.timeout(TEST_MS_MAX);
    const { document } = await openFile("open-and-broken.pike", "int main() { return nope; }\n");
    const problems = (): string[] => vscode.languages.getDiagnostics(document.uri).map(({ message }) => message);
    await until("the server lists the problem", () => problems().length > 0);
    const before = problems();
    const ended = taskEnd();
    await vscode.commands.executeCommand("pike.runFile");
    assert.equal(await ended, 1);
    // A problem of a task arrives after its end. There is no event for one that does not.
    await new Promise((next) => setTimeout(next, 500));
    assert.deepEqual(problems(), before);
  });

  it("a pike task of tasks.json puts the errors of the file into the Problems list", async function () {
    this.timeout(TEST_MS_MAX);
    const file = path.join(scratch, "broken.pike");
    fs.writeFileSync(file, "#pragma strict_types\nint main() {\n  int unused;\n  return nope;\n}\n");
    const tasks = vscode.workspace.getConfiguration("tasks");
    await tasks.update("version", "2.0.0", vscode.ConfigurationTarget.Workspace);
    await tasks.update("tasks", [{ type: "pike", file, label: "broken", problemMatcher: "$pike" }], vscode.ConfigurationTarget.Workspace);
    try {
      const task = await until("the task is known", async () =>
        (await vscode.tasks.fetchTasks({ type: "pike" })).find(({ name }) => name === "broken"));
      const ended = taskEnd();
      await vscode.tasks.executeTask(task);
      assert.equal(await ended, 1);
      const [problem] = await until("the problem is listed", () => {
        const found = vscode.languages.getDiagnostics(vscode.Uri.file(file));
        return found.length > 0 && found;
      });
      assert.equal(problem.message, "Undefined identifier nope.");
      assert.equal(problem.range.start.line, 3);
      assert.equal(problem.severity, vscode.DiagnosticSeverity.Error);
    } finally {
      // With several folders they are in the .code-workspace file, not in a tasks.json.
      for (const key of ["tasks", "version"]) await tasks.update(key, undefined, vscode.ConfigurationTarget.Workspace);
    }
  });
}

function hilfeTests(): void {
  let count = 0;
  async function send(code: string): Promise<void> {
    // A new file each time: one that is open keeps its text for a moment when the file changes.
    const editor = await openFile(`selection-${++count}.pike`, code);
    editor.selection = new vscode.Selection(0, 0, editor.document.lineCount, 0);
    await vscode.commands.executeCommand("pike.sendSelectionToHilfe");
  }

  it("Send Selection to Hilfe hands the code over as it is, to one and the same Hilfe", async function () {
    this.timeout(TEST_MS_MAX);
    const out = path.join(scratch, "hilfe.out");
    const text = "$(touch pwned) `touch pwned` 'q' ; & | \\\"z\\\"\ttab";
    // Longer than the 1024 bytes Hilfe reads at once.
    const lines = Array.from({ length: 200 }, (_, index) => `  total += ${index}; // $(touch pwned)`);
    await send(["int total;", `string text = "${text}";`, "void add() {", ...lines, "}", "add();", ""].join("\n"));
    await send(`Stdio.write_file(${JSON.stringify(out)}, text + total);\n`);
    assert.equal(await until("Hilfe wrote the file", () => fileText(out)), "$(touch pwned) `touch pwned` 'q' ; & | \"z\"\ttab19900");
    assert.equal(hilfeTerminals().length, 1);
  });

  it("starts another Hilfe when the first is closed", async function () {
    this.timeout(TEST_MS_MAX);
    const out = path.join(scratch, "hilfe-again.out");
    for (const terminal of hilfeTerminals()) terminal.dispose();
    await until("the first is closed", () => hilfeTerminals().length === 0);
    await send(`Stdio.write_file(${JSON.stringify(out)}, "again");\n`);
    assert.equal(await until("Hilfe wrote the file", () => fileText(out)), "again");
    for (const terminal of hilfeTerminals()) terminal.dispose();
    await until("it is closed", () => hilfeTerminals().length === 0);
  });
}

function trustTests(): void {
  it("starts no Pike in a workspace that is not trusted", async function () {
    const editor = await openFile("untrusted.pike", 'int main() { Stdio.write_file("untrusted.out", "ran"); return 0; }\n');
    editor.selection = new vscode.Selection(0, 0, 0, 5);
    const started: string[] = [];
    const listener = vscode.tasks.onDidStartTask(({ execution }) => started.push(execution.task.name));
    await replacing(vscode.workspace, "isTrusted", false, () => answering("showWarningMessage", undefined, async (said) => {
      await vscode.commands.executeCommand("pike.runFile");
      await vscode.commands.executeCommand("pike.sendSelectionToHilfe");
      assert.equal(said.length, 2);
      assert.match(said[0], /not trusted/);
      assert.deepEqual((await vscode.tasks.fetchTasks({ type: "pike" })).map(({ name }) => name), []);
    }));
    listener.dispose();
    assert.deepEqual(started, []);
    assert.deepEqual(hilfeTerminals(), []);
    // The same call offers one when the workspace is trusted.
    assert.equal((await vscode.tasks.fetchTasks({ type: "pike" })).length, 1);
  });
}

function setupTests(): void {
  it("the walkthrough opens the sample as a new file", async function () {
    await vscode.commands.executeCommand("pike.openSample");
    const { document } = vscode.window.activeTextEditor;
    assert.equal(document.languageId, "pike");
    assert.equal(document.isUntitled, true);
    assert.match(document.getText(), /class Greeter/);
  });

  async function clickUnderNotFound(button: string, tab: string): Promise<void> {
    const settings = vscode.workspace.getConfiguration("pike.languageServer");
    const pike = settings.inspect("path").workspaceValue;
    try {
      await answering("showWarningMessage", button, async (said) => {
        await settings.update("path", path.join(scratch, "no-pike"), vscode.ConfigurationTarget.Workspace);
        await until("the message", () => said.some((message) => /Pike binary not found/.test(message)));
        await until("the tab", () => vscode.window.tabGroups.activeTabGroup.activeTab?.label === tab);
      });
    } finally {
      await settings.update("path", pike, vscode.ConfigurationTarget.Workspace);
    }
  }

  it('"Set path" under the message that Pike is missing opens the settings', async function () {
    this.timeout(TEST_MS_MAX);
    await clickUnderNotFound("Set path", "Settings");
  });

  it('"How to install" under the message that Pike is missing opens the walkthrough', async function () {
    this.timeout(TEST_MS_MAX);
    const { id, packageJSON } = extension();
    const opened: unknown[][] = [];
    // The tab of every walkthrough is called "Welcome", so the command is looked at too.
    const execute = vscode.commands.executeCommand;
    await replacing(vscode.commands, "executeCommand", (...args: Parameters<typeof execute>) => { opened.push(args); return execute(...args); },
      () => clickUnderNotFound("How to install", "Welcome"));
    assert.deepEqual(opened.filter(([command]) => command === "workbench.action.openWalkthrough").map((args) => args[1]),
      [`${id}#${packageJSON.contributes.walkthroughs[0].id}`]);
  });
}

/** The extension's default for `files.readonlyInclude`: the permissions of the file alone do not stop VS Code (ADR 0064). */
function cSymbolPageTests(): void {
  it("Go to Definition on a symbol implemented in C opens a page that cannot be typed into", async function () {
    this.timeout(TEST_MS_MAX);
    const { document, selection } = await openFile("c_symbol.pike", "int n = sizeof(\"a\");\n");
    const page = await until("a definition", async () => {
      const [found] = await vscode.commands.executeCommand<vscode.Location[]>("vscode.executeDefinitionProvider", document.uri, selection.start.translate(0, 10));
      return found?.uri;
    });
    assert.match(page.path, /\/pike-lsp\/c-symbols\/8\.0\.\d+\/sizeof\.md$/);

    const type = async (uri: vscode.Uri): Promise<boolean> => {
      const editor = await vscode.window.showTextDocument(uri);
      const before = editor.document.getText();
      await vscode.commands.executeCommand("type", { text: "typed" });
      return editor.document.getText() !== before;
    };
    assert.equal(await type(page), false);
    assert.equal(await type(document.uri), true, "typing works in a file that is not read-only");
    await vscode.commands.executeCommand("workbench.action.files.revert");
  });
}

export function describeCommands(): void {
  describe("Pike Language Server — Commands", function () {
    before(() => { scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "commands-"))); });
    after(async () => {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      fs.rmSync(scratch, { recursive: true, force: true });
    });
    serverCommandTests();
    runFileTests();
    hilfeTests();
    trustTests();
    setupTests();
    cSymbolPageTests();
  });
}

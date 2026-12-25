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

async function until<T>(what: string, ask: () => T | undefined | false | Promise<T | undefined | false>): Promise<T> {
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
async function answering(kind: "showWarningMessage" | "showErrorMessage", answer: string | undefined, use: (said: string[]) => Promise<void>): Promise<void> {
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
    assert.ok((await status()).includes(os.homedir()), "the status itself has whole paths");
    await vscode.commands.executeCommand("pike.copyIssueReport");
    const report = await vscode.env.clipboard.readText();
    assert.ok(report.includes(`Extension: ${extension().packageJSON.version}\n`), report);
    assert.ok(report.includes(vscode.version), report);
    assert.match(report, /^Pike version: +8\.0\.\d+$/m);
    for (const secret of [os.homedir(), os.userInfo().username, vscode.workspace.workspaceFolders[0].uri.fsPath]) {
      assert.equal(report.includes(secret), false, `${secret} in ${report}`);
    }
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
  });
}

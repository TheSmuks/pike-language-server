/**
 * "Pike: Check Workspace" and the Problems list, in a real VS Code (ADR 0064).
 *
 * VS Code asks for the diagnostics of a file in a tab, and is pushed those of
 * the others. It keeps the two apart and lists both, so a server that does both
 * for one file shows each problem twice. That VS Code does ask was seen by
 * pushing to asked files too: the second test then counts two.
 */
/// <reference types="vscode" />
/// <reference types="mocha" />

import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";

const WAIT_MS_MAX = 20_000;
const TEST_MS_MAX = 60_000;

const BASE = "int size(string name) { return sizeof(name); }\n";
const OTHER_BASE = "int size(string name, int unit) { return sizeof(name) * unit; }\n";
const SUB = 'inherit "base.pike";\nint twice(string name) {\n  return 2 * size(name);\n}\n';
/** pike: sub.pike:3:Too few arguments to size (got 1). */
const FOUND = [{ line: 2, code: "too-few-arguments" }];

let scratch = "";
const uriOf = (name: string): vscode.Uri => vscode.Uri.file(path.join(scratch, name));

function listed(uri: vscode.Uri): object[] {
  return vscode.languages.getDiagnostics(uri).map(({ range, code }) =>
    ({ line: range.start.line, code: typeof code === "object" ? code.value : code }));
}

async function becomes(uri: vscode.Uri, wanted: object[]): Promise<void> {
  const deadline = Date.now() + WAIT_MS_MAX;
  while (Date.now() < deadline && JSON.stringify(listed(uri)) !== JSON.stringify(wanted)) await pause(50);
  assert.deepEqual(listed(uri), wanted);
}

const pause = (ms: number): Promise<void> => new Promise((next) => setTimeout(next, ms));

export function describeCheckWorkspace(): void {
  describe("Pike Language Server — Check Workspace", function () {
    before(() => {
      scratch = fs.mkdtempSync(path.join(vscode.workspace.workspaceFolders[0].uri.fsPath, "check-"));
      fs.writeFileSync(path.join(scratch, "base.pike"), OTHER_BASE);
      fs.writeFileSync(path.join(scratch, "sub.pike"), SUB);
    });
    after(async () => {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      fs.rmSync(scratch, { recursive: true, force: true });
    });

    it("lists the problem of a file that is not open, until its cause is saved right", async function () {
      this.timeout(TEST_MS_MAX);
      const sub = uriOf("sub.pike");
      const editor = await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uriOf("base.pike")), { preview: false });
      await pause(2_000);
      assert.deepEqual(listed(sub), [], "before the check");
      const answer = await vscode.commands.executeCommand<{ text: string }>("pike.checkWholeWorkspace");
      assert.match(answer.text, /^Checked \d+ Pike files: /);
      await becomes(sub, FOUND);
      assert.ok(vscode.workspace.textDocuments.every(({ uri }) => uri.fsPath !== sub.fsPath), "it is still not open");

      await editor.edit((edit) => edit.replace(new vscode.Range(0, 0, 1, 0), BASE));
      await editor.document.save();
      await becomes(sub, []);
      await editor.edit((edit) => edit.replace(new vscode.Range(0, 0, 1, 0), OTHER_BASE));
      await editor.document.save();
    });

    it("lists each problem once when the file is opened, with what the check found", async function () {
      this.timeout(TEST_MS_MAX);
      await vscode.commands.executeCommand("pike.checkWholeWorkspace");
      const sub = uriOf("sub.pike");
      await becomes(sub, FOUND);
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(sub), { preview: false });
      // The live ones, asked for, take the place of what was pushed.
      await pause(3_000);
      await becomes(sub, FOUND);
    });
  });
}

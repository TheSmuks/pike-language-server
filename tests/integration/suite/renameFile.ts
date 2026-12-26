/**
 * Renaming a file in a real VS Code updates the lines that name it (ADR 0066).
 *
 * `workspace.applyEdit` with a file rename is what the explorer does too: VS
 * Code asks the extension first, applies its edits and then renames. A rename
 * through `workspace.fs` asks nobody.
 */
/// <reference types="vscode" />
/// <reference types="mocha" />

import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { answering, until } from "./commands";

const TEST_MS_MAX = 60_000;

let scratch = "";
const uriOf = (name: string): vscode.Uri => vscode.Uri.file(path.join(scratch, name));

async function rename(from: string, to: string): Promise<void> {
  const edit = new vscode.WorkspaceEdit();
  edit.renameFile(uriOf(from), uriOf(to));
  assert.equal(await vscode.workspace.applyEdit(edit), true);
  assert.deepEqual([fs.existsSync(uriOf(from).fsPath), fs.existsSync(uriOf(to).fsPath)], [false, true]);
}

const textOf = async (name: string): Promise<string> => (await vscode.workspace.openTextDocument(uriOf(name))).getText();

export function describeRenameFile(): void {
  describe("Pike Language Server — renaming a file", function () {
    before(() => {
      scratch = fs.mkdtempSync(path.join(vscode.workspace.workspaceFolders[0].uri.fsPath, "rename-"));
      const files = {
        "dog.pike": "int age = 4;\n", "main.pike": '// dog.pike\ninherit "dog.pike";\nint f() { return age; }\n',
        "bull.pike": "int age = 6;\n", "herd.pike": 'inherit "bull";\n',
        "listed.pike": "int age = 5;\n", "list.pike": 'inherit "listed.pike";\narray(string) all = ({ "listed.pike" });\n',
      };
      for (const [name, text] of Object.entries(files)) fs.writeFileSync(uriOf(name).fsPath, text);
    });
    after(async () => {
      await vscode.workspace.saveAll();
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      fs.rmSync(scratch, { recursive: true, force: true });
    });

    it("updates the inherit of a file that is not open, and Go to Definition follows it", async function () {
      this.timeout(TEST_MS_MAX);
      await answering("showWarningMessage", undefined, async (said) => {
        await rename("dog.pike", "lynx.pike");
        assert.equal(await textOf("main.pike"), '// dog.pike\ninherit "lynx.pike";\nint f() { return age; }\n');
        assert.deepEqual(said, []);
      });
      await until("Go to Definition leads to the new file", async () => {
        const found = await vscode.commands.executeCommand<Array<vscode.Location | vscode.LocationLink>>(
          "vscode.executeDefinitionProvider", uriOf("main.pike"), new vscode.Position(2, 18));
        return found.some((each) => ("targetUri" in each ? each.targetUri : each.uri).fsPath === uriOf("lynx.pike").fsPath);
      });
    });

    it("updates the lines it is sure of, and names the place that it is not sure of", async function () {
      this.timeout(TEST_MS_MAX);
      await answering("showWarningMessage", undefined, async (said) => {
        await rename("listed.pike", "named.pike");
        await until("the message", () => said.length > 0);
        assert.equal(said.length, 1);
        assert.match(said[0], /^Lines that may name listed\.pike too were not updated\. .*list\.pike:2:25 has "listed\.pike" in a string/);
      });
      assert.equal(await textOf("list.pike"), 'inherit "named.pike";\narray(string) all = ({ "listed.pike" });\n');
    });

    it("updates no line for a name that does not fit, and says why", async function () {
      this.timeout(TEST_MS_MAX);
      const before = await textOf("herd.pike");
      await answering("showWarningMessage", undefined, async (said) => {
        await rename("bull.pike", "ox.pike.pike");
        await until("the message", () => said.length > 0);
        assert.deepEqual(said, ['The lines that name bull.pike were not updated. Pike does not find the file as "ox.pike", without the extension.']);
      });
      assert.equal(await textOf("herd.pike"), before);
    });
  });
}

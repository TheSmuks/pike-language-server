/** The way from no Pike to a first program that runs: the walkthrough, and the message that leads to it. */

import * as vscode from "vscode";

const SET_PATH = "Set path";
const HOW_TO_INSTALL = "How to install";
let walkthroughId = "";

export function registerPikeSetup(context: vscode.ExtensionContext): void {
  walkthroughId = `${context.extension.id}#pike.gettingStarted`;
  context.subscriptions.push(
    // Behind a button of the walkthrough. Not a file of the extension: the user may change it, and saves it where they like.
    vscode.commands.registerCommand("pike.openSample", async () => {
      const sample = vscode.Uri.joinPath(context.extensionUri, "client", "walkthrough", "hello.pike");
      const content = new TextDecoder().decode(await vscode.workspace.fs.readFile(sample));
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ language: "pike", content }));
    }),
  );
}

/** The server did not find Pike and leaves it to the extension to say so (ADR 0063). */
export async function showPikeNotFound(message: string): Promise<void> {
  const picked = await vscode.window.showWarningMessage(message, SET_PATH, HOW_TO_INSTALL);
  if (picked === SET_PATH) {
    await vscode.commands.executeCommand("workbench.action.openSettings", "@id:pike.languageServer.path");
  } else if (picked === HOW_TO_INSTALL) {
    await vscode.commands.executeCommand("workbench.action.openWalkthrough", walkthroughId, false);
  }
}

/** The status bar item: what the server is doing, and why the file in view may have no compiler errors. */

import * as vscode from "vscode";
import { State } from "vscode-languageclient/node";
import { compilerChecksNote } from "./compilerChecksState";
import { onResourceStateChange, resourceMetricsLabel, resourceStateLabel } from "./resourceNotificationState";

export const statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, /* priority */ 99);

/** What the server is doing; the note about compiler checks is added when it is drawn. */
let serverStatusText = "";

/** Draw the status bar, and say why the file in view has no compiler errors (ADR 0046, ADR 0050). */
export function drawStatusBar(): void {
  const activeUri = vscode.window.activeTextEditor?.document.uri.toString();
  statusBarItem.text = serverStatusText + compilerChecksNote(vscode.workspace.isTrusted, activeUri);
}

/** Update the status bar to reflect server state and optional error count. */
export function updateStatusBar(state: State, errorCount = 0): void {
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

/** Name a resource state worth knowing about. Nothing pops up. */
export const showResourceState: Parameters<typeof onResourceStateChange>[0] = (state, detail, metrics) => {
  const label = resourceStateLabel(state);
  if (!label) return;
  serverStatusText = `$(server) Pike LSP (${label})`;
  drawStatusBar();
  statusBarItem.tooltip = [detail, resourceMetricsLabel(metrics)].filter(Boolean).join("\n");
};

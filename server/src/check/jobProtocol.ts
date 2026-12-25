/** What the server and the process that checks its workspace say to each other (ADR 0064). */

import type { Diagnostic } from "vscode-languageserver-types";
import type { PublishDiagnosticsClientCapabilities } from "vscode-languageserver-protocol";
import type { Settings } from "../settings";
import type { FilesToCheck } from "./files";
import type { NotChecked } from "./notChecked";

/** Opening a file asks Pike for its documentation, then for its mistakes; the server's own work is the rest. */
export const COMPILES_PER_FILE_MAX = 3;

/** The word on the command line that starts it. Not for users: `check` is. */
export const JOB_ARGUMENT = "check-workspace";

export interface WorkspaceJob {
  folders: string[];
  /** Check only these, of what a walk through the folders still finds. */
  paths?: string[];
  filesMax: number;
  settings: Settings;
  isTrusted: boolean;
  /** What the client can show, so that nothing has to be taken out later. */
  shows: PublishDiagnosticsClientCapabilities;
}

export interface FileAnswer {
  kind: "file";
  path: string;
  uri: string;
  diagnostics: Diagnostic[];
  /** The severity of each that was found, also of those that the list leaves out. */
  found: number[];
  notChecked?: Omit<NotChecked, "path">;
  uses: string[] | null;
}

/** All files that are going to be checked, and what is passed by. */
export interface FilesAnswer extends FilesToCheck { kind: "files" }

export type JobAnswer =
  | FilesAnswer
  | FileAnswer
  /** Nothing, or nothing more, will be checked. */
  | { kind: "cannot"; reason: string }
  | { kind: "done" };

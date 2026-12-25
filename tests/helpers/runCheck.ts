/** Run `pike-language-server check` as a user does: a process, its two outputs and its exit status. */

import { spawn } from "node:child_process";
import { resolve } from "node:path";
import type { Diagnostic } from "vscode-languageserver-types";

export const REPOSITORY = resolve(import.meta.dir, "..", "..");

/** PIKE_LSP_SERVER points the same tests at a built server/dist/server.mjs. */
export const SERVER = process.env.PIKE_LSP_SERVER
  ? ["node", process.env.PIKE_LSP_SERVER]
  : ["bun", resolve(REPOSITORY, "server", "src", "main.ts")];

export interface CheckRun { status: number | null; stdout: string; stderr: string }

export function runCheck(args: string[], cwd: string, env: Record<string, string> = {}): Promise<CheckRun> {
  return run([...SERVER, "check", ...args], cwd, env);
}

export async function run([command, ...args]: string[], cwd: string, env: Record<string, string> = {}): Promise<CheckRun> {
  // stdin stays open, as in a terminal: a server that started instead would wait there, and be killed.
  const child = spawn(command, args, { cwd, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...env }, timeout: 60_000 });
  let stdout = "", stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
  const status = await new Promise<number | null>((done, fail) => { child.on("error", fail).on("close", done); });
  return { status, stdout, stderr };
}

export interface JsonReport {
  exitStatus: number;
  pikeVersion: string;
  summary: Record<string, number>;
  notChecked: { path: string; kind: string; reason: string; lines?: number[]; isFailure: boolean }[];
  files: { path: string; uri: string; diagnostics: Diagnostic[]; hidden?: number }[];
}

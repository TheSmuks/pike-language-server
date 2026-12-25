/**
 * Starts this same program a second time, to check files (ADR 0064).
 *
 * It starts no Pike itself, so it does not ask the trust gate: the job says
 * whether the other process may, and that one closes its own gate first.
 */

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { COMPILES_PER_FILE_MAX, JOB_ARGUMENT, type FileAnswer, type FilesAnswer, type JobAnswer, type WorkspaceJob } from "../check/jobProtocol";
import { getEmbeddedAssets } from "../embeddedAssets";

/** On top of what one file may take. Starting takes about half a second. */
const SILENCE_MS_MORE = 10_000;
/** It ends when its stdin closes. One that hangs does not notice. */
const END_MS_MAX = 2_000;
const STDERR_CHARACTERS_KEPT = 2_000;

export type JobEnd = { kind: "done" } | { kind: "stopped" } | { kind: "cannot"; reason: string };

export interface JobProcess {
  /** Resolves when the process is gone, and never rejects. */
  ended: Promise<JobEnd>;
  stop(): void;
}

/** The command line of this program. `server.mjs` and `server.js` are main.ts with all it needs. */
function ownProgram(): string[] {
  // A compiled binary has no files: it is its own runtime.
  if (getEmbeddedAssets().pikeRuntime) return [process.execPath];
  const self = fileURLToPath(import.meta.url);
  const main = self.endsWith(".ts") ? fileURLToPath(new URL("../main.ts", import.meta.url)) : self;
  // Not --inspect: the port is taken.
  const memory = process.execArgv.filter((argument) => argument.startsWith("--max-old-space-size"));
  return [process.execPath, ...memory, main];
}

/** Tests give the options. */
export function startJob(
  job: WorkspaceJob, onAnswer: (answer: FilesAnswer | FileAnswer) => void,
  { program = ownProgram(), silenceMsMore = SILENCE_MS_MORE }: { program?: string[]; silenceMsMore?: number } = {},
): JobProcess {
  const [command, ...args] = program;
  const child = spawn(command, [...args, JOB_ARGUMENT], { stdio: "pipe", windowsHide: true });
  let end: JobEnd | undefined;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  const finish = (reason: JobEnd): void => {
    end ??= reason;
    child.stdin.end();
    killTimer ??= setTimeout(() => child.kill("SIGKILL"), END_MS_MAX);
  };
  const silenceMs = COMPILES_PER_FILE_MAX * job.settings.workerRequestTimeoutMs + silenceMsMore;
  const silence = setTimeout(() => finish({ kind: "cannot", reason: `it gave no sign of life for ${silenceMs / 1000} s` }), silenceMs);
  createInterface({ input: child.stdout }).on("line", (line) => {
    silence.refresh();
    if (end) return;
    const answer = readAnswer(line);
    if (answer.kind === "done" || answer.kind === "cannot") finish(answer);
    else onAnswer(answer);
  });
  const stderr = lastWords(child);
  const ended = new Promise<JobEnd>((resolve) => {
    const over = (reason: string): void => {
      clearTimeout(silence);
      clearTimeout(killTimer);
      resolve(end ?? { kind: "cannot", reason });
    };
    child.on("error", (error) => over(`its process does not start: ${error.message}`));
    child.on("close", (status, signal) => over(`its process ended (${signal ?? status}) ${stderr()}`.trim()));
  });
  // It may be gone before it has read the job. What became of it is said by "close".
  child.stdin.on("error", () => {});
  child.stdin.write(`${JSON.stringify(job)}\n`);
  return { ended, stop: () => finish({ kind: "stopped" }) };
}

function readAnswer(line: string): JobAnswer {
  try {
    return JSON.parse(line) as JobAnswer;
  } catch {
    return { kind: "cannot", reason: `its process wrote something else than an answer: ${line.slice(0, 200)}` };
  }
}

/** The end of what the process wrote for people: its reason, if it broke. */
function lastWords(child: ChildProcessWithoutNullStreams): () => string {
  let words = "";
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => { words = (words + chunk).slice(-STDERR_CHARACTERS_KEPT); });
  return () => words;
}

/**
 * The process that checks a workspace for the server (ADR 0065): `check`, with
 * its answers one by one.
 *
 * The first line on stdin is the job. The answers are lines of JSON on stdout.
 * The server ends the process by closing stdin, and so does the server's own
 * end, whatever its reason.
 */

import { existsSync } from "node:fs";
import { constants, getPriority, setPriority } from "node:os";
import { createInterface } from "node:readline";
import { setPikeTrust } from "../features/pikeTrust";
import type { JobAnswer, WorkspaceJob } from "./jobProtocol";
import { findFiles, isFoundFrom, TooManyFiles, type FilesToCheck } from "./files";
import type { NotChecked } from "./notChecked";
import { CannotCheck } from "./options";
import { CheckSession } from "./session";

let session: CheckSession | undefined;
let filesMax = 0;
const LOWEST_PRIORITY = constants.priority.PRIORITY_LOW;

export function runWorkspaceJob(): void {
  // Stdout has the answers only. The server's own code logs with console.debug.
  console.log = console.info = console.debug = console.error;
  for (const event of ["uncaughtException", "unhandledRejection"]) process.on(event, endWith);
  const lines = createInterface({ input: process.stdin });
  lines.once("line", (line) => { work(JSON.parse(line) as WorkspaceJob).then(end, endWith); });
  lines.once("close", end);
}

async function work(job: WorkspaceJob): Promise<void> {
  // Before anything else: from here on nothing in this process can start Pike.
  setPikeTrust(job.isTrusted ? "full" : "syntaxOnly");
  ({ filesMax } = job);
  // Pike is started from here and takes it over. On top of what the server has: nobody may ask for more.
  setPriority(Math.min(LOWEST_PRIORITY, getPriority() + job.settings.workerNiceValue));
  const found = filesOf(job);
  await say({ kind: "files", ...found });
  if (found.files.length > 0) {
    session = CheckSession.create({ ...job, settings: { ...job.settings, workerNiceValue: 0 } });
    await session.start();
    for (const path of found.files) await say({ kind: "file", ...await session.check(path) });
  }
  await say({ kind: "done" });
}

/** Of each folder by its own rules. A folder can lie in another one. */
function filesOf({ folders, paths, settings: { indexIgnoreGlobs: ignoreGlobs } }: WorkspaceJob): FilesToCheck {
  if (paths) {
    const isStill = (path: string): boolean => existsSync(path) && folders.some((root) => isFoundFrom(root, path, ignoreGlobs));
    return { files: paths.filter(isStill), notChecked: [] };
  }
  const files = new Set<string>();
  const notChecked = new Map<string, NotChecked>();
  for (const root of folders) {
    const found = findFiles({ paths: [root], root, filesMax: filesMax - files.size, ignoreGlobs });
    for (const file of found.files) files.add(file);
    for (const entry of found.notChecked) notChecked.set(entry.path, entry);
  }
  return { files: [...files].sort(), notChecked: [...notChecked.values()] };
}

/** Resolves when the line has left, so that a slow reader does not fill the memory of this process. */
function say(answer: JobAnswer): Promise<void> {
  return new Promise((done, fail) => {
    process.stdout.write(`${JSON.stringify(answer)}\n`, (error) => error ? fail(error) : done());
  });
}

function endWith(error: unknown): void {
  const reason = error instanceof TooManyFiles
    ? `it has more Pike files than one check takes, which is ${filesMax}. Leave folders out with pike.languageServer.indexing.ignoreGlobs, or open a smaller folder`
    : error instanceof CannotCheck ? error.message
    : error instanceof Error ? error.stack ?? error.message : String(error);
  void say({ kind: "cannot", reason }).then(end, end);
}

function end(): never {
  try {
    session?.stop();
  } finally {
    process.exit(0);
  }
}

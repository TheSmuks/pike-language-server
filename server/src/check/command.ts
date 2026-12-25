/**
 * `pike-language-server check`: the editor's diagnostics for a tree (ADR 0060).
 *
 * Exit status: 0 nothing as bad as `--fail-on`, 1 something is, 2 the command
 * was wrong or some of the answer is missing. A missing answer wins over a
 * finding, and is never 0.
 */

import { writeSync } from "node:fs";
import { assertPikeAllowed, setPikeTrust } from "../features/pikeTrust";
import { SERVER_VERSION } from "../version";
import { filesToCheck } from "./files";
import { failsCheck, type NotChecked } from "./notChecked";
import { CannotCheck, readOptions, type CheckOptions } from "./options";
import { asJson, asText, countBySeverity, notCheckedLines, type Report } from "./report";
import { asSarif } from "./sarif";
import { CheckSession, SHOWS_ALL, type CheckedFile } from "./session";

const STDOUT = 1, STDERR = 2;
const FOUND_NOTHING = 0, FOUND = 1, COULD_NOT_CHECK = 2;

const NOT_TRUSTED = `Nothing was checked, and Pike was not started.
Compiling Pike code runs parts of it: compile-time assertions, and the modules
it loads. If you trust the code in this folder, run the command with --trust.`;

const RENDER = { text: asText, json: asJson, sarif: asSarif } as const;

/** Run the command and end the process. */
export async function runCheck(args: string[]): Promise<never> {
  // The report alone goes to stdout. The server's own code logs with console.debug.
  console.log = console.info = console.debug = console.error;
  // Node's own status for these is 1, which here means "found something".
  for (const event of ["uncaughtException", "unhandledRejection"]) process.on(event, endWith);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => endWith(new CannotCheck(`stopped by ${signal}`)));
  try {
    const { status, output } = await check(args);
    await writeAll(STDOUT, output);
    return end(status);
  } catch (error) {
    return endWith(error);
  }
}

/**
 * All of it, or an error. `process.stdout` is no help: a pipe takes 64 KB at a
 * time, `process.exit()` does not wait for the rest, and Bun, which the native
 * binary runs on, says nothing when the reader leaves before the end.
 */
async function writeAll(descriptor: number, text: string): Promise<void> {
  const bytes = Buffer.from(text, "utf8");
  let written = 0;
  // Ends with the text, or with the error that the reader is gone.
  while (written < bytes.length) {
    try {
      written += writeSync(descriptor, bytes, written);
    } catch (error) {
      // The pipe is full, and was opened by a program that does not want to wait on it.
      if ((error as NodeJS.ErrnoException).code !== "EAGAIN") throw error;
      await new Promise((next) => setTimeout(next, 10));
    }
  }
}

/** Ended in every way the process can end, or Pike would stay behind. */
let session: CheckSession | undefined;

function endWith(error: unknown): never {
  const text = error instanceof CannotCheck ? error.message : error instanceof Error ? error.stack ?? error.message : String(error);
  process.stderr.write(`pike-language-server check: ${text}\n`);
  return end(COULD_NOT_CHECK);
}

function end(status: number): never {
  try {
    session?.stop();
  } finally {
    process.exit(status);
  }
}

async function check(args: string[]): Promise<{ status: number; output: string }> {
  const startedAt = performance.now();
  const cwd = process.cwd();
  const options = await readOptions(args, cwd);
  assertTrusted(options);
  const { root, settings, filesMax } = options;
  const { files, notChecked: passedBy } = filesToCheck({ paths: options.paths, root, filesMax, ignoreGlobs: settings.indexIgnoreGlobs });
  session = CheckSession.create({ folders: [root], settings, isTrusted: options.isTrusted, shows: SHOWS_ALL });
  await session.start();
  const checked: CheckedFile[] = [];
  for (const file of files) checked.push(await session.check(file));

  const notChecked = [...checked.flatMap(({ path, notChecked: why }) => why ? [{ path, ...why }] : []), ...passedBy]
    .map((entry: NotChecked) => ({ ...entry, reason: withWayOut(entry), isFailure: failsCheck(entry, options) }));
  const report: Report = {
    cwd, root, files: checked, notChecked, serverVersion: SERVER_VERSION, pikeVersion: session.pikeVersion,
    exitStatus: notChecked.some(({ isFailure }) => isFailure) ? COULD_NOT_CHECK : exitStatus(checked, options),
  };
  await writeAll(STDERR, summary(report, options, performance.now() - startedAt));
  return { status: report.exitStatus, output: RENDER[options.format](report) };
}

/** The reason, and the option for a user who can live with it. An editor shows the reason too, and has no options. */
function withWayOut({ kind, reason }: NotChecked): string {
  return kind === "roxen" || kind === "roxen-lines" ? `${reason} (--allow-roxen accepts that)` : reason;
}

/** The gate of the server decides (ADR 0046). It stays closed for the rest of the process if this is ever passed by. */
function assertTrusted({ isTrusted }: CheckOptions): void {
  setPikeTrust(isTrusted ? "full" : "syntaxOnly");
  try {
    assertPikeAllowed();
  } catch {
    throw new CannotCheck(NOT_TRUSTED);
  }
}

function exitStatus(files: CheckedFile[], { failOn }: CheckOptions): number {
  // LSP counts severities from the worst, 1, on.
  return files.some(({ found }) => found.some((severity) => severity <= failOn)) ? FOUND : FOUND_NOTHING;
}

function summary(report: Report, { format }: CheckOptions, tookMs: number): string {
  const { files, notChecked, pikeVersion } = report;
  const counts = countBySeverity(files);
  const checked = files.filter((file) => file.notChecked === undefined).length;
  // In the text they are part of the report.
  const lines = format === "text" ? [] : notCheckedLines(report);
  lines.push(`${checked} of ${files.length} files checked with Pike ${pikeVersion} in ${(tookMs / 1000).toFixed(1)} s: `
    + `${counts.error} errors, ${counts.warning} warnings, ${counts.information} notes, ${counts.hint} hints`
    + (notChecked.length > 0 ? `; not checked: ${notChecked.length}` : ""));
  return lines.map((line) => `${line}\n`).join("");
}

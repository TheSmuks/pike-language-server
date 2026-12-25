/**
 * What a user, or whoever reads their bug report, needs to know about this
 * server: which Pike it uses, where it looks for files, and how it is doing.
 *
 * Text, so that every editor can show the answer as it is.
 */

import type { ServerContext } from "../serverContext";
import { SERVER_VERSION } from "../version";
import { currentUser, pathRedactor } from "../util/redactPaths";
import { getCachePath } from "./cachePaths";
import { isPikeAllowed } from "./pikeTrust";
import { PikeUnavailableError, type PikeWorker } from "./pikeWorker";

/** A Pike that hangs is worth a line in the status, and must not hold it up. */
const PIKE_ANSWER_MS_MAX = 2_000;
const NONE = "(none)";

const megabytes = (bytes: number): string => `${Math.round(bytes / 1024 / 1024)} MB`;

/** Never asks where trust forbids it: the question would start Pike (ADR 0046). */
async function pikeVersion(worker: PikeWorker): Promise<string> {
  if (!isPikeAllowed()) return "not started, because the workspace is not trusted";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<string>((done) => {
    timer = setTimeout(done, PIKE_ANSWER_MS_MAX, `no answer in ${PIKE_ANSWER_MS_MAX / 1000} s`);
  });
  const answer = worker.ping().then(
    ({ pike_version: version }) => version || "unknown",
    (error: unknown) => error instanceof PikeUnavailableError ? "not found" : "does not run; the log says why",
  );
  const version = await Promise.race([answer, limit]);
  clearTimeout(timer);
  return version;
}

function roxenLine({ index, settings }: ServerContext, show: (path: string) => string): string {
  if (settings.current.roxenMode === "off") return "off";
  const found = index.roxenPaths;
  return `${settings.current.roxenMode}, ${found ? `version ${found.version} in ${show(found.roxenHome)}` : "no installation found"}`;
}

/** With `redact`, as it may be posted in public. */
export async function serverStatus(ctx: ServerContext, redact: boolean): Promise<string> {
  const { index, resourceConfig, settings } = ctx;
  const { pikeHome, modulePaths, includePaths, programPaths } = index.pikePaths;
  const folders = [index.workspaceRoot].flat().filter(Boolean);
  const show = redact ? pathRedactor({ folders, pikeHome, ...currentUser() }) : (path: string) => path;
  const list = (paths: readonly string[]): string => paths.filter(Boolean).map(show).join("\n") || NONE;
  const files = index.getAllEntries();
  const { heapUsed, rss } = process.memoryUsage();
  const lines: [name: string, value: string][] = [
    ["Server", `${SERVER_VERSION}, process ${process.pid}, up ${Math.round(process.uptime())} s`],
    ["System", `${process.platform} ${process.arch}, Node.js ${process.versions.node}`],
    ["Trust", isPikeAllowed() ? "full" : "syntaxOnly: Pike is never started"],
    ["Pike", show(settings.current.pikeBinaryPath)],
    ["Pike version", await pikeVersion(ctx.worker)],
    ["Pike home", list([pikeHome])],
    ["Workspace", list(folders)],
    ["Module paths", list(modulePaths)],
    ["Include paths", list(includePaths)],
    ["Program paths", list(programPaths)],
    ["Roxen", roxenLine(ctx, show)],
    ["Indexing", resourceConfig.indexing.mode],
    ["Index", `${files.length} files, ${files.filter(({ symbolTable }) => symbolTable).length} of them in memory`],
    ["Cache", folders.length > 0 ? show(getCachePath(index.workspaceRoot)) : NONE],
    ["Memory", `heap ${megabytes(heapUsed)} of ${resourceConfig.memory.budgetMb} MB, process ${megabytes(rss)}`],
  ];
  const width = Math.max(...lines.map(([name]) => name.length)) + 2;
  return lines.map(([name, value]) => `${`${name}:`.padEnd(width)}${value.replaceAll("\n", `\n${" ".repeat(width)}`)}`).join("\n");
}

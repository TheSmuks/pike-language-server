/**
 * `workspace/executeCommand`: the status of the server, and clearing its cache.
 *
 * Method: a real server process, because clearing the cache switches it off for
 * the rest of the process. A session that opens a file and ends writes a cache;
 * the sessions after it are looked at. Pike is started through a wrapper that
 * logs each start, as in trustGate.test.ts.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { getCachePath } from "../../server/src/features/cachePaths";
import { SERVER_COMMANDS } from "../../server/src/serverCommands";
import type { WorkspaceRoot } from "../../server/src/util/workspaceFolders";
import { PIKE_BINARY, pikeAvailable } from "../helpers/pikeAvailable";
import { startStdioServer, type StdioServer } from "../helpers/stdioClient";

const SOURCE = "int main() { return 0; }\n";
const TIMEOUT_MS = 60_000;

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "server-commands-")));
const home = join(scratch, "alice");
const workspace = join(home, "secretproject");
/** A second folder. Its name, too, says something about the user. */
const second = join(home, "otherclient");
const twoFolders = { workspaceFolders: [workspace, second].map((folder) => ({ uri: pathToFileURL(folder).href, name: "x" })) };
const cacheHome = join(home, ".cache");
const pikeStarts = join(scratch, "pike-starts.log");
const pikeWrapper = join(scratch, "pike-wrapper");
const hangingPike = join(scratch, "pike-hanging");
const program = pathToFileURL(join(workspace, "main.pike")).href;

function writeScript(file: string, lines: string[]): void {
  writeFileSync(file, ["#!/bin/sh", ...lines, ""].join("\n"));
  chmodSync(file, 0o755);
}

beforeAll(() => {
  for (const folder of [workspace, second]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(workspace, "main.pike"), SOURCE);
  writeScript(pikeWrapper, [`echo "$*" >> "${pikeStarts}"`, `exec "${PIKE_BINARY}" "$@"`]);
  writeScript(hangingPike, [`case "$1" in --*) exec "${PIKE_BINARY}" "$@";; esac`, "exec sleep 30"]);
});
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** Run `use` in a server that has the program open, and end the server. */
async function withServer<T>(use: (server: StdioServer) => Promise<T>, options: Record<string, unknown> = {}, root: object = { rootUri: pathToFileURL(workspace).href }): Promise<T> {
  const server = await startStdioServer({
    cacheHome, initialize: { ...root, initializationOptions: { pikeBinaryPath: pikeWrapper, ...options } },
  });
  try {
    server.open(program, SOURCE);
    await server.client.sendRequest("textDocument/documentSymbol", { textDocument: { uri: program } });
    await server.client.sendRequest("textDocument/definition", { textDocument: { uri: program }, position: { line: 0, character: 5 } });
    return await use(server);
  } finally {
    await server.stop();
  }
}

const run = <T>(server: StdioServer, command: string, ...args: unknown[]): Promise<T> =>
  server.client.sendRequest<T>("workspace/executeCommand", { command, arguments: args });

/** The value of one line of the status, with the lines that continue it. */
function field(status: string, name: string): string[] {
  const lines = status.split("\n");
  const start = lines.findIndex((line) => line.startsWith(`${name}:`));
  expect(start, `${name} in:\n${status}`).toBeGreaterThanOrEqual(0);
  const next = lines.findIndex((line, index) => index > start && /^\S/.test(line));
  return lines.slice(start, next < 0 ? undefined : next).map((line, index) => (index === 0 ? line.slice(name.length + 1) : line).trim());
}

/** The directory of a workspace's cache below the test's cache home. */
function cacheDirectory(root: WorkspaceRoot = workspace): string {
  const before = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = cacheHome;
  try {
    return getCachePath(root);
  } finally {
    if (before === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = before;
  }
}

describe("pike.serverStatus", () => {
  test.skipIf(!pikeAvailable)("says which Pike runs, where it looks, and how large the index is", async () => {
    const status = await withServer((server) => {
      expect(server.result.capabilities.executeCommandProvider?.commands).toEqual([...SERVER_COMMANDS]);
      return run<string>(server, "pike.serverStatus");
    }, { modulePaths: ["/usr/share/extra-modules"], roxenMode: "off" });
    expect(field(status, "Trust")).toEqual(["full"]);
    expect(field(status, "Pike")).toEqual([pikeWrapper]);
    expect(field(status, "Pike version")[0]).toMatch(/^8\.0\.\d+$/);
    expect(field(status, "Workspace")).toEqual([workspace]);
    expect(field(status, "Module paths").slice(0, 2)).toEqual([workspace, "/usr/share/extra-modules"]);
    expect(field(status, "Include paths").at(-1)).toMatch(/\/include$/);
    expect(field(status, "Program paths")).toEqual([workspace]);
    expect(field(status, "Roxen")).toEqual(["off"]);
    expect(field(status, "Indexing")).toEqual(["openFiles"]);
    expect(field(status, "Index")).toEqual(["1 files, 1 of them in memory"]);
    expect(field(status, "Cache")).toEqual([cacheDirectory()]);
    expect(field(status, "Memory")[0]).toMatch(/^heap \d+ MB of 512 MB, process \d+ MB$/);
  }, TIMEOUT_MS);

  test("with redactPaths it names neither the home directory, nor the user, nor the workspace", async () => {
    const before = process.env.HOME;
    process.env.HOME = home;
    try {
      const status = await withServer((server) => run<string>(server, "pike.serverStatus", { redactPaths: true }),
        { modulePaths: [join(home, "lib"), join(workspace, "modules"), "/srv/client/lib"] });
      expect(status).not.toMatch(/alice|secretproject|\/srv|server-commands/i);
      expect(field(status, "Module paths").slice(0, 4)).toEqual(["<workspace>", "~/<path>", "<workspace>/modules", "<path>"]);
      // The hash in its name is that of the workspace's path.
      expect(field(status, "Cache")).toEqual(["~/<path>"]);
    } finally {
      process.env.HOME = before;
    }
  }, TIMEOUT_MS);

  test("with two folders it lists both, and with redactPaths it names neither", async () => {
    const options = { modulePaths: ["lib"], trust: "syntaxOnly" };
    const status = await withServer((server) => run<string>(server, "pike.serverStatus"), options, twoFolders);
    expect(field(status, "Workspace")).toEqual([workspace, second]);
    expect(field(status, "Module paths").slice(0, 4)).toEqual([workspace, join(workspace, "lib"), second, join(second, "lib")]);
    expect(field(status, "Cache")).toEqual([cacheDirectory([workspace, second])]);

    const redacted = await withServer((server) => run<string>(server, "pike.serverStatus", { redactPaths: true }), options, twoFolders);
    expect(redacted).not.toMatch(/alice|secretproject|otherclient|server-commands/i);
    expect(field(redacted, "Workspace")).toEqual(["<workspace 1>", "<workspace 2>"]);
    expect(field(redacted, "Module paths").slice(0, 4)).toEqual(["<workspace 1>", "<workspace 1>/lib", "<workspace 2>", "<workspace 2>/lib"]);
  }, TIMEOUT_MS);

  test("with trust syntaxOnly it does not start Pike", async () => {
    rmSync(pikeStarts, { force: true });
    const status = await withServer((server) => run<string>(server, "pike.serverStatus"), { trust: "syntaxOnly" });
    expect(field(status, "Trust")).toEqual(["syntaxOnly: Pike is never started"]);
    expect(field(status, "Pike version")).toEqual(["not started, because the workspace is not trusted"]);
    expect(existsSync(pikeStarts)).toBe(false);
  }, TIMEOUT_MS);

  test("a Pike that is missing or hangs is named as such, and does not hold the status up", async () => {
    const missing = await withServer((server) => run<string>(server, "pike.serverStatus"), { pikeBinaryPath: join(scratch, "no-pike") });
    expect(field(missing, "Pike version")).toEqual(["not found"]);
    if (!pikeAvailable) return;
    const hanging = await withServer((server) => run<string>(server, "pike.serverStatus"), { pikeBinaryPath: hangingPike, diagnosticMode: "off" });
    expect(field(hanging, "Pike version")).toEqual(["no answer in 2 s"]);
  }, TIMEOUT_MS);
});

describe("pike.clearCache", () => {
  test("removes this workspace's cache and no other, and shutdown does not write it again", async () => {
    await withServer(async () => {});
    const directory = cacheDirectory();
    expect(existsSync(join(directory, "cacheIndex.json"))).toBe(true);
    const neighbour = join(cacheHome, "pike-lsp", "other-0123456789abcdef");
    mkdirSync(neighbour, { recursive: true });

    const answer = await withServer((server) => run(server, "pike.clearCache"));
    expect(answer).toEqual({ directory });
    expect(readdirSync(join(cacheHome, "pike-lsp"))).toEqual([basename(neighbour)]);

    await withServer(async () => {});
    expect(existsSync(join(directory, "cacheIndex.json"))).toBe(true);
  }, TIMEOUT_MS);

  test("with two folders it removes the cache of the two, and neither folder's own", async () => {
    await withServer(async () => {});
    await withServer(async () => {}, {}, twoFolders);
    const directory = cacheDirectory([workspace, second]);
    const others = readdirSync(join(cacheHome, "pike-lsp")).filter((name) => name !== basename(directory));
    expect(others).toContain(basename(cacheDirectory()));
    expect(existsSync(join(directory, "cacheIndex.json"))).toBe(true);

    expect(await withServer((server) => run(server, "pike.clearCache"), {}, twoFolders)).toEqual({ directory });
    expect(readdirSync(join(cacheHome, "pike-lsp")).sort()).toEqual(others.sort());
  }, TIMEOUT_MS);

  test("without a workspace there is nothing to clear", async () => {
    const before = readdirSync(join(cacheHome, "pike-lsp"));
    expect(await withServer((server) => run(server, "pike.clearCache"), {}, { rootUri: null })).toEqual({ directory: null });
    expect(readdirSync(join(cacheHome, "pike-lsp"))).toEqual(before);
  }, TIMEOUT_MS);
});

test("an unknown command is an error, also one that every object has", async () => {
  await withServer(async (server) => {
    for (const command of ["pike.noSuchCommand", "constructor"]) {
      const failure = await run(server, command).catch((error: Error) => error);
      expect((failure as Error).message).toBe(`Unknown command: ${command}`);
    }
  });
}, TIMEOUT_MS);

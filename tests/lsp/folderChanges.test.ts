/**
 * `workspace/didChangeWorkspaceFolders` (#291): a folder added during the
 * session is searched and compiled against without a restart, and a removed one
 * is forgotten, by the index and by the compiler.
 *
 * What Pike says of the program with one folder on its paths and with two is in
 * twoFolders.test.ts. Here the server has to change from the one to the other:
 * no diagnostics with both folders, some without the second.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { WORKSPACE_FOLDERS_MAX } from "../../server/src/util/workspaceFolders";
import { buildServerCapabilities } from "../../server/src/serverCapabilities";
import { pikeAvailable } from "../helpers/pikeAvailable";
import { poll, startStdioServer } from "../helpers/stdioClient";
import { fileOf, pikeRuns, placeOf, textOf, twoFolders, uriOf } from "../helpers/twoFolders";
import { asWorkspaceFolder, createTestServer, type TestServer, type TestServerOptions } from "./helpers";

const PROGRAM = "ws/use_beta.pike";
/** No folder's name begins with this one's, and it begins with none of theirs. */
const THIRD = "third";
const CAPABILITIES = { workspace: { workspaceFolders: true } };

let root: string;
let server: TestServer | undefined;
let published: { file: string; messages: string[] }[];

beforeEach(() => {
  root = twoFolders();
  mkdirSync(join(root, THIRD));
  writeFileSync(join(root, THIRD, "Gamma.pmod"), "string gamma_greeting(string name) { return name; }\n");
  writeFileSync(join(root, THIRD, "use_beta_too.pike"), 'int main() { write(Beta.beta_greeting("three")); return 0; }\n');
});
afterEach(async () => {
  await server?.teardown();
  server = undefined;
  rmSync(root, { recursive: true, force: true });
});

const folder = (name: string): string => join(root, name);

async function start(folders: string[], options: TestServerOptions = {}): Promise<TestServer> {
  server = await createTestServer({
    capabilities: CAPABILITIES, workspaceFolders: folders.map(folder), initializationOptions: { diagnosticDebounceMs: 1 }, ...options,
  });
  published = [];
  server.client.onNotification("textDocument/publishDiagnostics", (params: { uri: string; diagnostics: { message: string }[] }) => {
    published.push({ file: fileOf(root, params.uri), messages: params.diagnostics.map(({ message }) => message) });
  });
  return server;
}

function change({ client }: Pick<TestServer, "client">, added: string[], removed: string[] = []): void {
  void client.sendNotification("workspace/didChangeWorkspaceFolders", {
    event: { added: added.map((name) => asWorkspaceFolder(folder(name))), removed: removed.map((name) => asWorkspaceFolder(folder(name))) },
  });
}

const open = ({ openDoc }: TestServer, file: string): string => openDoc(uriOf(root, file), textOf(root, file));
const symbols = async ({ client }: TestServer, query: string): Promise<string[]> =>
  (await client.sendRequest<{ location: { uri: string } }[]>("workspace/symbol", { query })).map(({ location }) => fileOf(root, location.uri));
const definition = async ({ client }: TestServer, file: string, word: string): Promise<string | null> => {
  const target = await client.sendRequest<{ uri: string } | null>("textDocument/definition",
    { textDocument: { uri: uriOf(root, file) }, position: placeOf(textOf(root, file), word) });
  return target && fileOf(root, target.uri);
};
/** The last messages for a file, once they are what the caller waits for. */
const messagesOnce = (file: string, isDone: (messages: string[]) => boolean): Promise<string[]> =>
  poll(() => published.filter((each) => each.file === file).slice(-1).map(({ messages }) => messages).find(isDone));
const hasSome = (messages: string[]): boolean => messages.length > 0;

describe("a folder is added", () => {
  test("the server announces that it takes the changes", () => {
    expect(buildServerCapabilities().capabilities.workspace?.workspaceFolders).toEqual({ supported: true, changeNotifications: true });
  });

  test("its names resolve and are found by the next request", async () => {
    const running = await start(["ws"]);
    open(running, PROGRAM);
    expect(await definition(running, PROGRAM, "beta_greeting")).toBeNull();
    expect(await symbols(running, "beta_title")).toEqual([]);

    change(running, ["ws2"]);
    expect(await definition(running, PROGRAM, "beta_greeting")).toBe("ws2/Beta.pmod");
    expect(await symbols(running, "beta_title")).toEqual(["ws2/beta_base.pike"]);
  });

  test.skipIf(!pikeAvailable)("the compiler finds them too, in the process that it had not", async () => {
    const running = await start(["ws"]);
    open(running, PROGRAM);
    expect((await messagesOnce(PROGRAM, hasSome)).length).toBeGreaterThan(0);
    change(running, ["ws2"]);
    expect(await messagesOnce(PROGRAM, (messages) => messages.length === 0)).toEqual([]);
  }, 30_000);

  test("references list what a third folder uses, whatever it is called", async () => {
    const running = await start(["ws", "ws2"]);
    open(running, "ws2/Beta.pmod");
    const users = async (): Promise<string[]> => (await running.client.sendRequest<{ uri: string }[]>("textDocument/references", {
      textDocument: { uri: uriOf(root, "ws2/Beta.pmod") }, position: placeOf(textOf(root, "ws2/Beta.pmod"), "beta_greeting"),
      context: { includeDeclaration: false },
    })).map(({ uri }) => fileOf(root, uri)).sort();
    expect(await users()).toEqual([PROGRAM]);
    change(running, [THIRD]);
    expect(await users()).toEqual([`${THIRD}/use_beta_too.pike`, PROGRAM]);
  });

  test("the client is asked again to watch, and then to stop what it watched before", async () => {
    const running = await start(["ws"], { watchedFiles: true });
    let ended = 0;
    running.client.onRequest("client/unregisterCapability", () => { ended++; return null; });
    const globs = await poll(() => running.watchedGlobs.length > 0 ? running.watchedGlobs.length : null);
    change(running, ["ws2"]);
    change(running, [THIRD]);
    await poll(() => running.watchedGlobs.length === globs * 3 && ended === 2 ? true : null);
    // A name that nothing had is found in a file of the new folder, once the client reports the file.
    expect(await symbols(running, "delta_new")).toEqual([]);
    writeFileSync(join(root, THIRD, "Delta.pmod"), "int delta_new() { return 4; }\n");
    await running.client.sendNotification("workspace/didChangeWatchedFiles", { changes: [{ uri: uriOf(root, `${THIRD}/Delta.pmod`), type: 1 }] });
    expect(await symbols(running, "delta_new")).toEqual([`${THIRD}/Delta.pmod`]);
  });
});

describe("a folder is removed", () => {
  test("its names are gone, and so are its files from the index", async () => {
    const running = await start(["ws", "ws2"]);
    open(running, PROGRAM);
    expect(await definition(running, PROGRAM, "beta_greeting")).toBe("ws2/Beta.pmod");
    expect(await symbols(running, "beta_title")).toEqual(["ws2/beta_base.pike"]);

    change(running, [], ["ws2"]);
    expect(await definition(running, PROGRAM, "beta_greeting")).toBeNull();
    expect(await symbols(running, "beta_title")).toEqual([]);
    expect(running.server.index.getAllUris().filter((uri) => fileOf(root, uri).startsWith("ws2/"))).toEqual([]);
  });

  test.skipIf(!pikeAvailable)("the compiler misses them again", async () => {
    const running = await start(["ws", "ws2"]);
    open(running, PROGRAM);
    await poll(() => published.filter(({ file }) => file === PROGRAM).length >= 2 ? true : null);
    expect(published.at(-1)?.messages).toEqual([]);
    change(running, [], ["ws2"]);
    expect((await messagesOnce(PROGRAM, hasSome)).length).toBeGreaterThan(0);
  }, 30_000);

  test("the diagnostics of its open files are cleared, not those of the others", async () => {
    const running = await start(["ws", "ws2"], { initializationOptions: { diagnosticMode: "off" } });
    for (const file of ["ws/broken.pike", "ws2/broken.pike"]) running.openDoc(uriOf(root, file), "int main( { return 0; }\n");
    for (const file of ["ws/broken.pike", "ws2/broken.pike"]) await messagesOnce(file, hasSome);
    published = [];
    change(running, [], ["ws2"]);
    await symbols(running, "none");
    expect(published.find(({ file }) => file === "ws2/broken.pike")?.messages).toEqual([]);
    expect(published.filter(({ file, messages }) => file === "ws/broken.pike" && messages.length === 0)).toEqual([]);
  });
});

test("two changes at once: the second starts from the list the first one left", async () => {
  const running = await start(["ws"]);
  change(running, ["ws2", THIRD]);
  change(running, [], ["ws2"]);
  expect(await symbols(running, "gamma_greeting")).toEqual([`${THIRD}/Gamma.pmod`]);
  expect(await symbols(running, "beta_title")).toEqual([]);
  expect(running.server.index.workspaceRoot).toEqual([folder("ws"), folder(THIRD)]);
});

test("without its only folder, the server goes on as one that never had any", async () => {
  const running = await start(["ws"]);
  open(running, PROGRAM);
  change(running, [], ["ws"]);
  expect(await symbols(running, "BigBeta")).toEqual([PROGRAM]);
  expect(await symbols(running, "alpha_title")).toEqual([]);
  expect(running.server.index.workspaceRoot).toEqual([""]);
});

test("a client with too many folders is told, at the start and when one more comes", async () => {
  const names = Array.from({ length: WORKSPACE_FOLDERS_MAX + 1 }, (_, number) => `many${number}`);
  for (const [number, name] of names.entries()) {
    mkdirSync(folder(name));
    writeFileSync(join(root, name, `Many${number}.pmod`), `int many_${number}_here;\n`);
  }
  const popups = (all: { method: string; params: { message: string } }[]): string[] =>
    all.filter(({ method }) => method === "window/showMessageRequest" || method === "window/showMessage")
      .map(({ params }) => params.message).filter((message) => message.includes("folders"));
  const started = async (folders: string[]) => await startStdioServer({
    initialize: { workspaceFolders: folders.map((name) => asWorkspaceFolder(folder(name))), capabilities: CAPABILITIES },
  });
  const find = async ({ client }: Pick<TestServer, "client">): Promise<number> =>
    (await client.sendRequest<object[]>("workspace/symbol", { query: "many_" })).length;

  const over = await started(names);
  expect(await find(over)).toBe(WORKSPACE_FOLDERS_MAX);
  expect(popups([...over.requests, ...over.notifications])).toEqual([expect.stringContaining(`searches the first ${WORKSPACE_FOLDERS_MAX}`)]);
  // One less, and the one that was left out has its turn.
  change(over, [], ["many0"]);
  expect(await find(over)).toBe(WORKSPACE_FOLDERS_MAX);
  expect(popups([...over.requests, ...over.notifications])).toHaveLength(1);
  await over.stop();

  const within = await started(names.slice(1));
  expect(await find(within)).toBe(WORKSPACE_FOLDERS_MAX);
  expect(popups([...within.requests, ...within.notifications])).toEqual([]);
  change(within, ["many0"]);
  expect(await find(within)).toBe(WORKSPACE_FOLDERS_MAX);
  expect(popups([...within.requests, ...within.notifications])).toHaveLength(1);
  await within.stop();
}, 30_000);

test.skipIf(!pikeAvailable)("Pike too joins a folder's program to the others by the paths alone", () => {
  expect(pikeRuns([folder(THIRD), folder("ws2")], join(root, THIRD, "use_beta_too.pike"))).toMatchObject({ status: 0 });
  expect(pikeRuns([folder(THIRD), folder("ws")], join(root, THIRD, "use_beta_too.pike")).status).not.toBe(0);
});

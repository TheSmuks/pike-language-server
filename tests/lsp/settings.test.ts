/**
 * Settings mean the same however a client sends them (#288, ADR 0058).
 *
 * How: one row for each setting, with a value that is not the default and the
 * place in the server that uses it. Each row is sent in `initializationOptions`,
 * pushed, and answered to `workspace/configuration`; the server must then work
 * with the value. The compiler refuses a setting without a row. What a client
 * sees (which question it gets, which sentence it reads, what a changed path
 * finds) is tested over stdio.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { PassThrough } from "node:stream";
import { StreamMessageReader, StreamMessageWriter, createMessageConnection, type MessageConnection } from "vscode-jsonrpc/node";
import { createConnection, type Connection } from "vscode-languageserver/node";
import { createPikeServer, type PikeServer } from "../../server/src/server";
import { DEFAULT_SETTINGS, SETTING_RULES, type Settings } from "../../server/src/settings";
import { logInfo, setLogPathRedactionEnabled } from "../../server/src/util/errorLog";
import { poll, startStdioServer, type StdioServer } from "../helpers/stdioClient";

const folder = mkdtempSync(join(tmpdir(), "settings-"));
const inFolder = (...names: string[]): string => join(folder, ...names);

beforeAll(() => {
  for (const name of ["work/skipped", "library", "roxen/server/base_server", "roxen/server/etc/include"]) {
    mkdirSync(inFolder(name), { recursive: true });
  }
  // What makes a folder a Roxen installation.
  for (const name of ["base_server/roxen.pike", "etc/include/module.h"]) writeFileSync(inFolder("roxen", "server", name), "");
  writeFileSync(inFolder("library", "Paint.pmod"), "int shade() { return 1; }\n");
  writeFileSync(inFolder("work", "main.pike"), "int main() { return Paint.shade(); }\n");
  writeFileSync(inFolder("work", "seen.pike"), "int lonely_name() { return 1; }\n");
  writeFileSync(inFolder("work", "skipped", "unseen.pike"), "int lonely_name() { return 2; }\n");
});
afterAll(() => {
  setLogPathRedactionEnabled(true);
  rmSync(folder, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Every setting, each way, where it is used
// ---------------------------------------------------------------------------

type Row<T> = [value: T, used: (server: PikeServer) => unknown, expected?: unknown];

const worker = (key: string) => (server: PikeServer): unknown => Reflect.get(Reflect.get(server.worker, "config"), key);
const diagnostics = (key: string) => (server: PikeServer): unknown => Reflect.get(server.diagnosticManager, key);
const publishing = (key: string) => (server: PikeServer): unknown => Reflect.get(diagnostics("publishing")(server) as object, key);
const indexing = (key: string) => (server: PikeServer): unknown => Reflect.get(server.context.resourceConfig.indexing, key);

function loggedAs(text: string): string {
  let line = "";
  const sendNotification = (_method: string, { lines }: { lines: string[] }): void => { [line] = lines; };
  logInfo({ sendNotification } as unknown as Connection, text);
  return line;
}

const ROWS: { [K in keyof Settings]: Row<Settings[K]> } = {
  pikeBinaryPath: ["/nowhere/pike", worker("pikeBinaryPath")],
  pikeHome: ["/nowhere/home", ({ index }) => index.pikePaths.pikeHome],
  modulePaths: [["/nowhere/modules"], ({ index }) => index.pikePaths.modulePaths.includes("/nowhere/modules"), true],
  includePaths: [["/nowhere/include"], ({ index }) => index.pikePaths.includePaths.includes("/nowhere/include"), true],
  programPaths: [["/nowhere/programs"], ({ index }) => index.pikePaths.programPaths.includes("/nowhere/programs"), true],
  diagnosticMode: ["off", diagnostics("mode")],
  diagnosticDebounceMs: [321, diagnostics("debounceMs")],
  maxNumberOfProblems: [7, publishing("maxProblems")],
  diagnosticSeverity: [
    { "unused-local": "off" }, (server) => [...Reflect.get(publishing("rules")(server) as object, "severities")], [["unused-local", null]],
  ],
  strictTypesPreview: ["hint", diagnostics("strictTypesPreview")],
  logPathRedactionEnabled: [false, () => loggedAs("/secret/place"), "/secret/place"],
  debugTelemetry: [true, diagnostics("debugTelemetry")],
  backgroundIndexEnabled: [false, ({ context }) => context.backgroundIndexEnabled],
  backgroundIndexBatchSize: [3, ({ context }) => context.backgroundIndexBatchSize],
  workerRequestTimeoutMs: [4_321, worker("requestTimeoutMs")],
  workerIdleTimeoutMs: [54_321, worker("idleTimeoutMs")],
  workerMaxRequestsBeforeRestart: [12, worker("maxRequestsBeforeRestart")],
  workerMaxActiveMinutes: [13, worker("maxActiveMinutes")],
  workerNiceValue: [14, worker("niceValue")],
  workerLdLibraryPath: ["/nowhere/lib", worker("libraryPath")],
  formatInsertFinalNewline: [false, ({ context }) => context.formattingConfig.insertFinalNewline],
  formatOperatorSpacing: [true, ({ context }) => context.formattingConfig.operatorSpacing],
  indexingMode: ["auto", indexing("mode")],
  indexIgnoreGlobs: [["skipped/**"], ({ index }) => index.ignoreGlobs],
  indexMaxFileSizeBytes: [2_048, indexing("maxFileSizeBytes")],
  indexDependencyClosureDepth: [2, indexing("dependencyClosureDepth")],
  indexDependencyClosureCount: [21, indexing("dependencyClosureCount")],
  indexFullScanFileLimit: [22, indexing("fullScanFileLimit")],
  memoryBudgetMb: [777, ({ context }) => context.resourceConfig.memory.budgetMb],
  roxenMode: ["on", ({ context }) => context.roxenMode],
  roxenPath: [inFolder("roxen"), ({ index }) => index.roxenPaths?.roxenHome],
};
const OPTIONS = Object.keys(ROWS) as (keyof Settings)[];

/** `{ "a.b": 1 }` as `{ a: { b: 1 } }`, the shape of an editor's settings. */
function nested(values: Record<string, unknown>): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(values)) {
    const keys = name.split(".");
    const last = keys.pop()!;
    let place = root;
    for (const key of keys) place = (place[key] ??= {}) as Record<string, unknown>;
    place[last] = value;
  }
  return root;
}

interface Session { client: MessageConnection; server: PikeServer }

/** In this process, so that a row can look at the place that uses its value. */
async function withServer(
  options: { initializationOptions?: unknown; section?: () => unknown }, use: (session: Session) => Promise<void>,
): Promise<void> {
  const toServer = new PassThrough();
  const toClient = new PassThrough();
  const server = createPikeServer(createConnection(new StreamMessageReader(toServer), new StreamMessageWriter(toClient)));
  server.connection.listen();
  const client = createMessageConnection(new StreamMessageReader(toClient), new StreamMessageWriter(toServer));
  client.onRequest("workspace/configuration", () => [options.section?.() ?? null]);
  client.onRequest(() => null);
  client.listen();
  await client.sendRequest("initialize", {
    processId: null, rootUri: pathToFileURL(inFolder("work")).href,
    capabilities: { workspace: { configuration: options.section !== undefined } },
    initializationOptions: options.initializationOptions,
  });
  await client.sendNotification("initialized", {});
  try {
    await use({ client, server });
  } finally {
    await client.sendRequest("shutdown");
    toServer.destroy();
    toClient.destroy();
  }
}

/** Every row at once: starting a server for each of 29 rows would show nothing more. */
async function expectEveryRow(server: PikeServer): Promise<void> {
  await poll(() => server.context.settings.current.pikeBinaryPath === "/nowhere/pike" || null);
  await server.context.settings.update;
  const used = Object.fromEntries(OPTIONS.map((option) => [option, ROWS[option][1](server)]));
  const expected = Object.fromEntries(OPTIONS.map((option) => {
    const [value, , other] = ROWS[option];
    return [option, other ?? value];
  }));
  expect(used).toEqual(expected);
}

describe("every setting is used", () => {
  const options = Object.fromEntries(OPTIONS.map((option) => [option, ROWS[option][0]]));
  const section = nested(Object.fromEntries(OPTIONS.map((option) => [SETTING_RULES[option].setting, ROWS[option][0]])));

  test("no row uses the default, which would pass without the setting", () => {
    expect(OPTIONS.filter((option) => JSON.stringify(ROWS[option][0]) === JSON.stringify(DEFAULT_SETTINGS[option]))).toEqual([]);
  });

  test("from initializationOptions, by option name", async () => {
    await withServer({ initializationOptions: options }, ({ server }) => expectEveryRow(server));
  });

  test("from initializationOptions, in the shape of the settings", async () => {
    await withServer({ initializationOptions: { pike: section } }, ({ server }) => expectEveryRow(server));
  });

  test("from the answer to workspace/configuration", async () => {
    await withServer({ section: () => section }, ({ server }) => expectEveryRow(server));
  });

  test("from workspace/didChangeConfiguration", async () => {
    await withServer({}, async ({ client, server }) => {
      await client.sendNotification("workspace/didChangeConfiguration", { settings: { pike: section } });
      await expectEveryRow(server);
    });
  });

  test("a setting taken back returns to the start option, then to the default", async () => {
    let said: unknown = { languageServer: { maxNumberOfProblems: 9, diagnosticDebounceMs: 900 } };
    await withServer({ initializationOptions: { maxNumberOfProblems: 5 }, section: () => said }, async ({ client, server }) => {
      const now = (): unknown[] => [publishing("maxProblems")(server), diagnostics("debounceMs")(server)];
      await poll(() => now()[0] === 9 || null);
      said = null;
      await client.sendNotification("workspace/didChangeConfiguration", { settings: null });
      await poll(() => now()[0] === 5 || null);
      expect(now()).toEqual([5, DEFAULT_SETTINGS.diagnosticDebounceMs]);
    });
  });
});

// ---------------------------------------------------------------------------
// What the client sees
// ---------------------------------------------------------------------------

const main = (): string => pathToFileURL(inFolder("work", "main.pike")).href;
const root = (): { uri: string; name: string }[] => [{ uri: pathToFileURL(inFolder("work")).href, name: "work" }];

async function session(options: {
  capabilities?: object; initializationOptions?: unknown; section?: () => unknown;
}): Promise<StdioServer> {
  return startStdioServer({
    initialize: {
      workspaceFolders: root(), capabilities: options.capabilities ?? {}, initializationOptions: options.initializationOptions,
    },
    answers: { "workspace/configuration": () => [options.section?.() ?? null] },
  });
}

const definition = (server: StdioServer): Promise<unknown> => server.client.sendRequest("textDocument/definition", {
  textDocument: { uri: main() }, position: { line: 0, character: 28 },
});
/** How often the server decided what to scan: at the start and after each new index. */
const scans = (server: StdioServer): number => server.notifications
  .filter(({ method, params }) => method === "pike/log" && params.lines.join().includes("step 7f: openFiles mode")).length;
const settingSentences = (server: StdioServer): string[] => server.notifications
  .filter(({ method, params }) => method === "window/logMessage" && params.message.startsWith("Pike settings:"))
  .map(({ params }) => params.message);

describe("over stdio", () => {
  test("a client that answers workspace/configuration is asked for `pike`; another is not", async () => {
    const servers = await Promise.all([session({ capabilities: { workspace: { configuration: true } } }), session({})]);
    try {
      const asked = await servers[0].message(({ method }) => method === "workspace/configuration");
      expect(asked.params.items).toEqual([{ section: "pike" }]);
      await servers[1].message(({ method, params }) => method === "pike/log" && params.lines.join().includes("step 7: onInitialized complete"));
      expect(servers[1].requests).toEqual([]);
    } finally {
      await Promise.all(servers.map((server) => server.stop()));
    }
  });

  test("a client that takes the registration announces changes", async () => {
    const server = await session({ capabilities: { workspace: { didChangeConfiguration: { dynamicRegistration: true } } } });
    try {
      const { params } = await server.message(({ method }) => method === "client/registerCapability");
      expect(params.registrations.map((each: { method: string }) => each.method)).toEqual(["workspace/didChangeConfiguration"]);
    } finally {
      await server.stop();
    }
  });

  for (const way of ["pushed", "answered"] as const) {
    test(`a module path ${way} later resolves the module in an open file, and no longer when it is taken back`, async () => {
      let section: unknown = {};
      const server = await session({
        capabilities: way === "answered" ? { workspace: { configuration: true } } : {}, section: () => section,
      });
      try {
        server.open(main(), "int main() { return Paint.shade(); }\n");
        await server.message(({ method }) => method === "textDocument/publishDiagnostics");
        expect(await definition(server)).toBeFalsy();
        section = { languageServer: { modulePaths: [inFolder("library")] } };
        const settings = way === "pushed" ? { pike: section } : null;
        await server.client.sendNotification("workspace/didChangeConfiguration", { settings });
        const found = await poll(async () => (await definition(server)) || null);
        expect(JSON.stringify(found)).toContain("library/Paint.pmod");

        section = { languageServer: { modulePaths: [] } };
        const taken = way === "pushed" ? { pike: section } : null;
        await server.client.sendNotification("workspace/didChangeConfiguration", { settings: taken });
        // Asked once the new index is in use: while it is made, nothing is found anyway.
        await poll(() => scans(server) === 3 || null);
        expect(await definition(server)).toBeFalsy();
      } finally {
        await server.stop();
      }
    }, 30_000);
  }

  test("a module path taken back is forgotten by the Pike process too", async () => {
    let section: unknown = { languageServer: { modulePaths: [inFolder("library")] } };
    const server = await session({ capabilities: { workspace: { configuration: true } }, section: () => section });
    try {
      server.open(main(), "int main() { return Paint.shade(); }\n");
      await poll(async () => (await definition(server)) || null);
      const complains = (): boolean => server.notifications.filter(({ method }) => method === "textDocument/publishDiagnostics")
        .at(-1)!.params.diagnostics.some(({ message }: { message: string }) => message.includes("Paint"));
      // A compile tells the process the path. Two publishes come from the parser, before it.
      await poll(() => server.notifications.filter(({ method }) => method === "textDocument/publishDiagnostics").length >= 3 || null);
      expect(complains()).toBe(false);
      section = {};
      await server.client.sendNotification("workspace/didChangeConfiguration", { settings: null });
      await poll(() => complains() || null, 8_000);
      expect(await definition(server)).toBeFalsy();
    } finally {
      await server.stop();
    }
  }, 30_000);

  test("a mistake is told once, with the name and what is accepted", async () => {
    const wrong = { languageServer: { diagnosticMod: "off", diagnosticMode: "fast", maxNumberOfProblems: "many", worker: { niceValue: 40 } } };
    const server = await session({ initializationOptions: { pike: wrong } });
    try {
      for (let round = 0; round < 2; round++) {
        await server.client.sendNotification("workspace/didChangeConfiguration", { settings: { pike: wrong } });
      }
      await server.client.sendNotification("workspace/didChangeConfiguration", { settings: { pike: { trust: "full" } } });
      await poll(() => settingSentences(server).some((sentence) => sentence.includes("trust")) || null);
      const said = settingSentences(server);
      expect(said).toHaveLength(5);
      expect(said[0]).toStartWith('Pike settings: There is no setting "languageServer.diagnosticMod". Accepted: languageServer.path, ');
      expect(said.slice(1)).toEqual([
        'Pike settings: "languageServer.diagnosticMode" is "fast". Accepted: "realtime", "saveOnly", "off". The setting is ignored.',
        'Pike settings: "languageServer.maxNumberOfProblems" is "many". Accepted: a number from 1 to 1000. The setting is ignored.',
        'Pike settings: "languageServer.worker.niceValue" is 40. Accepted: a number from 0 to 19. 19 is used.',
        'Pike settings: "trust" is read from initializationOptions only, when the server starts.',
      ]);
    } finally {
      await server.stop();
    }
  }, 30_000);

  test("settings of other servers and of the editor are no mistakes", async () => {
    const server = await session({ initializationOptions: { pike: { languageServer: { trace: { server: "off" }, pikeHome: "", modulePaths: [] } } } });
    try {
      await server.client.sendNotification("workspace/didChangeConfiguration", { settings: { python: { analysis: true } } });
      await server.client.sendNotification("workspace/didChangeConfiguration", { settings: { pike: { nonsense: 1 } } });
      await poll(() => settingSentences(server).length > 0 || null);
      expect(settingSentences(server)).toHaveLength(1);
      expect(settingSentences(server)[0]).toContain('"nonsense"');
    } finally {
      await server.stop();
    }
  }, 30_000);

  test("ignoreGlobs keeps files out of a search in the default mode too", async () => {
    const names = async (globs: string[]): Promise<string[]> => {
      const server = await session({ initializationOptions: { indexIgnoreGlobs: globs } });
      try {
        const found = await poll(async () => {
          const symbols = await server.client.sendRequest<{ location: { uri: string } }[]>("workspace/symbol", { query: "lonely_name" });
          return symbols?.length ? symbols : null;
        });
        return found.map(({ location }) => location.uri.slice(location.uri.indexOf("/work/"))).sort();
      } finally {
        await server.stop();
      }
    };
    const [all, some] = await Promise.all([names([]), names(["skipped/**"])]);
    expect(all).toEqual(["/work/seen.pike", "/work/skipped/unseen.pike"]);
    expect(some).toEqual(["/work/seen.pike"]);
  }, 30_000);
});

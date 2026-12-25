/**
 * Published diagnostics are about the newest text, and say which text that is.
 *
 * How: the first compile takes most of a second, because the module it uses
 * sleeps when Pike loads it. The text changes meanwhile. Pike 8.0.1116 on the
 * two texts: `main.pike:2:Undefined identifier oops.`, and nothing.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { pikeAvailable } from "../helpers/pikeAvailable";
import { everyCapability } from "../helpers/clientCapabilities";
import { poll, startStdioServer, type StdioServer } from "../helpers/stdioClient";

const OLD_TEXT = "int value = Slow.number;\nint main() { return oops; }\n";
const NEW_TEXT = "int value = Slow.number;\nint main() { return value; }\n";

let folder: string;
let uri: string;
beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), "diagnostic-version-"));
  writeFileSync(join(folder, "Slow.pmod"), "int number = 1;\nvoid create() { sleep(0.8); }\n");
  writeFileSync(join(folder, "main.pike"), OLD_TEXT);
  uri = pathToFileURL(join(folder, "main.pike")).href;
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

interface Published { version?: number; messages: string[] }

const published = (server: StdioServer): Published[] => server.notifications
  .filter(({ method, params }) => method === "textDocument/publishDiagnostics" && params.uri === uri)
  .map(({ params }) => ({
    ...("version" in params ? { version: params.version } : {}),
    messages: params.diagnostics.map(({ message }: { message: string }) => message),
  }));

const start = (versionSupport: boolean): Promise<StdioServer> => startStdioServer({
  initialize: {
    workspaceFolders: [{ uri: pathToFileURL(folder).href, name: "version" }],
    initializationOptions: { diagnosticDebounceMs: 1 },
    capabilities: { textDocument: { publishDiagnostics: { ...everyCapability().textDocument!.publishDiagnostics, versionSupport } } },
  },
});

const edit = (server: StdioServer, version: number, text: string): Promise<void> =>
  server.client.sendNotification("textDocument/didChange", { textDocument: { uri, version }, contentChanges: [{ text }] });

describe.skipIf(!pikeAvailable)("the text a diagnostic is about", () => {
  test("the compiler's answer about an older text is not shown on the newer one", async () => {
    const server = await start(true);
    try {
      server.open(uri, OLD_TEXT, 1);
      await poll(() => published(server).length > 0 || null);
      await Bun.sleep(300); // The compile is under way, and has 0.5 s to go.
      expect(published(server).flatMap(({ messages }) => messages)).toEqual([]);
      await edit(server, 2, NEW_TEXT);
      const before = await poll(() => {
        const count = published(server).findIndex(({ version }) => version === 2);
        return count < 0 ? null : count;
      }).catch(() => 0);
      await Bun.sleep(1_500);
      expect(published(server).slice(before).flatMap(({ messages }) => messages)).toEqual([]);
      // The answer to the newer text did come.
      await edit(server, 3, OLD_TEXT);
      await poll(() => published(server).at(-1)!.messages.some((message) => message.includes("oops")) || null);
    } finally {
      await server.stop();
    }
  }, 30_000);

  for (const versionSupport of [true, false]) {
    test(`a client ${versionSupport ? "with" : "without"} versionSupport gets ${versionSupport ? "the version" : "none"}`, async () => {
      const server = await start(versionSupport);
      try {
        server.open(uri, OLD_TEXT, 4);
        await poll(() => published(server).some(({ messages }) => messages.length > 0) || null);
        await edit(server, 9, NEW_TEXT);
        await poll(() => published(server).at(-1)!.messages.length === 0 || null);
        const versions = published(server).map(({ version }) => version);
        if (versionSupport) {
          expect(new Set(versions)).toEqual(new Set([4, 9]));
          expect(versions).toEqual([...versions].sort((a, b) => a! - b!));
        } else {
          expect(new Set(versions)).toEqual(new Set([undefined]));
        }
        // Nothing is open any more, so there is no version to name.
        const count = versions.length;
        await server.client.sendNotification("textDocument/didClose", { textDocument: { uri } });
        await poll(() => published(server).length > count || null);
        expect(published(server).at(-1)).toEqual({ messages: [] });
      } finally {
        await server.stop();
      }
    }, 30_000);
  }
});

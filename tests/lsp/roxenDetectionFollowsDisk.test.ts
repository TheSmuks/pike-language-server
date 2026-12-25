/**
 * A plain file beside a Roxen module gets Roxen's names. That holds from the
 * moment the module appears in the folder until it is gone (#321).
 *
 * Each step changes the folder on disk, sends the event an editor sends, and
 * waits for the diagnostic of the open file: Pike does not know `roxen_path`,
 * and the server calls it a name of Roxen or an unknown one. Hover and
 * completion must then agree with it.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { LiveDiagnostics } from "../helpers/liveQuickFixes";
import { pikeAvailable } from "../helpers/pikeAvailable";
import { createTestServer, type TestServer } from "./helpers";

const HELPER = 'string where() { return roxen_path("$VARDIR/state"); }\n';
const PLAIN = "int one() { return 1; }\n";
const MODULE = `#include <module.h>\n${PLAIN}`;
const CREATED = 1, CHANGED = 2, DELETED = 3;

describe.skipIf(!pikeAvailable)("Roxen detection follows the folder on disk", () => {
  let root: string;
  let server: TestServer;
  let live: LiveDiagnostics;
  const path = (file: string): string => join(root, file);
  const uri = (file: string): string => pathToFileURL(path(file)).href;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "roxen-follows-disk-"));
    server = await createTestServer({ rootUri: pathToFileURL(root).href, initializationOptions: { diagnosticDebounceMs: 1 } });
    live = new LiveDiagnostics(server, () => true);
  });
  afterEach(async () => {
    await server.teardown();
    rmSync(root, { recursive: true, force: true });
  });

  function changed(file: string, type: number): void {
    void server.client.sendNotification("workspace/didChangeWatchedFiles", { changes: [{ uri: uri(file), type }] });
  }

  /** Waits until the helper is, or is not, treated as a Roxen file, in every answer. */
  async function expectRoxen(isRoxen: boolean): Promise<void> {
    const code = isRoxen ? "roxen-name" : "undefined-identifier";
    await live.until(uri("helper.pike"), (found) => found.some((diagnostic) => diagnostic.code === code));
    const place = { textDocument: { uri: uri("helper.pike") }, position: { line: 0, character: HELPER.indexOf("roxen_path") + 5 } };
    const hover = await server.client.sendRequest("textDocument/hover", place);
    expect(JSON.stringify(hover).includes("Roxen")).toBe(isRoxen);
    const list = await server.client.sendRequest("textDocument/completion", place) as { items: { label: string }[] };
    expect(list.items.some(({ label }) => label === "roxen_path")).toBe(isRoxen);
  }

  test("a module is added and deleted", async () => {
    await live.open(uri("helper.pike"), HELPER);
    await expectRoxen(false);
    writeFileSync(path("module.pike"), MODULE);
    changed("module.pike", CREATED);
    await expectRoxen(true);
    rmSync(path("module.pike"));
    changed("module.pike", DELETED);
    await expectRoxen(false);
  });

  test("a file loses its marker and gets it back", async () => {
    writeFileSync(path("module.pike"), MODULE);
    await live.open(uri("helper.pike"), HELPER);
    await expectRoxen(true);
    writeFileSync(path("module.pike"), PLAIN);
    changed("module.pike", CHANGED);
    await expectRoxen(false);
    writeFileSync(path("module.pike"), MODULE);
    changed("module.pike", CHANGED);
    await expectRoxen(true);
  });

  test("a module is renamed into the folder", async () => {
    await live.open(uri("helper.pike"), HELPER);
    await expectRoxen(false);
    const outside = mkdtempSync(join(tmpdir(), "roxen-elsewhere-"));
    try {
      writeFileSync(join(outside, "module.pike"), MODULE);
      renameSync(join(outside, "module.pike"), path("module.pike"));
      await server.client.sendNotification("workspace/didRenameFiles", {
        files: [{ oldUri: pathToFileURL(join(outside, "module.pike")).href, newUri: uri("module.pike") }],
      });
      await expectRoxen(true);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

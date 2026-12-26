/**
 * What queries by name keep from one to the next must not outlive what it was
 * read from: the list of files, their masked texts and the trees of their
 * expressions. And a query nobody waits for any more stops.
 */

import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { FileChangeType, LSPErrorCodes } from "vscode-languageserver/node";
import { FilesOnDisk } from "../../server/src/features/filesOnDisk";
import { occurrencesAt } from "../../server/src/features/occurrences";
import { indexWorkspaceFiles } from "../../server/src/features/backgroundIndex";
import { PIKE_FILE_GLOBS } from "../../server/src/features/pikeFiles";
import { WorkspaceIndex } from "../../server/src/features/workspaceIndex";
import { initParser } from "../../server/src/parser";
import type { Connection } from "vscode-languageserver/node";
import { createTestServer, type TestServer } from "./helpers";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const clean of cleanups.splice(0).reverse()) await clean(); });
beforeAll(() => initParser());

interface Place { uri: string; range: { start: { line: number; character: number } } }

const shown = (places: Place[]): string[] => places.map(({ uri, range: { start } }) =>
  `${uri.slice(uri.lastIndexOf("/") + 1)}:${start.line + 1}:${start.character + 1}`).sort();

/** A workspace in the default mode, and Find References on it as `file:line:column`, counted from 1. */
class Workspace {
  readonly root = mkdtempSync(join(tmpdir(), "pike-lsp-repeated-"));
  server!: TestServer;

  constructor(readonly watchedFiles: boolean) {
    cleanups.push(() => rmSync(this.root, { recursive: true, force: true }));
  }

  async start(): Promise<void> {
    this.server = await createTestServer({
      rootUri: pathToFileURL(this.root).href, watchedFiles: this.watchedFiles, initializationOptions: { diagnosticMode: "off" },
    });
    cleanups.push(() => this.server.teardown());
  }

  uriOf(file: string): string { return pathToFileURL(join(this.root, file)).href; }

  write(file: string, text: string): void { writeFileSync(join(this.root, file), text); }

  open(file: string, text: string): void { this.write(file, text); this.server.openDoc(this.uriOf(file), text); }

  tell(file: string, type: FileChangeType): void {
    this.server.client.sendNotification("workspace/didChangeWatchedFiles", { changes: [{ uri: this.uriOf(file), type }] });
  }

  async references(file: string, line: number, column: number): Promise<string[]> {
    const places = await this.server.client.sendRequest("textDocument/references", {
      textDocument: { uri: this.uriOf(file) }, position: { line: line - 1, character: column - 1 }, context: { includeDeclaration: false },
    }) as Place[];
    return shown(places);
  }

  async definition(file: string, line: number, column: number): Promise<string[]> {
    const answer = await this.server.client.sendRequest("textDocument/definition", {
      textDocument: { uri: this.uriOf(file) }, position: { line: line - 1, character: column - 1 },
    }) as Place | Place[] | null;
    return shown(answer === null ? [] : [answer].flat());
  }
}

describe("a file that appears between two queries", () => {
  for (const watchedFiles of [true, false]) {
    test(watchedFiles ? "is searched once the client says so" : "is searched when the client watches none", async () => {
      const workspace = new Workspace(watchedFiles);
      workspace.write("first.pike", 'inherit "base.pike";\nint a() { return spark; }\n');
      await workspace.start();
      workspace.open("base.pike", "int spark = 1;\n");
      expect(await workspace.references("base.pike", 1, 5)).toEqual(["first.pike:2:18"]);

      workspace.write("second.pike", 'inherit "base.pike";\nint b() { return spark; }\n');
      if (watchedFiles) workspace.tell("second.pike", FileChangeType.Created);
      expect(await workspace.references("base.pike", 1, 5)).toEqual(["first.pike:2:18", "second.pike:2:18"]);
    });
  }

  test("is searched when it is a header, which the client is asked to watch too", async () => {
    const workspace = new Workspace(true);
    workspace.write("main.pike", '#include "extra.h"\nint a() { return spark(); }\n');
    await workspace.start();
    workspace.open("base.pike", "int spark() { return 1; }\n");
    expect(await workspace.references("base.pike", 1, 5)).toEqual([]);

    workspace.write("extra.h", 'inherit "base.pike";\nint b() { return spark(); }\n');
    workspace.tell("extra.h", FileChangeType.Created);
    // Pike gives main.pike the `spark` that its header inherits.
    expect(await workspace.references("base.pike", 1, 5)).toEqual(["extra.h:2:18", "main.pike:2:18"]);
    expect(workspace.server.watchedGlobs).toEqual(PIKE_FILE_GLOBS);
  });
});

/** #372. Pike compiles each of these once the file is there, and `spark` is the one of base.pike. */
describe("a file that others named before it was there", () => {
  const LATE = 'inherit "base.pike";\n';
  const namings: Array<[way: string, main: string, late: string]> = [
    ["inherit", 'inherit "late.pike";\nint a() { return spark(); }\n', "late.pike"],
    ["#include", '#include "late.h"\nint a() { return spark(); }\n', "late.h"],
  ];

  /** main.pike names a file that is not there, and somebody has asked about it. */
  async function namedInVain(main: string, watchedFiles = false): Promise<Workspace> {
    const workspace = new Workspace(watchedFiles);
    workspace.write("main.pike", main);
    await workspace.start();
    workspace.open("base.pike", "int spark() { return 1; }\n");
    expect(await workspace.references("base.pike", 1, 5)).toEqual([]);
    return workspace;
  }

  for (const [way, main, late] of namings) {
    for (const watchedFiles of [true, false]) {
      test(`is followed by the next query: ${way}, ${watchedFiles ? "watched" : "watched by nobody"}`, async () => {
        const workspace = await namedInVain(main, watchedFiles);
        workspace.write(late, LATE);
        if (watchedFiles) workspace.tell(late, FileChangeType.Created);
        expect(await workspace.references("base.pike", 1, 5)).toEqual(["main.pike:2:18"]);
      });
    }
  }

  test("is followed when it came before the first query", async () => {
    const workspace = new Workspace(false);
    await workspace.start();
    workspace.open("base.pike", "int spark() { return 1; }\n");
    workspace.open("main.pike", namings[0][1]);
    expect(await workspace.definition("main.pike", 2, 18)).toEqual([]);
    workspace.write("late.pike", LATE);
    expect(await workspace.references("base.pike", 1, 5)).toEqual(["main.pike:2:18"]);
  });

  test("is followed after a search has read every file", async () => {
    const workspace = await namedInVain(namings[0][1]);
    await workspace.server.client.sendRequest("workspace/symbol", { query: "spark" });
    workspace.write("late.pike", LATE);
    expect(await workspace.references("base.pike", 1, 5)).toEqual(["main.pike:2:18"]);
  });

  for (const isSavedLater of [false, true]) {
    test(`is followed by Go to Definition once it is ${isSavedLater ? "saved from a new buffer" : "opened"}`, async () => {
      const workspace = await namedInVain(namings[0][1]);
      workspace.server.openDoc(workspace.uriOf("main.pike"), namings[0][1]);
      expect(await workspace.definition("main.pike", 2, 18)).toEqual([]);
      if (!isSavedLater) workspace.write("late.pike", LATE);
      workspace.server.openDoc(workspace.uriOf("late.pike"), LATE);
      if (isSavedLater) {
        workspace.write("late.pike", LATE);
        workspace.server.client.sendNotification("textDocument/didSave", { textDocument: { uri: workspace.uriOf("late.pike") } });
      }
      // Looking at the disk ends after the notification does; asked like a user who asks again.
      let found: string[] = [];
      for (let attempt = 0; attempt < 50 && found.length === 0; attempt++) {
        found = await workspace.definition("main.pike", 2, 18);
        if (found.length === 0) await Bun.sleep(20);
      }
      expect(found).toEqual(["base.pike:1:5"]);
    });
  }
});

test("an edit counts in the next query, for the receivers of a name too", async () => {
  const text = (type: string): string => [
    "class A { int size; }", "class B { int size; }", "int main() {", `  ${type} item = ${type}();`, "  return item->size;", "}", "",
  ].join("\n");
  const workspace = new Workspace(false);
  await workspace.start();
  workspace.open("main.pike", text("A"));
  expect(await workspace.references("main.pike", 1, 15)).toEqual(["main.pike:5:16"]);
  expect(await workspace.references("main.pike", 2, 15)).toEqual([]);

  workspace.server.client.sendNotification("textDocument/didChange", {
    textDocument: { uri: workspace.uriOf("main.pike"), version: 99 }, contentChanges: [{ text: text("B") }],
  });
  expect(await workspace.references("main.pike", 1, 15)).toEqual([]);
  expect(await workspace.references("main.pike", 2, 15)).toEqual(["main.pike:5:16"]);
});

describe("FilesOnDisk", () => {
  const asked = (disk: FilesOnDisk, answer: string[] | null = ["a.pike"]) => {
    const walks = { count: 0 };
    return { walks, list: () => disk.list("programs", async () => { walks.count++; return answer; }) };
  };

  test("walks once while the client watches and nothing changes", async () => {
    const disk = new FilesOnDisk();
    disk.isWatched = true;
    const { walks, list } = asked(disk);
    await list();
    expect(await list()).toEqual(["a.pike"]);
    expect(walks.count).toBe(1);
    disk.forget();
    await list();
    expect(walks.count).toBe(2);
  });

  test("walks each time when nobody would say that a file appeared, or the walk failed", async () => {
    const unwatched = asked(new FilesOnDisk());
    await unwatched.list();
    await unwatched.list();
    expect(unwatched.walks.count).toBe(2);
    const disk = new FilesOnDisk();
    disk.isWatched = true;
    const failing = asked(disk, null);
    await failing.list();
    await failing.list();
    expect(failing.walks.count).toBe(2);
  });

  test("does not keep a list that a change overtook", async () => {
    const disk = new FilesOnDisk();
    disk.isWatched = true;
    let walks = 0;
    const find = async (): Promise<string[]> => { walks++; if (walks === 1) disk.forget(); return []; };
    await disk.list("programs", find);
    await disk.list("programs", find);
    expect(walks).toBe(2);
  });
});

test("a cancelled query stops, and says so instead of giving half an answer", async () => {
  const workspace = new Workspace(false);
  workspace.write("main.pike", "int spark;\nint main() { return spark; }\n");
  const index = new WorkspaceIndex({ workspaceRoot: workspace.root });
  const connection = {
    window: { createWorkDoneProgress: async () => ({ begin() {}, report() {}, done() {} }) }, console: { log() {}, info() {}, warn() {}, error() {} },
  } as unknown as Connection;
  await indexWorkspaceFiles({ connection, index, workspaceRoot: workspace.root, indexingMode: "full" });
  const at = { line: 0, character: 4 };
  const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) };
  expect((await occurrencesAt(index, workspace.uriOf("main.pike"), at, { token }))?.uses.length).toBe(1);

  // The message is read when the event loop turns, which the search has to let happen.
  setImmediate(() => { token.isCancellationRequested = true; });
  await expect(occurrencesAt(index, workspace.uriOf("main.pike"), at, { token }))
    .rejects.toMatchObject({ code: LSPErrorCodes.RequestCancelled });
});

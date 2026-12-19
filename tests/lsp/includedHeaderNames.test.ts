/**
 * Names from `#include`d headers stay in the including file's table.
 *
 * Opening a file indexes its headers and then theirs, and indexing `b.h`
 * empties `a.h`, which includes it. The opened file was then rebuilt without
 * the names of `a.h`: the first click on a macro worked and later ones
 * answered nothing, unless the machine was busy enough to change the order.
 * The fixtures print 3 and 1 with Pike 8.0.1116.
 */

import { describe, test, expect } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createTestServer, waitForIndexed, type TestServer } from "./helpers";
import { writeProject } from "../helpers/definitionClicks";
import { initParser, parse } from "../../server/src/parser";
import { WorkspaceIndex } from "../../server/src/features/workspaceIndex";
import { ModificationSource } from "../../server/src/features/workspaceTypes";

const MAIN = '#include "a.h"\nint main() { write("%d\\n", FROM_A + FROM_B); return 0; }\n';

/** An index that reads files from disk when asked for one it does not hold. */
async function indexOf(root: string): Promise<(file: string) => Promise<string[]>> {
  await initParser();
  const index = new WorkspaceIndex({ workspaceRoot: root });
  index.setOnDemandIndexFn(async uri => {
    const text = readFileSync(new URL(uri), "utf8");
    return await index.upsertFile(uri, 1, parse(text, uri), text, ModificationSource.BackgroundIndex);
  });
  return async file => {
    const uri = pathToFileURL(join(root, file)).href;
    // What indexing a file does to the files that depend on it.
    index.rewireDependents(uri);
    const table = await index.getOrIndexSymbolTable(pathToFileURL(join(root, "main.pike")).href);
    return (table?.declarations ?? []).filter(d => d.sourceUri !== undefined).map(d => d.name).sort();
  };
}

describe("names from included headers", () => {
  test("survive the header being emptied by one it includes", async () => {
    const namesAfterIndexing = await indexOf(writeProject({
      "main.pike": MAIN, "a.h": '#include "b.h"\n#define FROM_A 1\n', "b.h": "#define FROM_B 2\n",
    }));
    expect(await namesAfterIndexing("main.pike")).toEqual(["FROM_A", "FROM_B"]);
    expect(await namesAfterIndexing("b.h")).toEqual(["FROM_A", "FROM_B"]);
  });

  test("are found when two headers include each other under a guard", async () => {
    const namesAfterIndexing = await indexOf(writeProject({
      "main.pike": '#include "a.h"\nint main() { write("%d\\n", FROM_A); return 0; }\n',
      "a.h": '#ifndef A\n#define A\n#include "b.h"\n#define FROM_A 1\n#endif\n',
      "b.h": '#ifndef B\n#define B\n#include "a.h"\n#define FROM_B 2\n#endif\n',
    }));
    const names = await namesAfterIndexing("b.h");
    expect(names).toContain("FROM_A");
    expect(names).toContain("FROM_B");
  });

  // `main.pike` was indexed when `a.h` did not declare ADDED yet. Both variants
  // run: Pike prints 5 once the header has the name.
  describe("that the header gains after the includer was indexed", () => {
    const user = '#include "a.h"\nint main() { write("%d\\n", ADDED); return 0; }\n';
    const before = "#define FROM_A 1\n";
    const after = `${before}#define ADDED 5\n`;

    async function clickAfter(change: (server: TestServer, headerUri: string) => Promise<void>): Promise<string[]> {
      const root = writeProject({ "main.pike": user, "a.h": before });
      const server = await createTestServer({ rootUri: pathToFileURL(root).href });
      try {
        const uri = server.openDoc(pathToFileURL(join(root, "main.pike")).href, user);
        const headerUri = pathToFileURL(join(root, "a.h")).href;
        await waitForIndexed(server, [uri, headerUri]);
        const ask = async (): Promise<{ uri: string; range: { start: { line: number } } } | null> =>
          await server.client.sendRequest("textDocument/definition", {
            textDocument: { uri }, position: { line: 1, character: user.split("\n")[1].indexOf("ADDED") + 1 },
          });
        expect(await ask()).toBeNull();
        await change(server, headerUri);
        const found = await ask();
        const names = server.server.index.getSymbolTable(uri)?.declarations.map(d => d.name) ?? [];
        expect(names).toContain("ADDED");
        return found ? [`${found.uri === headerUri ? "a.h" : found.uri}:${found.range.start.line}`] : [];
      } finally {
        await server.teardown();
      }
    }

    test("is seen when the header is edited in the editor", async () => {
      expect(await clickAfter(async (server, uri) => {
        server.openDoc(uri, before);
        await server.client.sendNotification("textDocument/didChange", {
          textDocument: { uri, version: 2 }, contentChanges: [{ text: after }],
        });
      })).toEqual(["a.h:1"]);
    });

    test("is seen when the closed header changes on disk", async () => {
      expect(await clickAfter(async (server, uri) => {
        writeFileSync(new URL(uri), after);
        await server.client.sendNotification("workspace/didChangeWatchedFiles", { changes: [{ uri, type: 2 }] });
        // The event handler reads the file; wait for that, not for an answer.
        const hasName = (): boolean =>
          server.server.index.getSymbolTable(uri)?.declarations.some(d => d.name === "ADDED") ?? false;
        for (let i = 0; i < 40 && !hasName(); i++) await Bun.sleep(25);
      })).toEqual(["a.h:1"]);
    });
  });

  test("answer clicks and completion at every moment after opening the file", async () => {
    const root = writeProject({
      "main.pike": MAIN, "a.h": '#include "b.h"\n#define FROM_A 1\n', "b.h": "#define FROM_B 2\n",
    });
    const server = await createTestServer({ rootUri: pathToFileURL(root).href });
    try {
      const uri = server.openDoc(pathToFileURL(join(root, "main.pike")).href, MAIN);
      const character = MAIN.split("\n")[1].indexOf("FROM_A") + 1;
      const at = { textDocument: { uri }, position: { line: 1, character } };
      // The background indexing settles within this span; before the fix every
      // answer after that was empty. Passing does not depend on the timing.
      for (let i = 0; i < 25; i++) {
        const target = await server.client.sendRequest("textDocument/definition", at) as { uri: string } | null;
        expect(target?.uri).toBe(pathToFileURL(join(root, "a.h")).href);
        const answer = await server.client.sendRequest("textDocument/completion", at) as { items: { label: string }[] };
        expect(answer.items.map(item => item.label)).toContain("FROM_B");
        await Bun.sleep(20);
      }
    } finally {
      await server.teardown();
    }
  });
});

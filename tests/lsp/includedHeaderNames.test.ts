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
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createTestServer } from "./helpers";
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

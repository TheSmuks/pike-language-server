/**
 * What a click must not do again, or at all.
 *
 * Roxen's files do not compile on their own, so every `args->name` in one cost
 * a compilation that failed like the last. And a builtin such as `sprintf` had
 * Roxen's 4,000-line prototypes.pike indexed before it answered nothing. Counts
 * are asserted, not times.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PikeWorker } from "../../server/src/features/pikeWorker";
import { mentionsAtTop } from "../../server/src/features/textMention";
import { forgetRealUris, normalizeUri, pathToUri } from "../../server/src/util/uri";
import { initParser, parse } from "../../server/src/parser";
import { getRoxenPaths } from "../../server/src/features/roxenDetection";
import { WorkspaceIndex } from "../../server/src/features/workspaceIndex";
import { ModificationSource } from "../../server/src/features/workspaceTypes";
import { writeProject } from "../helpers/definitionClicks";
import { pikeAvailable } from "../helpers/pikeAvailable";

describe.skipIf(!pikeAvailable)("what the Pike worker could not answer", () => {
  let worker: PikeWorker;
  const broken = 'RequestID id;\nint main() { return 0; }\n'; // Pike: `Undefined identifier RequestID.`
  const asked = (): number => worker.currentRequestCount;
  beforeAll(() => { worker = new PikeWorker(); worker.start(); });
  afterAll(() => { worker.stop(); });

  test("is asked once for a source that does not compile", async () => {
    const before = asked();
    expect((await worker.typeof_(broken, "id")).error).toBeDefined();
    // The expression, and whether the source itself is to blame.
    expect(asked() - before).toBe(2);
    expect((await worker.typeof_(broken, "id")).error).toBeDefined();
    expect((await worker.typeof_(broken, "other")).error).toBeDefined();
    expect(asked() - before).toBe(2);
  });

  test("does not condemn the other expressions of a source that compiles", async () => {
    const source = "int known = 1;\n";
    expect((await worker.typeof_(source, "unknown_name")).error).toBeDefined();
    expect((await worker.typeof_(source, "known")).error).toBeUndefined();
  });

  test("is asked again after a diagnose, which can add module paths", async () => {
    await worker.typeof_(broken, "id");
    const before = asked();
    await worker.diagnose("int x;\n", "x.pike");
    await worker.typeof_(broken, "id");
    expect(asked() - before).toBeGreaterThan(1);
  });
});

describe("names a text can declare at its top level", () => {
  const text = [
    '//! Like `commented`, as in "said".',
    "#define MACRO 1",
    "class Outer { int member; }",
    'string text = "quoted { " + \'{\';',
    "void call() { sprintf(\"%d\", member); }",
  ].join("\n");
  test.each([
    ["MACRO", true], ["Outer", true], ["text", true], ["call", true],
    ["member", false], ["sprintf", false], ["commented", false], ["quoted", false], ["Out", false],
  ])("%s: %p", (name, expected) => {
    expect(mentionsAtTop(text, name)).toBe(expected);
  });
  test("every name, when braces do not balance", () => {
    expect(mentionsAtTop("#if A\nvoid f() {\n#else\nvoid f(int a) {\n#endif\n}\nint late;\n", "late")).toBe(true);
    expect(mentionsAtTop("}\nint late;\n", "absent")).toBe(true);
  });
  test("an operator", () => {
    expect(mentionsAtTop("int `+(int other) { return 1; }\n", "`+")).toBe(true);
  });
});

describe("the files indexed for a click", () => {
  /** Click `name` in main.pike on an index that reads files when asked for them. */
  async function indexedFor(files: Record<string, string>, name: string, roxen = false): Promise<string[]> {
    await initParser();
    const root = realpathSync(writeProject(files));
    const roxenPaths = roxen ? (await getRoxenPaths(root)).paths : null;
    const index = new WorkspaceIndex({ workspaceRoot: root, ...(roxenPaths ? { roxenPaths } : {}) });
    const indexed: string[] = [];
    const add = async (uri: string) => {
      const text = readFileSync(new URL(uri), "utf8");
      indexed.push(uri.split("/").at(-1) ?? "");
      return await index.upsertFile(uri, 1, parse(text, uri), text, ModificationSource.BackgroundIndex);
    };
    index.setOnDemandIndexFn(add);
    const uri = pathToUri(join(root, roxen ? "server/main.pike" : "main.pike"));
    await add(uri);
    const lines = Object.entries(files).find(([file]) => file.endsWith("main.pike"))?.[1].split("\n") ?? [];
    const line = lines.findIndex(l => l.includes(name));
    expect(await index.resolveCrossFileDefinition(uri, line, lines[line].indexOf(name) + 1)).toBeNull();
    return indexed;
  }

  test("leave out Roxen's prototypes when they do not declare the name", async () => {
    const files = {
      "server/etc/include/module.h": "",
      "server/base_server/roxen.pike": "int start_time;\n",
      "server/base_server/roxenloader.pike": "void create() { }\n",
      "server/base_server/prototypes.pike": 'class RequestID { string f() { return sprintf("x"); } }\n',
      "server/main.pike": 'int main() { sprintf("x"); return 0; }\n',
    };
    expect(await indexedFor(files, "sprintf", true)).toEqual(["main.pike"]);
  });

  // Pike: `Undefined identifier nowhere.` What class Inner inherits gives the
  // file's own `inherit Missing;` no class to mean.
  test("leave out what an unrelated class of an inherited file inherits", async () => {
    expect(await indexedFor({
      "main.pike": 'inherit "lib.pike";\nint main() { return nowhere; }\n',
      "lib.pike": 'inherit Missing;\nclass Inner { inherit "big.pike"; }\n',
      "big.pike": "int unrelated;\n",
    }, "nowhere")).toEqual(["main.pike", "lib.pike"]);
  });
});

describe("the real URI of a path", () => {
  test("is read again once files have changed", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "pike-real-uri-")));
    const [first, second, link] = ["a.pike", "b.pike", "link.pike"].map(name => join(root, name));
    writeFileSync(first, ""); writeFileSync(second, "");
    // Nothing there yet: that answer must not stick.
    expect(normalizeUri(pathToUri(link))).toBe(pathToUri(link));
    symlinkSync(first, link);
    expect(normalizeUri(pathToUri(link))).toBe(pathToUri(first));
    rmSync(link); symlinkSync(second, link);
    forgetRealUris();
    expect(normalizeUri(pathToUri(link))).toBe(pathToUri(second));
    rmSync(root, { recursive: true });
  });
});

/**
 * What a click must not do again, or at all.
 *
 * Roxen's files do not compile on their own, so every `args->name` in one cost
 * a compilation that failed like the last. And a name that led into another file
 * had all of it indexed, function bodies included. Counts are asserted, not times.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PikeWorker } from "../../server/src/features/pikeWorker";
import { FileOutlines } from "../../server/src/features/fileOutline";
import { outlineText } from "../../server/src/features/outlineText";
import { buildSymbolTable } from "../../server/src/features/symbolTable";
import { forgetRealUris, normalizeUri, pathToUri } from "../../server/src/util/uri";
import { initParser, parse } from "../../server/src/parser";
import { WorkspaceIndex } from "../../server/src/features/workspaceIndex";
import { ModificationSource } from "../../server/src/features/workspaceTypes";
import { click, writeProject } from "../helpers/definitionClicks";
import { createTestServer } from "./helpers";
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

describe("the outline of a file", () => {
  const text = [
    '//! Like `commented` { in "text".',
    "#define MACRO(X) { X; }",
    "class Outer (int given) { int member; int read() { return 1; } }",
    'string quoted = "{ ) {" + \'{\';',
    "Stdio.File call(int argument)",
    "{",
    "  int local;",
    "#define INSIDE 1",
    "  class Local { }",
    "}  int after;",
    "enum Kind { ONE, TWO }",
    "void `half=(float f) { }",
  ].join("\n");
  beforeAll(() => initParser());

  /** What other files can see: where, what and of which type. */
  function visible(source: string): string[] {
    const table = buildSymbolTable(parse(source), "file:///x.pike", 1, { declarationsOnly: true }, source);
    const programs = table.scopes.filter(s => s.kind !== "function" && s.kind !== "block");
    return programs.flatMap(s => s.declarations.map(id => table.declById.get(id))).map(d =>
      `${d?.kind} ${d?.declaredType ?? ""} ${d?.name} ${d?.nameRange.start.line}:${d?.nameRange.start.character}`);
  }

  test("declares what the file does, at the same places", () => {
    const full = visible(text).filter(d => !/ (Local|INSIDE) /.test(d));
    expect(visible(outlineText(text))).toEqual(full);
    for (const name of ["MACRO", "Outer", "given", "member", "read", "quoted", "call", "after", "ONE", "half"]) {
      expect(full.some(d => d.includes(` ${name} `))).toBe(true);
    }
  });
  test("leaves out bodies and comments", () => {
    expect(outlineText(text)).not.toMatch(/local|return|commented|INSIDE/);
  });
  test("is the text itself when braces do not balance", () => {
    const branches = "#if A\nvoid f() {\n#else\nvoid f(int a) {\n#endif\n}\nint late;\n";
    expect(outlineText(branches)).toBe(branches);
    expect(outlineText("}\nint late;\n")).toBe("}\nint late;\n");
  });
  test("is not built for a name the file only holds as part of another", async () => {
    const root = writeProject({ "proto.pike": "enum Flag { LOW }\nstring _sprintf() { return sprintf(\"\"); }\n" });
    const uri = pathToUri(join(root, "proto.pike"));
    const outlines = new FileOutlines();
    expect(await outlines.table(uri, "sprintf")).toBeNull();
    expect((await outlines.table(uri, "LOW"))?.declarations.map(d => d.name)).toContain("LOW");
  });
  test("is read again after a change on disk", async () => {
    const root = writeProject({ "lib.pike": "int before;\n" });
    const uri = pathToUri(join(root, "lib.pike"));
    const outlines = new FileOutlines();
    const names = async (): Promise<string[] | undefined> => (await outlines.table(uri))?.declarations.map(d => d.name);
    expect(await names()).toEqual(["before"]);
    writeFileSync(join(root, "lib.pike"), "int later;\n");
    outlines.forget();
    expect(await names()).toEqual(["later"]);
  });
});

describe("a click into a file nobody opened", () => {
  // Pike: `Undefined identifier nowhere.` What class Inner inherits gives the
  // file's own `inherit Missing;` no class to mean.
  test("does not read what an unrelated class of an inherited file inherits", async () => {
    await initParser();
    const root = realpathSync(writeProject({
      "main.pike": 'inherit "lib.pike";\nint main() { return nowhere; }\n',
      "lib.pike": 'inherit Missing;\nclass Inner { inherit "big.pike"; }\n',
      "big.pike": "int unrelated;\n",
    }));
    const index = new WorkspaceIndex({ workspaceRoot: root });
    const outlines = new FileOutlines();
    const read: string[] = [];
    index.setOnDemandIndexFn(async () => null, async (uri) => {
      read.push(uri.split("/").at(-1) ?? "");
      return await outlines.table(uri);
    });
    const uri = pathToUri(join(root, "main.pike"));
    const text = readFileSync(join(root, "main.pike"), "utf8");
    await index.upsertFile(uri, 1, parse(text, uri), text, ModificationSource.DidOpen);
    expect(await index.resolveCrossFileDefinition(uri, 1, text.split("\n")[1].indexOf("nowhere"))).toBeNull();
    expect([...new Set(read)]).toEqual(["lib.pike"]);
  });

  // References need the bodies an outline leaves out.
  test("leaves the index without a partial table", async () => {
    const root = writeProject({
      "main.pike": 'inherit "lib.pike";\nint main() { return shared(); }\n',
      "lib.pike": "int shared() { return 1; }\nint other() { return shared(); }\n",
    });
    const server = await createTestServer({ rootUri: pathToUri(root) });
    expect(await click(server, root, "main.pike", "int main", "shared", 0)).toBe("lib.pike: int shared() { return 1; }");
    const table = await server.server.index.getOrIndexSymbolTable(pathToUri(join(root, "lib.pike")));
    expect(table?.references.map(r => r.name)).toContain("shared");
    await server.teardown();
  });
});

// The file stays out of the index: the open document does not depend on it.
test("a click sees a file nobody opened as it is now", async () => {
  const root = writeProject({
    "main.pike": "int main() { .lib lib = .lib(); return lib->shared(); }\n",
    "lib.pike": "int shared() { return 1; }\n",
  });
  const server = await createTestServer({ rootUri: pathToUri(root) });
  const clickShared = (): Promise<string | null> => click(server, root, "main.pike", "int main", "shared", 0);
  expect(await clickShared()).toBe("lib.pike: int shared() { return 1; }");
  writeFileSync(join(root, "lib.pike"), "\n\nint shared() { return 2; }\n");
  server.client.sendNotification("workspace/didChangeWatchedFiles", {
    changes: [{ uri: pathToUri(join(root, "lib.pike")), type: 2 }],
  });
  expect(await clickShared()).toBe("lib.pike: int shared() { return 2; }");
  await server.teardown();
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

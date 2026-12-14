/**
 * Regression: `import Lib; inherit Base;` — the inherit names a program that
 * only resolves through the preceding import. Go-to-definition on `Base` must
 * land on the program the import makes visible.
 *
 * Method: a temp workspace holds a directory module (DirLib.pmod/Base.pike) and
 * a file module (FileLib.pmod with `class Base`). `pike -M. a.pike` prints
 * "dir" and `pike -M. b.pike` prints "file", so both inherits resolve through
 * the import in the real compiler.
 *
 * The same holds when the import (or the class itself) comes from an
 * `#include`d header: c.pike, d.pike and e.pike print "dir", "file" and "hdr".
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { createTestServer, waitForFileEntry, type TestServer } from "./helpers";

interface Range { start: { line: number; character: number }; end: { line: number; character: number } }
interface Location { uri: string; range: Range }

const DIR_BASE_SRC = `string hello() { return "dir"; }\n`;
const FILE_LIB_SRC = `// file module\nclass Base { string hello() { return "file"; } }\n`;
const A_SRC = `import DirLib;\ninherit Base;\nint main() { write(hello() + "\\n"); return 0; }\n`;
const B_SRC = `import FileLib;\ninherit Base;\nint main() { write(hello() + "\\n"); return 0; }\n`;
const CLS_H_SRC = `// header\nclass Base { string hello() { return "hdr"; } }\n`;
const includer = (header: string): string =>
  `#include "${header}"\ninherit Base;\nint main() { write(hello() + "\\n"); return 0; }\n`;
const INCLUDERS: Record<string, string> = {
  "c.pike": includer("dir.h"),
  "d.pike": includer("file.h"),
  "e.pike": includer("cls.h"),
  // Same text as e.pike after preprocessing; pike prints "same".
  "f.pike": `class Base { string hello() { return "same"; } }\ninherit Base;\nint main() { write(hello() + "\\n"); return 0; }\n`,
};

describe("inherit of a name made visible by import", () => {
  let server: TestServer;
  let root: string;
  const uri = (name: string): string => pathToFileURL(join(root, name)).href;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "pike-inherit-import-"));
    mkdirSync(join(root, "DirLib.pmod"));
    writeFileSync(join(root, "DirLib.pmod", "Base.pike"), DIR_BASE_SRC);
    writeFileSync(join(root, "FileLib.pmod"), FILE_LIB_SRC);
    writeFileSync(join(root, "a.pike"), A_SRC);
    writeFileSync(join(root, "b.pike"), B_SRC);
    writeFileSync(join(root, "dir.h"), "import DirLib;\n");
    writeFileSync(join(root, "file.h"), "import FileLib;\n");
    writeFileSync(join(root, "cls.h"), CLS_H_SRC);
    server = await createTestServer({ rootUri: pathToFileURL(root).href });
    server.openDoc(uri("a.pike"), A_SRC);
    server.openDoc(uri("b.pike"), B_SRC);
    for (const [name, src] of Object.entries(INCLUDERS)) {
      writeFileSync(join(root, name), src);
      server.openDoc(uri(name), src);
    }
    await waitForFileEntry(server, [uri("a.pike"), uri("b.pike"), ...Object.keys(INCLUDERS).map(uri)], 60000);
  });

  afterAll(async () => {
    await server.teardown();
    try { rmSync(root, { recursive: true, force: true }); } catch { /* ignore */ }
  });

  async function defineAt(file: string, line: number, character: number): Promise<Location | null> {
    const res = await server.client.sendRequest("textDocument/definition", {
      textDocument: { uri: uri(file) }, position: { line, character },
    }) as Location | Location[] | null;
    return Array.isArray(res) ? res[0] ?? null : res;
  }

  test("directory module: inherit Base → DirLib.pmod/Base.pike", async () => {
    const target = await defineAt("a.pike", 1, 9);
    expect(target?.uri).toBe(pathToFileURL(join(root, "DirLib.pmod", "Base.pike")).href);
  });

  test("file module: inherit Base → class Base in FileLib.pmod", async () => {
    const target = await defineAt("b.pike", 1, 9);
    expect(target?.uri).toBe(uri("FileLib.pmod"));
    expect(target?.range.start.line).toBe(1);
  });

  test("#include of an import (directory module) → DirLib.pmod/Base.pike", async () => {
    const target = await defineAt("c.pike", 1, 9);
    expect(target?.uri).toBe(pathToFileURL(join(root, "DirLib.pmod", "Base.pike")).href);
  });

  test("#include of an import (file module) → class Base in FileLib.pmod", async () => {
    const target = await defineAt("d.pike", 1, 9);
    expect(target?.uri).toBe(uri("FileLib.pmod"));
    expect(target?.range.start.line).toBe(1);
  });

  test("#include of a class → class Base in the header", async () => {
    const target = await defineAt("e.pike", 1, 9);
    expect(target?.uri).toBe(uri("cls.h"));
    expect(target?.range.start.line).toBe(1);
  });

  test("a class declared in the same file → that class", async () => {
    const target = await defineAt("f.pike", 1, 9);
    expect(target?.uri).toBe(uri("f.pike"));
    expect(target?.range.start.line).toBe(0);
  });
});

/**
 * Regression: Go to Definition on an inherit binds its name as Pike does.
 *
 * Goal: the first name of an inherit path is bound from the program's own
 * inherits and imports before the module path is asked, the last import wins,
 * `import "dir";` counts, a file inside a module tree finds that tree, and a
 * bare name the file's table bound to an inherit leads to the inherited class.
 *
 * Method: every candidate target returns its own token from `hello()`. Each
 * case runs the file with `pike -M <module root>`, reads the token Pike
 * prints, and expects Go to Definition to land on the candidate carrying that
 * token. Pike decides the expectation, never this file. The server sees one
 * open file and default settings, as in an editor.
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { createTestServer, type TestServer } from "./helpers";
import { pikeAvailable, PIKE_BINARY } from "../helpers/pikeAvailable";

interface Location { uri: string; range: { start: { line: number; character: number } } }

const hello = (token: string): string => `string hello() { return "${token}"; }\n`;
const klass = (name: string, token: string): string => `class ${name} { ${hello(token).trim()} }\n`;
const MAIN = `int main() { write(hello() + "\\n"); return 0; }\n`;

/** Every file of the workspace. A token names the file, and the line, that returns it. */
const FILES: Record<string, string> = {
  // Decoys on the module path (the workspace root) and beside the files.
  "Thing.pike": hello("root-thing"),
  "Path.pmod/Thing.pike": hello("root-path-thing"),
  "Some.pmod/Path.pmod/Thing.pike": hello("some-path-thing"),
  "Some.pmod/Path.pmod/module.pmod": `// Members of Some.Path.\n${klass("Klass", "some-path-klass")}`,
  "Some.pmod/Deep.pmod/More.pmod/Leaf.pike": hello("leaf"),
  "Some.pmod/Deep.pmod/More.pmod/Bag.pmod": `// A file module.\n${klass("Inner", "inner")}`,
  "DirLib.pmod/Base.pike": hello("dirlib-base"),
  "FileLib.pmod": `// A file module.\n${klass("Base", "filelib-base")}`,
  "Mod.pmod": `// A file module.\n${klass("Frame", "mod-frame")}`,
  "frames.pike": `// A program with a class.\n${klass("Frame", "frames-frame")}`,
  "lib/Thing.pike": hello("lib-thing"),
  "lib/LibMod.pmod": `// A file module.\n${klass("Klass", "lib-klass")}`,
  "nested/dir/up.pike": `import "../../lib";\ninherit Thing;\n${MAIN}`,
  "import_over_path.pike": `import Some.Path;\ninherit Thing;\n${MAIN}`,
  "dotted_over_path.pike": `import Some;\ninherit Path.Thing;\n${MAIN}`,
  "dotted_class.pike": `import Some;\ninherit Path.Klass;\n${MAIN}`,
  "dotted_directory.pike": `import Some.Deep;\ninherit More.Bag.Inner;\n${MAIN}`,
  "last_import_dir.pike": `import FileLib;\nimport DirLib;\ninherit Base;\n${MAIN}`,
  "last_import_file.pike": `import DirLib;\nimport FileLib;\ninherit Base;\n${MAIN}`,
  "list_directory.pike": `import Some.Deep.More;\ninherit Leaf;\n${MAIN}`,
  "string_import.pike": `import "lib";\ninherit Thing;\n${MAIN}`,
  "string_import_dotted.pike": `import "lib";\ninherit LibMod.Klass;\n${MAIN}`,
  "inherit_over_import.pike":
    `import Mod;\ninherit "frames.pike";\nclass K {\n  inherit Frame;\n}\nint main() { write(K()->hello() + "\\n"); return 0; }\n`,
  "bare_name.pike":
    `import Some.Path;\nclass Mine {\n  inherit Klass;\n  Klass other = Klass();\n}\n` +
    `int main() { write(Mine()->other->hello() + "\\n"); return 0; }\n`,
  // A module tree below the workspace root: only `-M sub/lib` reaches it.
  "sub/lib/Tree.pmod/Other.pmod": `// A file module.\n${klass("Widget", "tree-widget")}`,
  "sub/lib/Tree.pmod/Path.pmod/User.pike": `import Tree.Other;\ninherit Widget;\n`,
  "tree_main.pike": `int main() { write(Tree.Path.User()->hello() + "\\n"); return 0; }\n`,
};

/** token → where its declaration is: the class line, or the top of a program file. */
const TOKEN_TARGETS: Record<string, [file: string, line: number]> = {
  "root-thing": ["Thing.pike", 0],
  "root-path-thing": ["Path.pmod/Thing.pike", 0],
  "some-path-thing": ["Some.pmod/Path.pmod/Thing.pike", 0],
  "some-path-klass": ["Some.pmod/Path.pmod/module.pmod", 1],
  "leaf": ["Some.pmod/Deep.pmod/More.pmod/Leaf.pike", 0],
  "inner": ["Some.pmod/Deep.pmod/More.pmod/Bag.pmod", 1],
  "dirlib-base": ["DirLib.pmod/Base.pike", 0],
  "filelib-base": ["FileLib.pmod", 1],
  "mod-frame": ["Mod.pmod", 1],
  "frames-frame": ["frames.pike", 1],
  "lib-thing": ["lib/Thing.pike", 0],
  "lib-klass": ["lib/LibMod.pmod", 1],
  "tree-widget": ["sub/lib/Tree.pmod/Other.pmod", 1],
};

interface Case {
  title: string;
  /** The file opened and clicked in. */
  file: string;
  /** The click: the n-th occurrence (0-based) of `name` on `line`. */
  line: number; name: string; occurrence?: number;
  /** What Pike runs, and its `-M` directory, when the clicked file has no main(). */
  run?: string; modulePath?: string;
}

const CASES: Case[] = [
  { title: "an import hides a program on the module path", file: "import_over_path.pike", line: 1, name: "Thing" },
  { title: "an import hides a module on the module path", file: "dotted_over_path.pike", line: 1, name: "Thing" },
  { title: "a dotted path through an import lands on the class", file: "dotted_class.pike", line: 1, name: "Klass" },
  { title: "a dotted path through an imported directory", file: "dotted_directory.pike", line: 1, name: "Inner" },
  { title: "the last import wins: a directory module", file: "last_import_dir.pike", line: 2, name: "Base" },
  { title: "the last import wins: a file module", file: "last_import_file.pike", line: 2, name: "Base" },
  { title: 'import "dir" gives its program files', file: "string_import.pike", line: 1, name: "Thing" },
  { title: 'import "dir" gives its modules', file: "string_import_dotted.pike", line: 1, name: "Klass" },
  { title: 'import "../dir" resolves from the importing file', file: "nested/dir/up.pike", line: 1, name: "Thing" },
  { title: "an inherited class hides an imported one", file: "inherit_over_import.pike", line: 3, name: "Frame" },
  { title: "a bare type name after `inherit Klass;` is the class", file: "bare_name.pike", line: 3, name: "Klass" },
  { title: "a bare call after `inherit Klass;` is the class", file: "bare_name.pike", line: 3, name: "Klass", occurrence: 1 },
  {
    title: "a file inside a module tree below the root finds the tree",
    file: "sub/lib/Tree.pmod/Path.pmod/User.pike", line: 1, name: "Widget", run: "tree_main.pike", modulePath: "sub/lib",
  },
];

describe.skipIf(!pikeAvailable)("inherit names bound through inherits and imports", () => {
  let server: TestServer;
  let root: string;
  const uri = (file: string): string => pathToFileURL(join(root, file)).href;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "pike-inherit-binding-"));
    for (const [file, text] of Object.entries(FILES)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    }
    server = await createTestServer({ rootUri: pathToFileURL(root).href });
  });

  afterAll(async () => {
    await server.teardown();
    rmSync(root, { recursive: true, force: true });
  });

  /** The token Pike prints: the candidate the real compiler binds. */
  function pikeToken(c: Case): string {
    const args = ["-M", join(root, c.modulePath ?? "."), join(root, c.run ?? c.file)];
    return execFileSync(PIKE_BINARY, args, { encoding: "utf8", timeout: 30_000 }).trim();
  }

  function column(c: Case): number {
    const text = FILES[c.file].split("\n")[c.line];
    let at = -1;
    for (let n = 0; n <= (c.occurrence ?? 0); n++) at = text.indexOf(c.name, at + 1);
    expect(at).toBeGreaterThanOrEqual(0);
    return at + 1;
  }

  for (const c of CASES) {
    test(c.title, async () => {
      const token = pikeToken(c);
      const expected = TOKEN_TARGETS[token];
      expect(expected).toBeDefined();
      server.openDoc(uri(c.file), FILES[c.file]);
      const result = await server.client.sendRequest("textDocument/definition", {
        textDocument: { uri: uri(c.file) }, position: { line: c.line, character: column(c) },
      }) as Location | Location[] | null;
      const [target] = [result].flat();
      expect([target?.uri, target?.range.start.line]).toEqual([uri(expected[0]), expected[1]]);
    });
  }

  // No Pike output names "the files of a module"; the expectation is the directory's contents.
  test("an import of a directory module without module.pmod lists its files", async () => {
    const file = "list_directory.pike";
    server.openDoc(uri(file), FILES[file]);
    const result = await server.client.sendRequest("textDocument/definition", {
      textDocument: { uri: uri(file) }, position: { line: 0, character: FILES[file].indexOf("More") + 1 },
    }) as Location[];
    expect([result].flat().map(location => location?.uri)).toEqual([
      uri("Some.pmod/Deep.pmod/More.pmod/Bag.pmod"), uri("Some.pmod/Deep.pmod/More.pmod/Leaf.pike"),
    ]);
  });
});

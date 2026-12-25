/**
 * A rename to a name that is already in use (#301).
 *
 * `§` marks the name to rename. Where the server refuses, Pike runs the edits
 * it would have made (those of a rename to an unused name, with the new name
 * in them) and must show that the program is no longer the same. Where the
 * other name is only out of reach, the rename must go through and change
 * nothing.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createTestServer, type TestServer } from "./helpers";
import { PIKE_BINARY, pikeAvailable } from "../helpers/pikeAvailable";

type Files = Record<string, string>;
interface Edit { range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string }

const main = (body: string): string => `int main() { ${body} return 0; }\n`;
const inUse = (name: string, at: string): string => `"${name}" is already used at ${at}`;
const otherwise = (name: string, at: string): string => `"${name}" means something else at ${at}`;
const declared = (name: string, at: string): string => `"${name}" is already declared at ${at}`;

const REFUSED: Array<[why: string, newName: string, message: string, files: Files]> = [
  ["a member, to one that a subclass has from a header in its body", "twice", declared("twice", "val.h:1:5"), {
    "val.h": "int twice() { return 6; }\n",
    "main.pike": `class Zero { int §seen() { return 1; } int ask() { return seen(); } }\nclass Over {\n  inherit Zero;\n#include "val.h"\n}\n${main("write(\"%d\", Over()->ask());")}` }],
  ["a function of a header in the body of a class, to one that the class inherits", "seen", declared("seen", "main.pike:1:18"), {
    "val.h": "int §twice() { return 6; }\n",
    "main.pike": `class Zero { int seen() { return 1; } int ask() { return seen(); } }\nclass Over {\n  inherit Zero;\n#include "val.h"\n}\n${main("write(\"%d\", Over()->ask() + Over()->twice());")}` }],
  ["the name of an inherit, to a class around a use in another file", "Inner", declared("Inner", "main.pike:2:7"), {
    "base.pike": "int rate() { return 4; }\n", "mid.pike": "inherit \"base.pike\" : §low;\n",
    "main.pike": `inherit "mid.pike";\nclass Inner { int ask() { return low::rate(); } }\n${main("write(\"%d\", Inner()->ask());")}` }],
  ["the name of an inherit, to that of one nearer to a use", "near", declared("near", "side.pike:1:9"), {
    "base.pike": "int rate() { return 4; }\n", "other.pike": "int rate() { return 9; }\n",
    "mid.pike": "inherit \"base.pike\" : §low;\n", "side.pike": "inherit \"other.pike\" : near;\n",
    "main.pike": `inherit "mid.pike";\ninherit "side.pike";\n${main("write(\"%d\", low::rate());")}` }],
  ["a parameter, to a global that the function reads", "count", inUse("count", "main.pike:2:29"), {
    "main.pike": `int count = 1;\nint add(int §n) { return n + count; }\n${main("write(\"%d\", add(5));")}` }],
  ["a global, to a parameter of a function that reads it", "n", otherwise("n", "main.pike:2:29"), {
    "main.pike": `int §count = 1;\nint add(int n) { return n + count; }\n${main("write(\"%d\", add(5));")}` }],
  ["a member, to a local of a method", "alpha", otherwise("alpha", "main.pike:1:64"), {
    "main.pike": `class Pair { int §left = 10; int diff() { int alpha = 5; return left + alpha; } }\n${main("write(\"%d\", Pair()->diff());")}` }],
  ["a member, to a global that a method reads", "alpha", inUse("alpha", "main.pike:2:48"), {
    "main.pike": `int alpha = 1;\nclass Pair { int §left = 10; int sum() { return alpha + left; } }\n${main("write(\"%d\", Pair()->sum());")}` }],
  ["a local, to another of the same block", "b", declared("b", "main.pike:1:29"), {
    "main.pike": main("int §a = 1; int b = 2; write(\"%d\", a + b);") }],
  ["a local, to a parameter that is not read", "a", declared("a", "main.pike:1:11"), {
    "main.pike": `int f(int a) { int §b = 2; return b; }\n${main("write(\"%d\", f(1));")}` }],
  ["a member, to one of the same class", "size", declared("size", "main.pike:1:26"), {
    "main.pike": `class A { int §width; int size() { return 4; } }\n${main("A a = A(); write(\"%d%d\", a->width, a->size());")}` }],
  ["a member, to an inherited one", "size", declared("size", "main.pike:1:15"), {
    "main.pike": `class A { int size() { return 4; } int s() { return size(); } }\nclass B { inherit A; int §width() { return 5; } }\n${main("write(\"%d%d\", B()->s(), B()->width());")}` }],
  ["a member, to one of a subclass", "width", declared("width", "main.pike:2:26"), {
    "main.pike": `class A { int §size() { return 4; } int s() { return size(); } }\nclass B { inherit A; int width() { return 5; } }\n${main("write(\"%d%d\", B()->s(), B()->width());")}` }],
  ["a member, to one that code asks for and does not get", "width", inUse("width", "main.pike:2:40"), {
    "main.pike": `class A { int §size = 4; }\n${main("A a = A(); write(\"%O\", a->width);")}` }],
  ["a member, to one asked of an object of unknown type", "width", "\"width\" is already used at main.pike:4:37, and could come to mean this \"size\" there: the type", {
    "main.pike": `class A { int §size = 4; }\nclass B { int width = 5; }\nmixed pick(int i) { return i ? A() : B(); }\n${main("write(\"%O%O\", pick(0)->width, pick(1)->width); return A()->size - 4;")}` }],
  ["a constant of a module, to a function there", "answer", declared("answer", "Feat.pmod:2:5"), {
    "Feat.pmod": "constant §fast_path = 1;\nint answer() { return 42; }\n",
    "main.pike": main("write(\"%O %O\", Feat.fast_path, Feat.answer());") }],
  ["a function, to a builtin that the file uses", "sizeof", inUse("sizeof", "main.pike:2:28"), {
    "main.pike": `int §half(int n) { return n / 2; }\n${main("write(\"%d%d\", sizeof(\"four\"), half(4));")}` }],
  ["a global, to a builtin used where a parameter hides that global", "sizeof", inUse("sizeof", "main.pike:2:32"), {
    "main.pike": `int §half(int n) { return n / 2; }\nint size(string half) { return sizeof(half); }\n${main("write(\"%d%d\", size(\"abc\"), half(4));")}` }],
  ["a function of an imported module, to a builtin used beside another of its name", "write", inUse("write", "main.pike:2:14"), {
    "Lib.pmod": "int §main() { return 1; }\n",
    "main.pike": `import Lib;\n${main("write(\"%d\", Lib.main());")}` }],
  ["a member, to a class that a class inherits beside its own", "B", inUse("B", "main.pike:3:30"), {
    "main.pike": `class A { int §value() { return 1; } }\nclass B { int value() { return 2; } }\nclass C { inherit A; inherit B; int sum() { return value(); } }\n${main("write(\"%d\", C()->sum());")}` }],
  ["a class, to a module that the file uses", "String", inUse("String", "main.pike:2:20"), {
    "main.pike": `class §Text { int n = 1; }\n${main("write(String.capitalize(\"a\") + Text()->n);")}` }],
  ["a function, to one that Pike calls", "create", "Pike itself calls \"create\"", {
    "main.pike": `class A { int n = 1; void §reset() { n = 0; } }\n${main("write(\"%d\", A()->n);")}` }],
  ["a member, to a name the class looks up", "tag_b", "looks members up by name", {
    "main.pike": `class A { int tag_a = 1; int §other = 2; array names() { return glob("tag_*", indices(this)); } }\n${main("write(\"%d\", sizeof(A()->names()));")}` }],
  ["a local, to a macro", "LIMIT", "\"LIMIT\" is a macro, defined at main.pike:1:9", {
    "main.pike": `#define LIMIT 10\n${main("int §n = 1; write(\"%d\", n + LIMIT);")}` }],
  ["a macro, to a variable", "n", inUse("n", "main.pike:2:46"), {
    "main.pike": `#define §LIMIT 10\n${main("int n = 1; write(\"%d%d\", LIMIT, n);")}` }],
  ["a macro's parameter, to a name in its text", "base", inUse("base", "main.pike:2:23"), {
    "main.pike": `int base = 7;\n#define ADD(§x) ((x) + base)\n${main("write(\"%d\", ADD(1));")}` }],
  ["a global that a macro reads, to the macro's parameter", "x", declared("x", "main.pike:2:13"), {
    "main.pike": `int §base = 7;\n#define ADD(x) ((x) + base)\n${main("write(\"%d\", ADD(1));")}` }],
  ["a global that a macro reads, to a local where that is used", "r", otherwise("r", "main.pike:3:37"), {
    "main.pike": `int §base = 7;\n#define ADD(x) ((x) + base)\n${main("int r = 1; write(\"%d\", ADD(r));")}` }],
  ["a local, to a global that a macro reads where the local is", "base", inUse("base", "main.pike:2:23"), {
    "main.pike": `int base = 7;\n#define ADD(x) ((x) + base)\n${main("int §r = 1; write(\"%d\", ADD(2) + r);")}` }],
  ["a member, to a global that a method reads and an included header too", "level", inUse("level", "main.pike:3:45"), {
    "log.h": "int twice() { return level * 2; }\n",
    "main.pike": `int level = 3;\n#include "log.h"\nclass Kid { int §depth = 1; int g() { return level; } }\n${main("write(\"%d%d\", twice(), Kid()->g());")}` }],
  ["a function, to a builtin that an included header uses", "sizeof", inUse("sizeof", "log.h:1:22"), {
    "log.h": "int three() { return sizeof(\"abc\"); }\n",
    "main.pike": `int §half(int n) { return n / 2; }\n#include "log.h"\n${main("write(\"%d%d\", three(), half(4));")}` }],
];

const KEPT: Array<[why: string, newName: string, files: Files]> = [
  ["a macro, to a name that only a file without the macro uses", "depth", {
    "other.pike": "int depth = 3;\nint twice() { return depth * 2; }\n",
    "main.pike": `#define §LIMIT 10\n${main("write(\"%d\", LIMIT);")}` }],
  ["a parameter, to a global that the function does not read", "count", {
    "main.pike": `int count = 1;\nint twice(int §n) { return n + n; }\n${main("write(\"%d\", twice(5) + count);")}` }],
  ["a global, to a local of a function that does not read it", "n", {
    "main.pike": `int §count = 1;\nint twice(int n) { return n + n; }\n${main("write(\"%d\", twice(5) + count);")}` }],
  ["a member, to one of an unrelated class", "deep", {
    "main.pike": `class A { int §tall = 1; }\nclass B { int deep = 2; }\n${main("A a = A(); B b = B(); write(\"%d%d\", a->tall, b->deep);")}` }],
  ["a local, to one of a block beside it", "b", {
    "main.pike": main("{ int §a = 1; write(\"%d\", a); } { int b = 2; write(\"%d\", b); }") }],
  ["a variable, to the name of its class", "Box", {
    "main.pike": `class Box { int w = 2; }\nint f(Box §b) { return b->w; }\n${main("write(\"%d\", f(Box()));")}` }],
  ["the name of an inherit, to a function of the class", "own", {
    "main.pike": `class A { int f() { return 1; } }\nclass B { inherit A : §base; int own() { return 2; } int f() { return base::f() + own(); } }\n${main("write(\"%d\", B()->f());")}` }],
  ["a global, to a macro's parameter", "x", {
    "main.pike": `#define TWICE(x) ((x) * 2)\nint §n = 3;\n${main("write(\"%d\", TWICE(n));")}` }],
];

const refusalOf = (rename: Promise<unknown>): Promise<string> => rename.then(() => "accepted", (error: Error) => error.message);

describe.skipIf(!pikeAvailable)("a new name that is already in use", () => {
  let root: string;
  let server: TestServer;
  let next = 0;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "rename-in-use-"));
    server = await createTestServer({ rootUri: pathToFileURL(root).href });
  });
  afterAll(async () => {
    await server.teardown();
    rmSync(root, { recursive: true, force: true });
  });

  function program(marked: Files) {
    const directory = join(root, `case${next++}`);
    const files = Object.fromEntries(Object.entries(marked).map(([name, text]) => [name, text.replace("§", "")]));
    const [file, text] = Object.entries(marked).find(([, each]) => each.includes("§")) ?? ["", ""];
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(dirname(join(directory, name)), { recursive: true });
      writeFileSync(join(directory, name), content);
    }
    const uri = pathToFileURL(join(directory, file)).href;
    server.openDoc(uri, files[file]);
    const before = text.slice(0, text.indexOf("§")).split("\n");
    const position = { line: before.length - 1, character: before[before.length - 1].length };
    return {
      directory, files,
      rename: async (newName: string): Promise<{ changes: Record<string, Edit[]> }> =>
        await server.client.sendRequest("textDocument/rename", { textDocument: { uri }, position, newName }),
    };
  }

  function run(directory: string) {
    const { status, stdout } = spawnSync(PIKE_BINARY, [`-M${directory}`, join(directory, "main.pike")], { encoding: "utf8", cwd: directory });
    return { status, stdout };
  }

  /** Run the program with the edits, `newName` written instead of what they say. */
  function runEdited({ directory, files }: { directory: string; files: Files }, changes: Record<string, Edit[]>, newName: string) {
    for (const [uri, edits] of Object.entries(changes)) {
      const path = fileURLToPath(uri);
      const lines = files[path.slice(directory.length + 1)].split("\n");
      const lastFirst = [...edits].sort((a, b) => b.range.start.line - a.range.start.line || b.range.start.character - a.range.start.character);
      for (const { range: { start, end } } of lastFirst) {
        lines[start.line] = lines[start.line].slice(0, start.character) + newName + lines[start.line].slice(end.character);
      }
      writeFileSync(path, lines.join("\n"));
    }
    return run(directory);
  }

  for (const [why, newName, message, files] of REFUSED) {
    test(`refused: ${why}`, async () => {
      const asked = program(files);
      const before = run(asked.directory);
      expect(before.status).toBe(0);
      const { changes } = await asked.rename("zqRenamed");
      const refusal = await refusalOf(asked.rename(newName));
      expect(runEdited(asked, changes, "zqRenamed")).toEqual(before);
      expect(runEdited(asked, changes, newName)).not.toEqual(before);
      expect(refusal.replaceAll(/case\d+\//g, "")).toContain(message);
      expect(refusal).toEndWith("Choose another name.");
    });
  }

  for (const [why, newName, files] of KEPT) {
    test(`accepted: ${why}`, async () => {
      const asked = program(files);
      const before = run(asked.directory);
      expect(before.status).toBe(0);
      const { changes } = await asked.rename(newName);
      expect(Object.values(changes).flat().every(({ newText }) => newText === newName)).toBe(true);
      expect(runEdited(asked, changes, newName)).toEqual(before);
    });
  }

  for (const newName of ["this", "this_object", "this_program"]) {
    test(`refused: ${newName}, which means the current object or program`, async () => {
      const { rename } = program({ "main.pike": main("int §n = 1; write(\"%d\", n);") });
      expect(await refusalOf(rename(newName))).toBe(`"${newName}" is how Pike code names the object or program it is in.`);
    });
  }
});

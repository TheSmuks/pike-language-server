/**
 * The keys of a mapping that a function already uses (ADR 0067, #313): in
 * completion after `args->` and in `args["`, and in hover.
 *
 * Pike says which keys a function has used: the first test runs a function that
 * writes a key in every form, and takes the keys from the mapping it leaves.
 * What the server offers at its end must be those.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PIKE_BINARY, pikeAvailable } from "../helpers/pikeAvailable";
import { startStdioServer } from "../helpers/stdioClient";
import { createTestServer, type TestServer } from "./helpers";

interface Item { label: string; detail?: string; textEdit?: { newText: string; range: { start: { character: number }; end: { character: number } } } }
interface Location { uri: string; range: { start: { line: number; character: number }; end: { line: number; character: number } } }

let server: TestServer;
let documents = 0;
beforeAll(async () => { server = await createTestServer(); });
afterAll(async () => { await server.teardown(); });

/** Open `marked` and give the place of its `§`. */
function placeIn(marked: string): { textDocument: { uri: string }; position: { line: number; character: number } } {
  const before = marked.slice(0, marked.indexOf("§")).split("\n");
  const uri = server.openDoc(`file:///mapping-keys/${documents++}.pike`, marked.replace("§", ""));
  return { textDocument: { uri }, position: { line: before.length - 1, character: before[before.length - 1].length } };
}

async function itemsIn(marked: string, triggerCharacter?: string): Promise<Item[]> {
  const context = triggerCharacter ? { triggerKind: 2, triggerCharacter } : { triggerKind: 1 };
  return (await server.client.sendRequest("textDocument/completion", { ...placeIn(marked), context }) as { items: Item[] }).items;
}

const keysIn = async (marked: string): Promise<string[]> => (await itemsIn(marked)).map(({ label }) => label).sort();

const at = (line: number, character: number, length: number): Location["range"] => ({ start: { line, character }, end: { line, character: character + length } });

async function definitionIn(marked: string): Promise<Location["range"][]> {
  const found = await server.client.sendRequest("textDocument/definition", placeIn(marked)) as Location | Location[] | null;
  return [found ?? []].flat().map(({ range }) => range);
}

async function hoverIn(marked: string): Promise<string | null> {
  const hover = await server.client.sendRequest("textDocument/hover", placeIn(marked)) as { contents: { value: string } } | null;
  return hover && hover.contents.value;
}

const WRITES = `mapping f() {
  mapping args = ([ "literal": 1, "nested": ([ "inner": 2 ]), "last": ({ "value" }) ]);
  args->arrow = 1; args [ "index" ] = 2; args["two words"] = 3; args->sum += 4;
  args["it's"] = 5; /* args->comment = 1; */ string s = "args->string = 1";
  function set = lambda() { args->lambda_key = 6; }; set();
  if (sizeof(s)) args
    ->next_line = 7;
  `;

test.skipIf(!pikeAvailable)("the keys offered are those Pike finds in the mapping", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "mapping-keys-"));
  const program = join(scratch, "keys.pike");
  writeFileSync(program, `${WRITES}return args; } int main() { write("%s", sort(indices(f())) * "\\n"); }\n`);
  const run = spawnSync(PIKE_BINARY, [program], { encoding: "utf8" });
  rmSync(scratch, { recursive: true, force: true });
  expect(run.stderr).toBe("");
  const keys = run.stdout.split("\n");
  expect(keys).toHaveLength(10);
  expect((await itemsIn(`${WRITES}args["§"]; }`)).map(({ label }) => label).sort()).toEqual(keys);
  // Only a name can stand after an arrow.
  expect(await keysIn(`${WRITES}args->§; }`)).toEqual(keys.filter(key => /^\w+$/.test(key)));
});

describe("keys are offered", () => {
  test.each([
    ["read before", "void f(mapping args) { args->title; args->§; }", ["title"]],
    ["read after", "void f(mapping args) { args->§; args->title; }", ["title"]],
    ["at the end of a line", "void f(mapping args) { args->title;\n  args->§\n  args->size;\n}", ["size", "title"]],
    ["but not the one being typed", "void f(mapping args) { args->title; args->ti§; }", ["title"]],
    ["of a chain of names", "class C { mapping misc; } void f(C id) { id->misc->a; id->misc[\"b\"]; id->misc->§; }", ["a", "b"]],
    ["after a check", "void f(mixed v) { if (!mappingp(v)) return; v->a; v->§; }", ["a"]],
    ["after an assignment", "void f() { mixed v; v = ([ \"a\": 1 ]); v->§; }", ["a"]],
    ["of a mapping of the class, in this function", "mapping cache; void f() { cache->a; cache->§; }", ["a"]],
    ["next to members", "class C { int own; } void f(mapping|C v) { v->key; v->§; }", ["key", "own"]],
  ])("%s", async (_, marked, keys) => { expect(await keysIn(marked)).toEqual(keys); });
});

describe("keys are not offered", () => {
  test.each([
    ["of another function", "void g(mapping args) { args->title; } void f(mapping args) { args->§; }"],
    ["of another variable with the name", "void f(mapping args) { { mapping args = ([]); args->title; } args->§; }"],
    ["of the same name in another object", "void f(mapping args, object o) { o->args->title; args->§; }"],
    ["of a mapping that has no strings as keys", "void f(mapping(int:string) args) { args->title; args->§; }"],
    ["of an object", "void f(object args) { args->title; args->§; }"],
    ["of something never said to be a mapping", "void f(mixed args) { args->title; args->§; }"],
    ["in quotes, of a local with the name of a member", "object g() { return 0; } void f(mapping args) { args->title; g()->args[\"§\"]; }"],
    ["of what is not one variable", "mapping g() { return ([]); } void f() { g()->title; g()->§; }"],
  ])("%s", async (_, marked) => { expect(await keysIn(marked)).toEqual([]); });
});

describe('in args["', () => {
  const inserted = async (marked: string): Promise<[string, number, number][]> => (await itemsIn(marked, '"'))
    .map(({ textEdit }) => [textEdit!.newText, textEdit!.range.start.character, textEdit!.range.end.character]);

  test("a key replaces what is typed, also up to a quote the editor closed", async () => {
    const before = "void f(mapping args) { args[\"content-type\"]; ";
    const start = before.length + 'args["'.length;
    expect(await inserted(`${before}args["§"] }`)).toEqual([["content-type", start, start]]);
    expect(await inserted(`${before}args["content-§x"]; }`)).toEqual([["content-type", start, start + 9]]);
    expect(await inserted(`${before}args["con§\n}`)).toEqual([['content-type"]', start, start + 3]]);
    expect(await inserted(`${before}if (sizeof(args["§\n}`)).toEqual([['content-type"]', start + 11, start + 11]]);
  });

  test("the keys come with a type check and an assignment too", async () => {
    expect((await inserted("void f(mixed v) { if (!mappingp(v)) return;\n v->a;\n v[\"§\n}")).map(([text]) => text)).toEqual(['a"]']);
  });

  test("any other string has no completion", async () => {
    for (const marked of [
      'void f(mapping args) { args->a; string s = "§"; }', 'void f(mapping args) { args->a; string s = "args["§; }',
      'void f(mapping args) { args->a; // args["§\n}', 'void f(mapping args) { args->a; string s = "x"§; }', 'void f(array list) { list["§"]; }',
    ]) expect({ marked, items: await inserted(marked) }).toEqual({ marked, items: [] });
  });
});

describe("on a key", () => {
  const TEXT = `void f(mapping(string:int) args) {
  args->title = 1;
  if (args["title"]) args->title;
  args->once;
}
`;
  const mark = (nth: number): string => TEXT.replace(/title/g, (() => { let seen = 0; return () => ++seen === nth ? "ti§tle" : "title"; })());

  // Its first use is no declaration, and Find References would not lead back.
  test("Go to Definition has no answer, as for any key", async () => {
    for (const nth of [1, 2, 3]) expect(await definitionIn(mark(nth))).toEqual([]);
  });

  test("hover says what it is a key of, and how often this function uses it", async () => {
    expect(await hoverIn(mark(2))).toMatch(/Key of the mapping `args`\. This function uses it 3 times, first on \[line 2\]\(file:\/\/\/mapping-keys\/\d+\.pike#L2,9\)\.$/);
    expect(await hoverIn(mark(2))).toStartWith("```pike\nint");
    expect(await hoverIn(TEXT.replace("once", "o§nce")) ?? "").not.toContain("Key of the mapping");
  });

  test("a member that the receiver can also have is that member", async () => {
    const text = "class C { int own; }\nvoid f(mapping|C v) { v->own; v->o§wn; }";
    expect(await definitionIn(text)).toEqual([at(0, 14, 3)]);
    expect(await hoverIn(text)).not.toContain("Key of");
  });

  test("rename is not offered, as before", async () => {
    const renamed = await server.client.sendRequest("textDocument/prepareRename", placeIn(mark(2))).catch(() => null);
    expect(renamed).toBeNull();
  });
});

test("a name that is a method and a key is offered once, as the method", async () => {
  // Pike: `args->bark()` calls the method of a Dog, and reads the key of a mapping.
  const items = await itemsIn("class Dog { int bark() { return 1; } }\nvoid f(mapping|Dog args) { args->bark; args->title; args->§; }");
  expect(items.map(({ label }) => label).sort()).toEqual(["bark", "title"]);
  expect(items.find(({ label }) => label === "bark")?.detail).not.toContain("key");
});

test("the program of #313: a key is answered, a member of an object nobody describes is not", async () => {
  const text = "int main(int argc, array(string) argv) {\n  mapping args = ([ \"title\": \"x\" ]);\n  object o = argv[0];\n  write(args->title);\n  write(o->name);\n}\n";
  expect(await hoverIn(text.replace("args->title", "args->ti§tle"))).toContain("Key of the mapping `args`. This function uses it 2 times, first on [line 2]");
  expect(await keysIn(text.replace("args->title", "args->§"))).toEqual(["title"]);
  expect(await hoverIn(text.replace("o->name", "o->na§me"))).toBeNull();
  expect(await keysIn(text.replace("o->name", "o->§"))).toEqual([]);
});

test("syntaxOnly: assignment, check and keys answer, and no Pike starts", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "flow-trust-"));
  const started = join(scratch, "started");
  const pike = join(scratch, "pike");
  writeFileSync(pike, `#!/bin/sh\necho "$*" >> "${started}"\nexec "${PIKE_BINARY}" "$@"\n`, { mode: 0o755 });
  const session = await startStdioServer({
    cacheHome: join(scratch, "cache"), initialize: { initializationOptions: { trust: "syntaxOnly", pikeBinaryPath: pike } },
  });
  try {
    const lines = [
      "class Dog { void bark() {} } class Cat { void meow() {} }",
      "void a() { object o = Cat(); o = Dog(); o->bark(); }",
      "void b(mapping|Dog o) { if (mappingp(o)) return; o->bark(); }",
      "void c(mapping|Dog o) { if (!mappingp(o)) return; o->key; o->key; }",
    ];
    const uri = "file:///flow-trust.pike";
    session.open(uri, lines.join("\n"));
    const answers = [];
    for (const [line, name] of [[1, "bark"], [2, "bark"], [3, "key"]] as const) {
      const params = { textDocument: { uri }, position: { line, character: lines[line].lastIndexOf(name) } };
      const { items } = await session.client.sendRequest("textDocument/completion", params) as { items: Item[] };
      const definition = [await session.client.sendRequest("textDocument/definition", params) as Location | null].flat()[0];
      const hover = await session.client.sendRequest("textDocument/hover", params) as { contents: { value: string } };
      answers.push([items.map(({ label }) => label), definition?.range.start ?? null, hover.contents.value.includes(name)]);
    }
    expect(answers).toEqual([
      [["bark"], { line: 0, character: 17 }, true], [["bark"], { line: 0, character: 17 }, true],
      [["key"], null, true],
    ]);
    expect(existsSync(started)).toBe(false);
  } finally {
    await session.stop();
    rmSync(scratch, { recursive: true, force: true });
  }
});

/**
 * A rename keeps the program doing what it did, or it is refused (#282, #244).
 *
 * Each case is a small program. `§` marks the name to rename; only the file it
 * is in is open. Pike runs `main.pike` before and after the edits, and Find
 * References at the same place must list exactly what was edited. A refused
 * rename must say why, in prepareRename too, and change nothing.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createTestServer, type TestServer } from "./helpers";
import { PIKE_BINARY, pikeAvailable } from "../helpers/pikeAvailable";

type Files = Record<string, string>;
interface Position { line: number; character: number }
interface Edit { range: { start: Position; end: Position }; newText: string }

const NEW_NAME = "zqRenamed";
const main = (body: string): string => `int main() { ${body} return 0; }\n`;

const SHAPES = `int count(array(mixed) xs) { return sizeof(xs); }
class Box { int width; void create(int w) { width = w; } int grow(int by) { return width += by; } }
`;

/** Programs that must run the same after the rename, with the number of places edited. */
const KEPT: Array<[name: string, places: number, files: Files]> = [
  ["a class with an inherit clause in the same file", 4, {
    "main.pike": `class §Base { int f() { return 1; } }\nclass Kid { inherit Base; }\n${main("Base b = Base(); write(\"%d\", Kid()->f() + b->f());")}` }],
  ["a class, from the inherit clause", 2, {
    "main.pike": `class Base { int f() { return 1; } }\nclass Kid { inherit §Base; }\n${main("write(\"%d\", Kid()->f());")}` }],
  ["a class named before ::", 4, {
    "main.pike": `class §A { int v() { return 1; } }\nclass B { int v() { return 2; } }\nclass C { inherit A; inherit B; int sum() { return A::v() + B::v() + A::v(); } }\n${main("write(\"%d\", C()->sum());")}` }],
  ["a class of another file, in a path over two lines", 3, {
    "Shapes.pmod": SHAPES.replace("class Box", "class §Box"),
    "main.pike": `class Big { inherit Shapes.\n  Box; }\n${main("Shapes.Box b = Big(3); write(\"%d\", b->grow(2));")}` }],
  ["a class that a class inherits through a named parent", 2, {
    "main.pike": `class Base { class §Frame { string f() { return "f"; } } }\nclass K { inherit Base : parent; class F { inherit parent::Frame; } string g() { return F()->f(); } }\n${main("write(K()->g());")}` }],
  ["the name of an inherit", 4, {
    "main.pike": `class Base { class Frame { string f() { return "f"; } } string s() { return "s"; } }\nclass K { inherit Base : §parent; class F { inherit parent::Frame; } string s() { return parent::s() + parent::s(); } }\n${main("write(K()->s() + K()->F()->f());")}` }],
  ["a class whose inherit has the same name", 2, {
    "main.pike": `class §Logger { string a() { return "a"; } }\nclass X { inherit Logger : Logger; string b() { return Logger::a(); } }\n${main("write(X()->b());")}` }],
  ["a module function called through the module", 4, {
    "Shapes.pmod": SHAPES.replace("count", "§count"),
    "dot.pike": "int twice() { if (0) return 0; else return .Shapes.count(({ 1, 2 })); }\n",
    "imp.pike": "import Shapes;\nint own() { return count(({ 1 })); }\n",
    "main.pike": main("write(\"%d\", Shapes.count(({ 1, 2 })) + ((program)\"dot.pike\")()->twice() + ((program)\"imp.pike\")()->own());") }],
  ["a module function, from a use in another file", 2, {
    "Shapes.pmod": SHAPES, "main.pike": main("write(\"%d\", Shapes.§count(({ 1, 2 })));") }],
  ["a function that a library module also has", 2, {
    "Text.pmod": "string §capitalize(string s) { return String.capitalize(s); }\n", "main.pike": main("write(Text.capitalize(\"a\"));") }],
  ["a function that a subclass overrides", 4, {
    "main.pike": `class Base { string §label() { return "base"; } string show() { return label(); } }\nclass Mid { inherit Base; }\nclass Leaf { inherit Mid; string label() { return "leaf"; } }\n${main("write(Leaf()->show() + Leaf()->label());")}` }],
  ["a function that overrides, across files", 5, {
    "base.pike": "string label() { return \"base\"; }\nstring show() { return label(); }\n",
    "main.pike": `inherit "base.pike";\nstring §label() { return "own" + ::label(); }\n${main("write(show() + label());")}` }],
  ["a private function that overrides", 3, {
    "main.pike": `class A { string §p() { return "A"; } string q() { return p(); } }\nclass B { inherit A; private string p() { return "B"; } }\n${main("write(B()->q());")}` }],
  ["a private function, which nothing overrides", 2, {
    "main.pike": `class A { private string §p() { return "A"; } string q() { return p(); } }\nclass B { inherit A; string p() { return "B"; } }\n${main("write(B()->q() + B()->p());")}` }],
  ["a constant that a subclass overrides", 3, {
    "main.pike": `class A { constant §K = 1; int k() { return K; } }\nclass B { inherit A; constant K = 2; }\n${main("write(\"%d\", B()->k());")}` }],
  ["a class that a subclass replaces", 4, {
    "main.pike": `class A { class §X { string n() { return "AX"; } } string q() { return X()->n(); } }\nclass B { inherit A; class X { string n() { return "BX"; } } }\n${main("write(B()->q() + A()->X()->n());")}` }],
  ["variants of a function", 4, {
    "main.pike": `variant string §f(int x) { return "int"; }\nvariant string f(string x) { return "str"; }\n${main("write(f(1) + f(\"\"));")}` }],
  ["a function with a prototype", 3, {
    "main.pike": `string §f();\nstring h() { return f(); }\nstring f() { return "f"; }\n${main("write(h());")}` }],
  ["a member of a class that is not the first in the file", 2, {
    "main.pike": `class First { int other; }\nclass Dog { string §speak() { return "woof"; } }\n${main("Dog d = Dog(); write(d->speak());")}` }],
  ["a member with the name of a key", 2, {
    "main.pike": `class A { string §f() { return "a"; } }\n${main("mapping m = ([ \"f\": 1 ]); /* a[\"f\"] */ write(\"%d\", m[\"f\"]); write(A()->f());")}` }],
  ["an argument of a macro", 2, {
    "main.pike": `#define TWICE(x) ((x) * 2)\nint §f = 3;\n${main("write(\"%d\", TWICE((1, f)));")}` }],
  ["a member used on locals that only their values describe", 4, {
    "Shapes.pmod": SHAPES.replace("grow", "§grow"),
    "main.pike": `int main() {\n  object b = Shapes.Box(3); mixed total = b->grow(1);\n  foreach (({ 1 }); int i; int by) { object c = b; total += c->grow(by); }\n  write("%d", total + ((object)b)->width + Shapes.Box(1)->grow(2));\n  return 0;\n}\n` }],
  ["a member used on a subclass", 2, {
    "main.pike": `class Base { string §info() { return "info"; } }\nclass Leaf { inherit Base; }\n${main("Leaf leaf = Leaf(); write(leaf->info());")}` }],
  ["a member next to one of the same name", 2, {
    "main.pike": `class Dog { string §speak() { return "woof"; } }\nclass Cat { string speak() { return "meow"; } }\n${main("Dog d = Dog(); Cat c = Cat(); write(d->speak() + c->speak());")}` }],
  ["a parameter next to the member it is assigned to", 2, {
    "main.pike": `class Dog { string name; void create(string §name) { this.name = name; } }\n${main("write(Dog(\"rex\")->name);")}` }],
  ["a member that a nested class gets from elsewhere (#244)", 1, {
    "base.pike": "class Base { int flags = 1; }\n",
    "main.pike": `inherit "base.pike";\nclass Outer {\n  int §flags = 2;\n  class Inner { inherit Base; int f() { return flags; } }\n}\n${main("write(\"%d\", Outer()->Inner()->f());")}` }],
  ["a local, whatever other files do with the name", 3, {
    "other.pike": "mixed ask(mixed x) { return x->tally; }\n",
    "main.pike": main("int §tally = 1; tally += 1; write(\"%d\", tally);").replace("tally += 1", "tally++") }],
  ["a private member, whatever other files do with the name", 2, {
    "other.pike": "mixed ask(mixed x) { return x->tally; }\n",
    "main.pike": `class A { private int §tally = 1; int get() { return tally; } }\n${main("write(\"%d\", A()->get());")}` }],
  ["a function of a header", 2, {
    "lib.h": "int helper() { return 7; }\n", "main.pike": `#include "lib.h"\n${main("write(\"%d\", §helper());")}` }],
];

/** Renames that would leave a use behind, or might. */
const REFUSED: Array<[name: string, reason: RegExp, files: Files]> = [
  ["a constructor", /Pike itself calls "create"/, {
    "main.pike": `class A { int n; void §create(int x) { n = x; } }\n${main("write(\"%d\", A(3)->n);")}` }],
  ["main", /Pike itself calls "main"/, { "main.pike": "int §main() { return 0; }\n" }],
  ["a member that overrides a library's", /"read" overrides the one in .*Stdio\.pmod/, {
    "main.pike": `class F { inherit Stdio.File; string §read(int|void n) { return "x"; } }\n${main("write(F()->read());")}` }],
  ["a member of an unknown receiver", /main\.pike:2:\d+ may name this "speak" too: the type/, {
    "main.pike": `class Dog { string §speak() { return "woof"; } }\nstring ask(mixed pet) { return pet->speak(); }\n${main("write(ask(Dog()));")}` }],
  ["a member that only a subclass has, used on the base class", /main\.pike:4:\d+ may name this "only" too/, {
    "main.pike": `class Base { }\nclass Kid { inherit Base; string §only() { return "only"; } }\nBase make() { return Kid(); }\nstring ask() { return make()->only(); }\n${main("write(ask());")}` }],
  ["a member of one of two classes a value can have", /it can also reach a member of another class/, {
    "main.pike": `class Dog { string §speak() { return "woof"; } }\nclass Cat { string speak() { return "meow"; } }\nstring ask(Dog|Cat pet) { return pet->speak(); }\n${main("write(ask(Dog()) + ask(Cat()));")}` }],
  ["a member of a local that gets another value", /type of what/, {
    "main.pike": `class A { string f() { return "a"; } }\nclass B { string §g() { return "b"; } }\n${main("object d = A(); write(d->f()); d = B(); write(d->g());")}` }],
  ["a member of a local that a list assigns", /type of what/, {
    "main.pike": `class A { string f() { return "a"; } }\nclass B { string §f() { return "b"; } }\n${main("object d = A(); int i; write(d->f()); [i, d] = ({ 1, B() }); write(d->f());")}` }],
  ["a member of a local that a loop assigns", /type of what/, {
    "main.pike": `class A { string f() { return "a"; } }\nclass B { string §f() { return "b"; } }\n${main("object d = A(); foreach (({ B() }), d) write(d->f());")}` }],
  ["a member of the first value of a local", /member of another class/, {
    "main.pike": `class A { string §f() { return "a"; } }\nclass B { string f() { return "b"; } }\n${main("object d = A(); if (1) d = B(); write(d->f());")}` }],
  ["a member of a variable that another place sets", /type of what/, {
    "main.pike": `class A { string f() { return "a"; } }\nclass B { string §f() { return "b"; } }\nclass H { object d = A(); string g() { return d->f(); } }\n${main("H h = H(); h->d = B(); write(h->g());")}` }],
  ["a member of one of two values, one of them unknown", /type of what/, {
    "main.pike": `class A { string f() { return "a"; } }\nclass B { string §f() { return "b"; } }\nmixed pick() { return B(); }\n${main("write((sizeof(({})) ? A() : pick())->f());")}` }],
  ["a function that another header uses without including it", /second\.h:1:\d+ .* the file that includes/, {
    "first.h": "int §f() { return 4; }\n", "second.h": "int g() { return f(); }\n",
    "main.pike": `#include "first.h"\n#include "second.h"\n${main("write(\"%d\", g());")}` }],
  ["a member named in a string", /main\.pike:2:\d+ .* in a string/, {
    "main.pike": `class A { string §f() { return "a"; } }\n${main("mapping m = ([ \"f\": 1 ]); A a = A(); write(\"%d\", m[\"f\"]); write(a[\"f\"]());")}` }],
  ["a member that a macro uses", /a macro/, {
    "main.pike": `#define DOUBLE (value * 2)\nclass A { int §value = 2; int d() { return DOUBLE; } }\n${main("write(\"%d\", A()->d());")}` }],
  ["a member named in the call of a macro", /main\.pike:3:\d+ .*a macro/, {
    "main.pike": `#define GET(o, n) ((o)->n)\nclass A { int §v = 3; }\n${main("A a = A(); write(\"%d\", GET(a, v));")}` }],
  ["a name that a macro turns into a string", /main\.pike:3:\d+ .*a macro/, {
    "main.pike": `#define S(x) #x\nint §f = 3;\n${main("write(\"%s%d\", S(f), f);")}` }],
  ["a name that a macro makes another name of", /main\.pike:4:\d+ .*a macro/, {
    "main.pike": `#define G(n) get_ ## n()\nint get_a() { return 1; }\nint §a = 3;\n${main("write(\"%d%d\", G(a), a);")}` }],
  ["a macro used as a member", /a macro/, {
    "main.pike": `#define §VAL real\nclass A { int real = 3; }\n${main("A a = A(); write(\"%d\", a->VAL);")}` }],
  ["a getter", /"size" is a getter, a setter or an operator/, {
    "main.pike": `class A { int §\`size() { return 4; } }\n${main("A a = A(); write(\"%d\", a->size);")}` }],
  ["a function in code the parser cannot read", /main\.pike:3:\d+ .* could not be read/, {
    "main.pike": `int §tally() { return 1; }\n#if 0\n  )) = tally ( ((\n#endif\n${main("write(\"%d\", tally());")}` }],
  ["a module file", /"Shapes" is the name of a file/, {
    "Shapes.pmod": SHAPES, "main.pike": main("write(\"%d\", §Shapes.count(({ 1 })));") }],
];

const scratch: string[] = [];
let workspace: { root: string; server: TestServer };

/** The files on disk, the one with the mark open, and where the mark is. */
async function start(files: Files): Promise<{ uri: string; position: Position; texts: Files }> {
  const root = mkdtempSync(join(tmpdir(), "pike-rename-keeps-"));
  scratch.push(root);
  const texts: Files = {};
  let marked = { uri: "", position: { line: 0, character: 0 } };
  for (const [file, text] of Object.entries(files)) {
    const at = text.indexOf("§");
    texts[file] = text.replace("§", "");
    if (at >= 0) {
      const before = text.slice(0, at).split("\n");
      marked = {
        uri: pathToFileURL(join(root, file)).href,
        position: { line: before.length - 1, character: before[before.length - 1].length },
      };
    }
  }
  writeAll(root, texts);
  workspace = { root, server: await createTestServer({ rootUri: pathToFileURL(root).href }) };
  const name = marked.uri.split("/").pop()!;
  workspace.server.openDoc(marked.uri, texts[name]);
  return { ...marked, texts };
}

function writeAll(root: string, texts: Files): void {
  for (const [file, text] of Object.entries(texts)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
}

function run(root: string): string {
  return execFileSync(PIKE_BINARY, [`-M${root}`, join(root, "main.pike")], { cwd: root, encoding: "utf8" });
}

function applied(text: string, edits: Edit[]): string {
  const lines = text.split("\n");
  const lastFirst = [...edits].sort((a, b) =>
    b.range.start.line - a.range.start.line || b.range.start.character - a.range.start.character);
  for (const { range: { start, end }, newText } of lastFirst) {
    const line = lines[start.line];
    lines[start.line] = line.slice(0, start.character) + newText + line.slice(end.character);
  }
  return lines.join("\n");
}

const place = (uri: string, { line, character }: Position): string => `${uri.split("/").pop()}:${line + 1}:${character + 1}`;

afterAll(() => { for (const root of scratch) rmSync(root, { recursive: true, force: true }); });

describe("a rename keeps the program working", () => {
  beforeAll(() => { expect(KEPT.length).toBeGreaterThan(0); });

  for (const [name, places, files] of KEPT) {
    test(name, async () => {
      const { uri, position, texts } = await start(files);
      const { root, server } = workspace;
      try {
        const textDocument = { uri };
        const before = pikeAvailable ? run(root) : "";
        if (pikeAvailable) expect(before).not.toBe("");
        const result = await server.client.sendRequest("textDocument/rename", {
          textDocument, position, newName: NEW_NAME,
        }) as { changes: Record<string, Edit[]> };
        const listed = await server.client.sendRequest("textDocument/references", {
          textDocument, position, context: { includeDeclaration: true },
        }) as Array<{ uri: string; range: Edit["range"] }>;
        const edited = Object.entries(result.changes).flatMap(([at, edits]) => edits.map(edit => place(at, edit.range.start)));
        expect(edited.sort()).toEqual(listed.map(location => place(location.uri, location.range.start)).sort());

        for (const [at, edits] of Object.entries(result.changes)) {
          const file = fileURLToPath(at).slice(root.length + 1);
          texts[file] = applied(texts[file], edits);
        }
        writeAll(root, texts);
        if (pikeAvailable) expect(run(root)).toBe(before);
        expect(edited).toHaveLength(places);
      } finally {
        await server.teardown();
      }
    });
  }
});

describe("a rename that could miss a use is refused", () => {
  for (const [name, reason, files] of REFUSED) {
    test(name, async () => {
      const { uri, position } = await start(files);
      const { root, server } = workspace;
      try {
        // Pike accepts the program: what is refused is the rename.
        if (pikeAvailable) run(root);
        const textDocument = { uri };
        const prepare = server.client.sendRequest("textDocument/prepareRename", { textDocument, position });
        const rename = server.client.sendRequest("textDocument/rename", { textDocument, position, newName: NEW_NAME });
        const said = (request: Promise<unknown>): Promise<string> =>
          request.then(answer => `not refused: ${JSON.stringify(answer)}`, (error: Error) => error.message);
        const [prepared, renamed] = await Promise.all([said(prepare), said(rename)]);
        expect(prepared).toMatch(reason);
        expect(renamed).toBe(prepared);
      } finally {
        await server.teardown();
      }
    });
  }
});

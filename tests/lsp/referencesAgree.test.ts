/**
 * Find References gives one answer, wherever it is asked from
 * (#272, #252, #250, #244, #283).
 *
 * Each case is a small program that Pike runs. `§` marks every place that
 * names the same thing. All files are open, and asking from any of the marks
 * must list exactly the marks. Document highlight lists those of the file, and
 * Go to Definition on a declaration's own name lists the others.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createTestServer } from "./helpers";
import { PIKE_BINARY, pikeAvailable } from "../helpers/pikeAvailable";

interface Location { uri: string; range: { start: { line: number; character: number } } }
interface Place { file: string; line: number; character: number }

const CASES: Array<[name: string, output: string, files: Record<string, string>]> = [
  ["a class that another file imports and inherits (#272)", "1", {
    "X.pmod": "class §Y { int ping() { return 1; } }\n",
    "main.pike": "import X;\ninherit §Y;\n§Y val;\nint r() { return §Y()->ping(); }\nint main() { write(\"%d\", r()); return 0; }\n" }],
  ["a class of an imported directory (#272)", "1", {
    "lib/Y.pike": "int ping() { return 1; }\n",
    "lib/module.pmod": "class §Z { int ping() { return 1; } }\n",
    "main.pike": "import \"lib\";\nclass K { inherit §Z; }\nint main() { §Z z = K(); write(\"%d\", z->ping()); return 0; }\n" }],
  ["an inherited function (#252)", "11", {
    "lib.pike": "int §shared() { return 1; }\nint other() { return §shared(); }\n",
    "main.pike": "inherit \"lib.pike\";\nint main() { write(\"%d%d\", §shared(), other()); return 0; }\n" }],
  ["a function of an included header (#250)", "1", {
    "a.h": "\n\nint §shared(int a) { return a; }\n",
    "main.pike": "#include \"a.h\"\nint main() { write(\"%d\", §shared(1)); return 0; }\n" }],
  ["a member with the name of one that a nested class inherits (#244)", "12", {
    "base.pike": "class Base { int flags = 1; }\n",
    "main.pike": "inherit \"base.pike\";\nclass Outer {\n  int §flags = 2;\n  class Inner { inherit Base; int f() { return flags; } }\n  int g() { return §flags; }\n}\nint main() { write(\"%d%d\", Outer()->Inner()->f(), Outer()->g()); return 0; }\n" }],
  ["the member that a nested class inherits (#244)", "1", {
    "base.pike": "class Base { int §flags = 1; }\n",
    "main.pike": "inherit \"base.pike\";\nclass Outer {\n  int flags = 2;\n  class Inner { inherit Base; int f() { return §flags; } }\n}\nint main() { write(\"%d\", Outer()->Inner()->f()); return 0; }\n" }],
  ["a module's function, through the module (#283)", "333", {
    "Shapes.pmod": "int §count(array xs) { return sizeof(xs); }\n",
    "dot.pike": "int own() { return .Shapes.§count(({ 1, 2, 3 })); }\n",
    "imp.pike": "import Shapes;\nint own() { return §count(({ 1, 2, 3 })); }\n",
    "main.pike": "int main() { write(\"%d%d%d\", Shapes.§count(({ 1, 2, 3 })), ((program)\"dot.pike\")()->own(), ((program)\"imp.pike\")()->own()); return 0; }\n" }],
  ["a member used through a variable of another file's class (#283)", "77", {
    "Zoo.pmod": "class Cat { int age = 1; }\nclass Dog { int §age = 7; }\n",
    "main.pike": "class Kennel { array(Zoo.Dog) dogs = ({ Zoo.Dog() }); Zoo.Dog first() { return dogs[0]; } }\nint main() { Kennel k = Kennel(); write(\"%d%d\", k->first()->§age, k->dogs[0]->§age); return 0; }\n" }],
  ["a class named before :: (#283)", "3", {
    "main.pike": "class §A { int v() { return 1; } }\nclass B { int v() { return 2; } }\nclass C { inherit §A; inherit B; int sum() { return §A::v() + B::v(); } }\nint main() { write(\"%d\", C()->sum()); return 0; }\n" }],
  ["a member named before :: (#283)", "3", {
    "main.pike": "class A { int §v() { return 1; } }\nclass B { int v() { return 2; } }\nclass C { inherit A; inherit B; int sum() { return A::§v() + B::v(); } }\nint main() { write(\"%d\", C()->sum()); return 0; }\n" }],
  ["a member of what the same function assigned", "55", {
    "box.pike": "int §throttle() { return 5; }\n",
    "main.pike": "class Other { int throttle() { return 6; } }\nobject box;\nint main() {\n  if (!box) box = .box();\n  write(\"%d\", box->§throttle());\n  object other;\n  other = .box();\n  write(\"%d\", other->§throttle());\n  return 0;\n}\n" }],
  ["a member of what was assigned to an inherited variable", "5", {
    "box.pike": "int §throttle() { return 5; }\n",
    "base.pike": "object box;\n",
    "main.pike": "inherit \"base.pike\";\nint main() {\n  box = .box();\n  write(\"%d\", box->§throttle());\n  return 0;\n}\n" }],
  ["a member of a variable whose documentation has the type", "77", {
    "main.pike": "class R {\n  object root;\n  //! @decl R root;\n  //!   The first one.\n  int §id = 7;\n}\n//! @decl optional R other;\nobject other;\nint main() {\n  R r = R();\n  r->root = other = r;\n  write(\"%d\", r->root->§id);\n  show();\n  return 0;\n}\nvoid show() { write(\"%d\", other->§id); }\n" }],
  ["a name of a header that a class includes in its body", "3333", {
    "val.h": "int §val = 3;\n",
    "one.pike": "class One {\n#include \"val.h\"\n  int own() { return §val; }\n}\n",
    "two.pike": "inherit \"one.pike\";\nclass Two { inherit One; int sum() { return §val; } }\n",
    "main.pike": "inherit \"two.pike\";\nint main() { One one = One(); write(\"%d%d%d%d\", one->§val, one->own(), Two()->sum(), Two()->§val); return 0; }\n" }],
  ["a function, through the name of an inherit in another file", "49", {
    "base.pike": "int §rate() { return 4; }\n",
    "mid.pike": "inherit \"base.pike\" : low;\n",
    "side.pike": "int rate() { return 9; }\n",
    "near.pike": "inherit \"side.pike\" : low;\n",
    "main.pike": "inherit \"mid.pike\";\nclass Near { inherit \"near.pike\"; int ask() { return low::rate(); } }\nint main() { write(\"%d%d\", low::§rate(), Near()->ask()); return 0; }\n" }],
  ["a member of another object of this program", "88", {
    "main.pike": "int §seven() { return 8; }\nint main() {\n  object o = object_program(this_object())();\n  object c, t;\n  c = object_program(t = this_object())();\n  write(\"%d%d\", o->§seven(), c->§seven());\n  return 0;\n}\n" }],
];

const scratch: string[] = [];
afterAll(() => { for (const root of scratch) rmSync(root, { recursive: true, force: true }); });

/** The text without its marks, and where they were. */
function unmark(file: string, marked: string): { text: string; places: Place[] } {
  const places = marked.split("\n").flatMap((line, index) =>
    line.split("§").slice(0, -1).map((_, nth, parts) =>
      ({ file, line: index, character: parts.slice(0, nth + 1).join("").length })));
  return { text: marked.replaceAll("§", ""), places };
}

const shown = ({ file, line, character }: Place): string => `${file}:${line + 1}:${character + 1}`;

describe("references are the same from every place", () => {
  for (const [name, output, files] of CASES) {
    test(name, async () => {
      const root = mkdtempSync(join(tmpdir(), "pike-references-agree-"));
      scratch.push(root);
      const uriOf = (file: string): string => pathToFileURL(join(root, file)).href;
      const server = await createTestServer({ rootUri: pathToFileURL(root).href });
      try {
        const places: Place[] = [];
        for (const [file, marked] of Object.entries(files)) {
          const unmarked = unmark(file, marked);
          places.push(...unmarked.places);
          mkdirSync(dirname(join(root, file)), { recursive: true });
          writeFileSync(join(root, file), unmarked.text);
          server.openDoc(uriOf(file), unmarked.text);
        }
        if (pikeAvailable) {
          const ran = execFileSync(PIKE_BINARY, [`-M${root}`, join(root, "main.pike")], { cwd: root, encoding: "utf8" });
          expect(ran).toBe(output);
        }
        expect(places.length).toBeGreaterThan(1);
        const expected = places.map(shown).sort();
        const declaration = shown(places[0]);
        let lists = 0;
        for (const asked of places) {
          const at = { textDocument: { uri: uriOf(asked.file) }, position: { line: asked.line, character: asked.character } };
          const placesOf = (locations: Location[]): string[] =>
            locations.map(({ uri, range }) => shown({ file: fileURLToPath(uri).slice(root.length + 1), ...range.start })).sort();
          const listed = placesOf(await server.client.sendRequest("textDocument/references", { ...at, context: { includeDeclaration: true } }));
          expect({ asked: shown(asked), listed }).toEqual({ asked: shown(asked), listed: expected });

          const painted = await server.client.sendRequest("textDocument/documentHighlight", at) as Array<Pick<Location, "range">>;
          const highlighted = placesOf(painted.map(({ range }) => ({ uri: at.textDocument.uri, range })));
          expect({ asked: shown(asked), highlighted }).toEqual({
            asked: shown(asked), highlighted: places.filter(({ file }) => file === asked.file).map(shown).sort() });

          const defined = await server.client.sendRequest("textDocument/definition", at) as Location | Location[] | null;
          if (!Array.isArray(defined)) {
            // Each case has one declaration, and every use leads there.
            expect({ asked: shown(asked), defined: placesOf(defined ? [defined] : []) }).toEqual({ asked: shown(asked), defined: [declaration] });
            continue;
          }
          lists++;
          expect({ asked: shown(asked), defined: placesOf(defined) }).toEqual({
            asked: shown(asked), defined: expected.filter(place => place !== shown(asked)) });
        }
        // Once: on the declaration.
        expect(lists).toBe(1);
      } finally {
        await server.teardown();
      }
    });
  }
});

/**
 * The index holds files in the order in which reading them ended, which on a
 * busy machine is another one each time. The edit fuzzer found it: seed 24.
 */
test("references list the places in one order, whichever file was read first", async () => {
  const files = { "a.pike": "int shared() { return 1; }\n", "b.pike": "inherit \"a.pike\";\nint b() { return shared(); }\n",
    "c.pike": "inherit \"a.pike\";\nint c() { return shared(); }\n" };
  const root = mkdtempSync(join(tmpdir(), "pike-references-order-"));
  scratch.push(root);
  for (const [file, text] of Object.entries(files)) writeFileSync(join(root, file), text);
  const askedAfterOpening = async (order: string[]): Promise<string[]> => {
    const server = await createTestServer({ rootUri: pathToFileURL(root).href });
    try {
      for (const file of order) {
        const uri = server.openDoc(pathToFileURL(join(root, file)).href, files[file as keyof typeof files]);
        await server.client.sendRequest("textDocument/documentSymbol", { textDocument: { uri } });
      }
      const found = await server.client.sendRequest("textDocument/references", {
        textDocument: { uri: pathToFileURL(join(root, "a.pike")).href }, position: { line: 0, character: 5 }, context: { includeDeclaration: true },
      }) as Location[];
      return found.map(({ uri, range }) => shown({ file: fileURLToPath(uri).slice(root.length + 1), ...range.start }));
    } finally {
      await server.teardown();
    }
  };
  const expected = ["a.pike:1:5", "b.pike:2:18", "c.pike:2:18"];
  expect(await askedAfterOpening(["a.pike", "b.pike", "c.pike"])).toEqual(expected);
  expect(await askedAfterOpening(["c.pike", "b.pike", "a.pike"])).toEqual(expected);
});

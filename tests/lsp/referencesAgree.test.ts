/**
 * Find References gives one answer, wherever it is asked from
 * (#272, #252, #250, #244, #283).
 *
 * Each case is a small program that Pike runs. `§` marks every place that
 * names the same thing. All files are open, and asking from any of the marks
 * must list exactly the marks.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createTestServer } from "./helpers";
import { PIKE_BINARY, pikeAvailable } from "../helpers/pikeAvailable";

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
        for (const asked of places) {
          const listed = await server.client.sendRequest("textDocument/references", {
            textDocument: { uri: uriOf(asked.file) }, position: asked, context: { includeDeclaration: true },
          }) as Array<{ uri: string; range: { start: { line: number; character: number } } }>;
          const answer = listed.map(({ uri, range }) =>
            shown({ file: fileURLToPath(uri).slice(root.length + 1), ...range.start }));
          expect({ asked: shown(asked), answer: answer.sort() }).toEqual({ asked: shown(asked), answer: expected });
        }
      } finally {
        await server.teardown();
      }
    });
  }
});

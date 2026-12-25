/**
 * The declaration that hover shows is the one in the source.
 *
 * Every program below runs in Pike (8.0.1116 and 8.0.1956); hover is asked at
 * each name behind a marker, and the test compares the first code block.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createTestServer, type TestServer } from "./helpers";

interface HoverResult { contents: { value: string } }

const MARKER = "/*@*/";

let server: TestServer;
beforeAll(async () => { server = await createTestServer(); });
afterAll(async () => { await server.teardown(); });

/** The declaration in the hover at each marked name, as `name: declaration`. */
async function declarationsShown(marked: string): Promise<string[]> {
  const uri = server.openDoc(`file:///test/hover-signature-${Bun.hash(marked)}.pike`, marked.replaceAll(MARKER, ""));
  const shown: string[] = [];
  for (const [line, text] of marked.split("\n").entries()) {
    const [before, ...rest] = text.split(MARKER);
    let character = before.length;
    for (const part of rest) {
      const name = /^`?\w+/.exec(part)?.[0] ?? "";
      const hover = await server.client.sendRequest("textDocument/hover", {
        textDocument: { uri }, position: { line, character: character + name.length - 1 },
      }) as HoverResult | null;
      shown.push(`${name}: ${/```pike\n([\s\S]*?)\n```/.exec(hover?.contents.value ?? "")?.[1] ?? null}`);
      character += part.length;
    }
  }
  return shown;
}

describe("hover on a declaration with an initialiser (#341)", () => {
  test("a brace, a comment sign or a brace in a string does not end it", async () => {
    expect(await declarationsShown(`
mixed /*@*/words = map(({ "a" }), lambda(string q) { return sizeof(q); });
mapping(string:array(int)) /*@*/table = ([ "a": ({ 1, 2 }) ]);
constant /*@*/pair = ({ 1, 2 });
string /*@*/url = "http://localhost/{id}"; // the {id} is filled in
array(string) /*@*/marks = ({ "/*", "*/" }) /* {two} */;
int main() { return 0; }
`)).toEqual([
      'words: mixed words = map(({ "a" }), lambda(string q) { return sizeof(q); })',
      'table: mapping(string:array(int)) table = ([ "a": ({ 1, 2 }) ])',
      "pair: constant pair = ({ 1, 2 })",
      'url: string url = "http://localhost/{id}"',
      'marks: array(string) marks = ({ "/*", "*/" })',
    ]);
  });

  test("one over several lines is cut, and the cut is marked", async () => {
    expect(await declarationsShown(`
function(int:int) /*@*/twice = lambda(int a) {
  return a * 2;
};
int main() { return 0; }
`)).toEqual(["twice: function(int:int) twice = lambda(int a) { …"]);
  });

  test("a body is still left out", async () => {
    expect(await declarationsShown(`
int /*@*/add(int a, int b) { return a + b; }
int /*@*/\`size() { return 7; }
class /*@*/Box { int width = 1; }
enum /*@*/Colour { RED, GREEN }
int main() { return 0; }
`)).toEqual([
      "add: int add(int a, int b)",
      "`size: int `size()",
      "Box: class Box",
      "Colour: enum Colour",
    ]);
  });
});

test("a variable declared in a foreach, a destructuring or an sscanf shows its type (#340)", async () => {
  expect(await declarationsShown(`
int main(int argc, array(string) argv) {
  foreach (({ "a" }); int /*@*/i; string /*@*/s) write("%d %s\\n", /*@*/i, /*@*/s);
  foreach (({ "b" }), string|int /*@*/each) write("%O\\n", /*@*/each);
  [string /*@*/name, array(int) /*@*/sizes] = ({ "c", ({ 1 }) });
  write("%s %d\\n", /*@*/name, /*@*/sizes[0]);
  sscanf("d 2", "%s %d", string /*@*/word, int /*@*/count);
  write("%s %d\\n", /*@*/word, /*@*/count);
  return 0;
}
`)).toEqual([
    "i: int i", "s: string s", "i: int i", "s: string s",
    "each: string|int each", "each: string|int each",
    "name: string name", "sizes: array(int) sizes",
    "name: string name", "sizes: array(int) sizes",
    "word: string word", "count: int count",
    "word: string word", "count: int count",
  ]);
});

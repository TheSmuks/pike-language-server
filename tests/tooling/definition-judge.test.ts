/**
 * The judge the definition sweeps share. Each case is one the first version
 * of the cold-click sweep got wrong, or must keep catching.
 */

import { describe, test, expect, beforeAll } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { judgeAnswer } from "../../tools/lsp-audit/definition-judge";
import { writeProject } from "../helpers/definitionClicks";

const SOURCE = [
  "void roxen_perror(string s) { }",
  'void create() { add_constant("werror", roxen_perror); }',
  "class Outer {",
  '  string url = "http://example/{";',
  "  object self() { return this_object(); }",
  "}",
  "object self() { return this_object(); }",
  "#define SCOPE(this) this->vars",
  "void early() {",
  "} class Late {",
  "  object self() { return this_object(); } }",
  "class Up { class In {",
  "  object up() { return Up::this; }",
  "  object all() { return global::this; }",
  "} }",
];

describe("judgeAnswer", () => {
  let uri: string;
  beforeAll(() => {
    uri = pathToFileURL(join(writeProject({ "judge.pike": SOURCE.join("\n") }), "judge.pike")).href;
  });
  const verdict = (name: string, clickLine: number, line: number, character: number, length = name.length) =>
    judgeAnswer(
      name, { uri, range: { start: { line, character }, end: { line, character: character + length } } },
      uri, SOURCE, clickLine).kind;

  test("the name at the target", () => expect(verdict("roxen_perror", 1, 0, 5)).toBe("ok"));
  test("another name at the target", () => expect(verdict("create", 4, 0, 5, 12)).toBe("wrong"));
  test("a function registered under the clicked name", () => expect(verdict("werror", 4, 0, 5, 12)).toBe("alias"));
  test("a function registered under some other name", () => expect(verdict("perror", 4, 0, 5, 12)).toBe("wrong"));
  test("this_object() in a class, past a string with // and {", () =>
    expect(verdict("this_object()", 4, 2, 6, 5)).toBe("self-reference"));
  test("this_object() outside every class", () => {
    expect(verdict("this_object()", 6, 0, 0, 0)).toBe("whole-file");
    expect(verdict("this_object()", 6, 2, 6, 5)).toBe("wrong");
  });
  test("this_object() in a class that opens after a closing brace", () =>
    expect(verdict("this_object()", 10, 9, 8, 4)).toBe("self-reference"));
  test("a qualified this is that class, or the file", () => {
    expect(verdict("this", 12, 11, 6, 2)).toBe("self-reference");
    expect(verdict("this", 12, 2, 6, 5)).toBe("wrong");
    expect(verdict("this", 13, 0, 0, 0)).toBe("whole-file");
    expect(verdict("this", 13, 11, 6, 2)).toBe("wrong");
  });
  test("a macro parameter called this", () => expect(verdict("this", 7, 7, 14)).toBe("ok"));
});

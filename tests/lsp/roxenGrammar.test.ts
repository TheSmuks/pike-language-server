/**
 * Roxen 6.1 syntax the grammar used to misread.
 *
 * Goal: code Pike compiles parses without a diagnostic, and the grammar gives
 * one tree whether it parses incrementally or from scratch. The mechanism is pinned in
 * tree-sitter-pike (test/corpus/roxen_gaps.txt); this file pins what the editor
 * shows, because a stale wasm could be vendored here unnoticed.
 *
 * Method: each snippet is a whole program. `pike` compiles it with and without
 * DEBUG, then the parser must report nothing.
 */

import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Edit, Parser } from "web-tree-sitter";
import { getLanguage, initParser, parse } from "../../server/src/parser";
import { getParseDiagnostics } from "../../server/src/features/diagnostics";
import { buildSymbolTable } from "../../server/src/features/symbolTable";
import { pikeAvailable } from "../helpers/pikeAvailable";

const FORMS: Record<string, string> = {
  "a macro that splices a comma operand into a for update": `#ifdef DEBUG
#define DO_IF_DEBUG(X...) X
#else
#define DO_IF_DEBUG(X...)
#endif
void f(int i, int n) { for (; i > 0; i-- DO_IF_DEBUG (, n++)) ; }
`,
  "an initialized declaration as a macro argument": `#define ENTER(A, B, C) A; B = C
void f(mapping context) { string varref; ENTER(mixed id = context->id, varref, "entity"); }
`,
  "an empty statement as a macro argument": `#define TRY(X, CODE) if (X) { CODE }
void f(string chref) { TRY (chref, ;); }
`,
  "a conditional branch that opens with a string macro": `#define LITERAL(X) #X
string f(string txt, int x) {
  txt += "a" +
#ifdef DEBUG
    x + ";"
#else
    LITERAL (MARK_OBJECT) ";"
#endif
  ;
  return txt;
}
`,
  "an if header and its body on opposite sides of a region": `void a() {}
void b() {}
void f(int x) {
#ifdef DEBUG
  if (x)
#else
    a();
#endif
  { b(); }
#ifdef DEBUG
  else { a(); }
#endif
}
`,
};

beforeAll(async () => { await initParser(); });

describe("preprocessor forms Roxen uses", () => {
  for (const [name, source] of Object.entries(FORMS)) {
    test(name, () => {
      expect(getParseDiagnostics(parse(source))).toEqual([]);
    });

    test.skipIf(!pikeAvailable)(`pike compiles ${name}`, () => {
      for (const prefix of ["", "#define DEBUG\n"]) {
        const program = `compile_string(${JSON.stringify(prefix + source)});`;
        const result = Bun.spawnSync(["pike", "-e", program], { stderr: "pipe" });
        expect(result.stderr.toString()).toBe("");
        expect(result.exitCode).toBe(0);
      }
    });
  }
});

describe("the name of a macro call", () => {
  // These parse as macro nodes, not as calls, so Ctrl+click on the name
  // answered nothing until the collector knew them.
  test.each([
    ["an initialized declaration as an argument", "#define M(A, B) A; B\nvoid f() { M(mixed id = 1, id = 2); }\n"],
    ["a comma operand spliced into a for update", "#define M(X...) X\nvoid f(int i, int n) { for (; i; i-- M (, n++)) ; }\n"],
    ["a string macro in a conditional branch", "#define M(X) #X\nstring f(string t) {\n  t = \"a\" +\n#ifdef D\n \"b\"\n#else\n M (c) \";\"\n#endif\n  ;\n  return t;\n}\n"],
    ["a call that brings its own terminator", "#define M(X) write(X);\nvoid f() { M(\"a\") write(\"b\"); }\n"],
    ["a call that heads a block", "#define M(X) if (X)\nvoid f(int i) { M(i) { write(\"b\"); } }\n"],
  ])("refers to its #define: %s", (_name, source) => {
    const table = buildSymbolTable(parse(source), "file:///t.pike", 1, undefined, source);
    const macro = table.declarations.find(d => d.name === "M")!;
    expect(table.references.filter(r => r.name === "M").map(r => r.resolvesTo)).toEqual([macro.id]);
  });
});

describe("a declaration with a dotted type after a comment", () => {
  test("declares its name, not a macro call and a loose identifier", () => {
    const source = "int a;\n// The queue.\nADT.Queue q;\n//! Opens it.\nStdio.File open() { return 0; }\n";
    const table = buildSymbolTable(parse(source), "file:///t.pike", 1, undefined, source);
    const declared = table.declarations.map(d => `${d.kind} ${d.declaredType} ${d.name}`);
    expect(declared).toEqual(["variable int a", "variable ADT.Queue q", "function Stdio.File open"]);
  });
});

describe("the grammar parsing incrementally", () => {
  // The server parses changed text from scratch (ADR 0042), so this drives
  // tree-sitter directly: it pins the vendored wasm, which `tree-sitter test`
  // cannot. Cut down from Roxen's fastcgi.pike, where one blank line made three
  // functions disappear.
  const before = readFileSync(new URL("../fixtures/incremental-reparse.pike", import.meta.url), "utf8");

  test("a blank line added anywhere gives the tree a fresh parse gives", () => {
    const parser = new Parser();
    parser.setLanguage(getLanguage());
    const lines = before.split("\n");
    const different: number[] = [];
    for (let row = 0; row < lines.length; row++) {
      const index = lines.slice(0, row).reduce((sum, line) => sum + line.length + 1, 0);
      const after = `${before.slice(0, index)}\n${before.slice(index)}`;
      const tree = parser.parse(before)!;
      tree.edit(new Edit({
        startIndex: index, oldEndIndex: index, newEndIndex: index + 1,
        startPosition: { row, column: 0 }, oldEndPosition: { row, column: 0 }, newEndPosition: { row: row + 1, column: 0 },
      }));
      const edited = parser.parse(after, tree)!;
      const fresh = parser.parse(after)!;
      if (edited.rootNode.toString() !== fresh.rootNode.toString()) different.push(row);
      for (const used of [tree, edited, fresh]) used.delete();
    }
    parser.delete();
    expect(lines.length).toBeGreaterThan(10);
    expect(different).toEqual([]);
  });
});

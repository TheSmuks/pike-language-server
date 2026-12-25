/**
 * A compiler message stands on the part of the line it is about (#230).
 *
 * Pike reports a line and no column. The programs are the examples of
 * docs/diagnostics/ and a few with several candidates on a line. The server
 * opens each, `pike` raises the message, and the range must be the text
 * between the marks. Each mark was checked by eye against what the message says.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Diagnostic } from "vscode-languageserver/node";
import { pathToFileURL } from "node:url";
import { inOwnFolder, programTree } from "../helpers/programFolders";
import { LiveDiagnostics } from "../helpers/liveQuickFixes";
import { pikeAvailable } from "../helpers/pikeAvailable";
import { readPages } from "../../scripts/diagnostics-index";
import { COMPILER_CODES } from "../../server/src/features/diagnosticCodes";
import { sweepDiagnostics } from "../../tools/lsp-audit/diagnostics-sweep";
import { MISTAKES } from "../fixtures/mistakes";
import markedExamples from "../fixtures/message-places.json";
import { createTestServer, type TestServer } from "./helpers";

/** The line, with marks around the range. */
function marked(source: string, { range: { start, end } }: Diagnostic): string {
  const line = source.split("\n")[start.line] ?? "";
  const to = end.line === start.line ? end.character : line.length;
  return `${line.slice(0, start.character)}‹${line.slice(start.character, to)}›${line.slice(to)}`;
}

/** The program without the marks, and where they were. */
function readMarks(program: string): { source: string; places: string[] } {
  const places: string[] = [];
  const source = program.split("\n").map((text, line) => {
    const parts = text.split(/[‹›]/);
    let column = 0;
    parts.forEach((part, i) => {
      if (i % 2 === 1) places.push(`${line}:${column}-${column + part.length} ${part}`);
      column += part.length;
    });
    return parts.join("");
  }).join("\n");
  return { source, places };
}

const ADD = "int add(int a, int b) { return a + b; }\n";
const NOTHING = "void nothing() { }\n";
const main = (...body: string[]): string => ["int main() {", ...body.map(line => `  ${line}`), "  return 0;", "}", ""].join("\n");

/** What is marked, the code of the messages, and the program with a mark for each. */
const PROGRAMS: [string, string, string][] = [
  ["the assignment of the type Pike expects (the case of #230)", "bad-assignment-type",
    "int main() {\n  int x = 1; string ‹s = x›;\n  return 0;\n}\n"],
  ["the value of the type Pike got", "bad-assignment-type", 'int a = 1, ‹b = "x"›, c = 3;\n'],
  ["the value, when it is below the name", "bad-assignment-type", "int main() {\n  string s =\n    ‹random(3)›;\n  s += \"\";\n  return 0;\n}\n"],
  ["the second argument", "bad-argument-type", `${ADD}int main() { return add(1, ‹"2"›); }\n`],
  ["the argument of the call that is named", "bad-argument-type", `${ADD}int main() { return sizeof("a") + add(‹"1"›, sizeof("b")); }\n`],
  ["the operand of an operator", "bad-argument-type", 'int main() { return 1 - ‹({ 2 })›; }\n'],
  ["the returned value", "wrong-return-type", 'int main() { if (random(2)) return 1; return ‹"done"›; }\n'],
  ["the token before the end of the file", "missing-token", "int main() {\n  return 0‹;›\n\n\n"],
  ["the inner call", "too-few-arguments", `${ADD}int main() { return sizeof(({ ‹add›(1) })); }\n`],
  ["the call with the number of arguments that Pike counted", "too-few-arguments", ADD + main("add(1, 2); ‹add›(1); add(3, 4);")],

  // Several candidates on a line, in one statement or in two
  ["each of two assignments", "bad-assignment-type", main("int x, y;", '‹x = "a"›; ‹y = "b"›;', "x + y;")],
  ["each of two equal assignments", "bad-assignment-type", main('int ‹c = "x"›; int ‹d = "x"›;', "c + d;")],
  ["one argument in each of two calls", "bad-argument-type", ADD + main('int c = add(‹"p"›, 1); int d = add(2, ‹"q"›);', "c + d;")],
  ["the argument of a nested call", "bad-argument-type", ADD + main('add(add(1, ‹"inner"›), 2);')],
  ["the arguments of nested calls", "bad-argument-type", ADD + main('add(add(‹"x"›, 1), add(2, add(3, ‹"z"›)));')],
  ["the same argument of two equal calls", "bad-argument-type", ADD + main('add(‹"x"›, 1); add(‹"x"›, 1);')],
  ["one name of two modules", "index-not-in-module", main("Array.‹nosuch›(1) + String.‹nosuch›(2);")],
  ["one name twice", "undefined-identifier", main("‹nope›(); int n = ‹nope›;", "n;")],
  ["the call without a value, not the unknown name", "void-call", NOTHING + main("bar(); ‹nothing()›();")],
  ["the condition without a value, not the unknown name", "void-condition", NOTHING + main("if (baz) { } if (‹nothing()›) { }")],
  ["the variable that is called, among functions", "not-a-function", main('int n = 1; string s = "a"; sizeof(s); ‹n›(); write(s);')],
  ["the variable of the type Pike got", "strict-assignment-type", "#pragma strict_types\nmixed m; int two() { return 2; }\nint f() { int b = two(); int ‹c = m›; return b + c; }\n"],
  ["each of two octal numbers", "invalid-digits", main("int n = ‹019› + ‹08›;", "n;")],
  ["the format that is not one", "bad-format-string", main('string s = sprintf("%d", 1) + sprintf(‹"%z"›, 2);', "s;")],
  ["the first word, when it can be either of two statements", "strict-assignment-type",
    "#pragma strict_types\nint two() { return 2; }\nmixed any() { return 2; }\nint f() {\n  ‹›int b = two(); int c = any(); return b + c;\n}\n"],

  // Messages that name what they are about
  ["the second declaration", "duplicate-definition", main("int a = 1;", "int ‹a› = 2;", "a;")],
  ["the second declaration on the line", "duplicate-definition", main("int a = 1; int ‹a› = 2;", "a;")],
  ["the second argument of a name", "duplicate-definition", "int f(int a, int ‹a›) { return a; }\n"],
  ["the case", "outside-loop-or-switch", main("‹case› 1: ;")],
  ["the second default", "duplicate-case", main("switch (1) { default: break; ‹default›: break; }")],
  ["the value of the enum", "not-constant", "enum E { A = ‹random(3)›, B }\n"],
  ["the assignment that casts", "invalid-soft-cast", main("int n = 1;", '‹n += "more"›;', "n;")],
  ["the escape", "invalid-digits", main('string s = "‹\\xfffffffffff›";', "s;")],
  ["the macro with too many arguments", "macro-arguments", "#define ADD(A, B) A + B\nint n = ‹ADD›(1, 2, 3);\n"],
  ["the call, when its argument is on another line", "bad-argument-type", main("array a = Array.‹map›(", '  "text",', "  1);", "a;")],
  ["each use of the macro with the unknown name", "undefined-identifier", "#define BROKEN(X) nosuchname(X)\n" + main("‹BROKEN›(1) + ‹BROKEN›(2);")],
  ["the use of the macro with the bad argument", "bad-argument-type", `${ADD}#define JOIN(X) add(X, "b")\n${main("int n = ‹JOIN›(1);", "n;")}`],
  ["the start of the comment", "unterminated-comment", "int main() { return 0; } ‹/* never›\nclosed\n"],
  ["the comment that is not closed", "unterminated-comment", "/* fine */ int a; ‹/* never›\n"],
  ["the string without the carriage return", "unterminated-literal", main('string s = ‹"open;›', "s;").replaceAll("\n", "\r\n")],
  ["the bracket that does not match", "missing-token", main("array a = ({ 1, 2 ‹)›;", "a;")],
  ["each bracket that does not match", "missing-token", main("array a = ({ 1 ‹)›; array b = ({ 2 ‹)›;", "a + b;")],
  ["the semicolon in a parenthesis", "missing-token", main("return (1‹;›")],
  // Pike 8.0.1116 names these tokens, 8.0.1956 does not: the place is the same.
  ["the semicolon in a parenthesis, where the parser stops", "syntax-error", main("return (1‹;›")],
  ["the word after a missing parenthesis", "syntax-error", main("while ‹random›(2)) { }")],
  ["the word below a missing semicolon", "syntax-error", main("int x = 1", "‹string› s;", "x;")],
  ["the macro with the wrong text", "syntax-error", "#define PART ( 1 ; )\nint a = ‹PART›\n;\n"],
  ["a deprecated variable with a value", "deprecated", `__deprecated__ int ‹old_value› = 1;\n${main("return 0;")}`],
  ["two calls of a deprecated function", "deprecated", `__deprecated__ int old() { return 1; }\n${main("return ‹old›() + ‹old›();")}`],
  ["a deprecated create() beside another class", "deprecated", `class A { protected __deprecated__ void create(int x) { x++; } }\nclass B { protected void create(int x) { x++; } }\n${main("return !!({ B(1), ‹A›(1) });")}`],
  ["a member that only pike knows, beside a name", "deprecated", `__deprecated__ int old() { return 1; }\n${main("return ‹old›() + sizeof(indices(SSL.Context()->‹rsa›));")}`],
  ["a deprecated call in a macro", "deprecated", `#define OLD old()\n__deprecated__ int old() { return 1; }\n${main("return ‹OLD›;")}`],
  ["a name with letters beyond ASCII", "undefined-identifier", `#charset utf-8\n${main("‹odefinierad_ö›();")}`],
];

describe.skipIf(!pikeAvailable)("a message stands on what it is about", () => {
  let server: TestServer;
  let live: LiveDiagnostics;
  beforeAll(async () => {
    server = await createTestServer({
      publishDiagnostics: { relatedInformation: true }, initializationOptions: { diagnosticDebounceMs: 1 },
    });
    live = new LiveDiagnostics(server);
  });
  afterAll(async () => { await server.teardown(); });

  const examples = readPages().filter(({ code }) => code in markedExamples);
  test("there is a marked example for every compiler code", () => {
    expect(Object.keys(COMPILER_CODES).filter(code => !(code in markedExamples))).toEqual([]);
  });

  test.each(examples.map(({ code, example, files }) => [code, example, files] as const))("%s", async (code, example = "", files) => {
    const { source, file } = inOwnFolder(`${example}\n`, files);
    const published = await live.open(pathToFileURL(file).href, source);
    const diagnostic = published.find(found => found.code === code);
    expect(diagnostic).toBeDefined();
    expect(marked(example, diagnostic!)).toBe((markedExamples as Record<string, string>)[code]);
  });

  test.each(PROGRAMS)("%s", async (name, code, program) => {
    const { source, places } = readMarks(program);
    const lines = source.split("\n");
    const published = await live.open(`file:///places/${name.replace(/\W/g, "")}.pike`, source);
    const found = published.filter(diagnostic => diagnostic.code === code).map(({ range: { start, end } }) =>
      `${start.line}:${start.character}-${end.character} ${lines[start.line].slice(start.character, end.character)}`);
    expect([...new Set(found)].sort()).toEqual([...places].sort());
  });

  test.each([["the corpus", (): string => "corpus/files"], ["the small programs", (): string => programTree(MISTAKES)]] as const)(
    "on %s no message stands at the first token for want of a better place", async (_name, rootOf) => {
    const rows = (await sweepDiagnostics(rootOf(), 2)).filter(({ source }) => source === "pike");
    expect(rows.length).toBeGreaterThan(150);
    const placeless = rows.filter(({ range: { start, end } }) => start.line === end.line && start.character === end.character);
    expect(placeless.map(({ file, range, message }) => `${file}:${range.start.line + 1}: ${message}`)).toEqual([]);
  }, 60_000);
});

/**
 * One mistake is one diagnostic (ADR 0053).
 *
 * `pike` prints several messages for one mistake. Each program below has one;
 * a separate `pike` process prints what it says, and the server must publish
 * one diagnostic that still holds every line of it: in the message, or in the
 * related information when the client shows that.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Diagnostic } from "vscode-languageserver/node";
import { compileAll, LiveDiagnostics, type PikeMessage } from "../helpers/liveQuickFixes";
import { pikeAvailable } from "../helpers/pikeAvailable";
import { sweepDiagnostics, type Row } from "../../tools/lsp-audit/diagnostics-sweep";
import { createTestServer, type TestServer } from "./helpers";

const main = (...body: string[]): string => ["int main() {", ...body, "  return 0;", "}", ""].join("\n");

/** Name, program, the line pike reports first, how the published message begins. */
const PROGRAMS: [string, string, string][] = [
  ["types that do not fit", main('  int n = "x";'), "Bad type in assignment."],
  ["a call of an unknown name", main("  foo();"), "Undefined identifier foo."],
  ["an assignment from an unknown name", main("  int n = foo();", "  n++;"), "Undefined identifier foo."],
  ["a name a module does not have", main("  Array.nope(1);"), "Index 'nope' not present in module Array."],
  ["an unknown type in a declaration", main("  Stdio.Nope n;"), "Index 'Nope' not present in module Stdio."],
  ["a member of a float", "constant half = 0.5;\nconstant whole = half->x;\n", "Indexing on illegal type."],
  ["an unclosed block", "int main() {\n  return 0;\n", "Missing '}'."],
  ["a missing semicolon", "int main() { array a = ({ 1 }; return sizeof(a); }\n", "syntax error, unexpected"],
  ["a reserved word outside a function", "string s = \"a\" + (\n\nreturn 0;\n}\n", "return is a reserved word."],
  ["a macro with too few arguments", "#define ADD(A, B) A + B\nint n = ADD(1);\n", "Too few arguments to macro ADD"],
  ["replace() with lists of two lengths", 'string swap(string s) { return replace(s, ({ "a", "b" }), ({ "b" })); }\n', "Optimizer failure in replace()."],
  ["a program that does not exist", 'inherit "nope";\nint main() { return 0; }\n', "Error finding program"],
  ["a deprecated function", "__deprecated__ int old() { return 1; }\nint main() { return old(); }\n", "Calling a deprecated value."],
];

const textOf = ({ message }: Diagnostic): string => String(message);
/** Pike's words without its padding: `Got     : int.` is published as `Got: int`. */
const words = (message: string): string => message.trim().replace(/^(Got) +: /, "$1: ").replace(/^((?:Expected|Got): .*)\.$/, "$1");

describe.skipIf(!pikeAvailable).each([true, false])("one mistake is one diagnostic, relatedInformation: %p", (relatedInformation) => {
  let server: TestServer;
  let live: LiveDiagnostics;
  let said: PikeMessage[][];
  beforeAll(async () => {
    server = await createTestServer({ publishDiagnostics: { relatedInformation }, initializationOptions: { diagnosticDebounceMs: 1 } });
    live = new LiveDiagnostics(server);
    said = await compileAll(PROGRAMS.map(([, source]) => source));
  });
  afterAll(async () => { await server.teardown(); });

  test.each(PROGRAMS.map((program, i) => [...program, i] as const))("%s", async (_name, source, start, i) => {
    // The function type of "Too few arguments" stands on a line of its own.
    const lines = said[i].map(({ message }) => words(message)).filter(line => line !== "Function type:");
    expect(lines.length).toBeGreaterThan(1);

    const published = await live.open(`file:///one/mistake${i}.pike`, source);
    expect(published.map(textOf)).toHaveLength(1);
    const [diagnostic] = published;
    expect(textOf(diagnostic)).toStartWith(start);
    if (!relatedInformation) expect(diagnostic.relatedInformation).toBeUndefined();
    const text = [textOf(diagnostic), ...(diagnostic.relatedInformation ?? []).map(({ message }) => message)].join("\n");
    expect(lines.filter(line => !text.includes(line))).toEqual([]);
  });

  test("a line about another place says which", async () => {
    const [diagnostic] = await live.open("file:///one/opening.pike", "int main()\n{\n  return 0;\n");
    if (relatedInformation) {
      const opening = diagnostic.relatedInformation?.find(({ message }) => message === "Opening '{' was here.");
      expect(opening?.location).toEqual({
        uri: "file:///one/opening.pike", range: { start: { line: 1, character: 0 }, end: { line: 1, character: 1 } },
      });
    } else {
      expect(textOf(diagnostic)).toContain("\nOpening '{' was here. (line 2)");
    }
  });

  test("two mistakes on one line stay two", async () => {
    const published = await live.open("file:///one/two.pike", main("  foo(); bar();"));
    expect(published.map(diagnostic => textOf(diagnostic).split("\n")[0]).sort())
      .toEqual(["Undefined identifier bar.", "Undefined identifier foo."]);
  });
});

describe.skipIf(!pikeAvailable)("the corpus", () => {
  test("no line has two compiler messages about one mistake", async () => {
    const rows = await sweepDiagnostics("corpus/files", 2);
    // Each unused name on a line is a finding of its own, and has a place of its own.
    const compiler = rows.filter(({ source, code }) => source === "pike" && !String(code).startsWith("unused-"));
    expect(compiler.length).toBeGreaterThan(40);
    const lineOf = ({ file, range }: Row): string => `${file}:${range.start.line + 1}`;
    const repeated = compiler.filter((row, i) => compiler.findIndex(other => lineOf(other) === lineOf(row)) !== i);
    expect(repeated.map(row => [lineOf(row), textOf(row)])).toEqual([]);
  }, 60_000);
});

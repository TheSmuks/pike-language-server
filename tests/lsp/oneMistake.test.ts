/**
 * One mistake is one diagnostic, and no mistake is lost (ADR 0053).
 *
 * `pike` prints several messages for one mistake. A separate `pike` process
 * says what they are. The server must publish one diagnostic for a mistake,
 * one for each of two mistakes, and every line that `pike` prints must be in
 * one of them: in the message, or in the related information when the client
 * shows that. With one code switched off, only lines of that code may be gone.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import type { Diagnostic } from "vscode-languageserver/node";
import { readPages } from "../../scripts/diagnostics-index";
import { compilerCode } from "../../server/src/features/diagnosticCodes";
import { codesOf, compareSwitchedOff, pikeOutput, type PrintedLine } from "../../tools/lsp-audit/diagnostics-against-pike";
import { auditDiagnostics, summary, sweepDiagnostics } from "../../tools/lsp-audit/diagnostics-sweep";
import { isSuppressible } from "../../server/src/features/diagnosticSuppressions";
import { MISTAKES } from "../fixtures/mistakes";
import { compileAll, LiveDiagnostics, runPike, type PikeMessage } from "../helpers/liveQuickFixes";
import { PIKE_BINARY, pikeAvailable } from "../helpers/pikeAvailable";
import { inOwnFolder, programTree } from "../helpers/programFolders";
import { createTestServer, type TestServer } from "./helpers";
import { pathToFileURL } from "node:url";

const main = (...body: string[]): string => ["int main() {", ...body, "  return 0;", "}", ""].join("\n");

/** Programs with one mistake: name, program, how the published message begins. */
const ONE: [string, string, string][] = [
  ["types that do not fit", main('  int n = "x";'), "Bad type in assignment."],
  ["a call of an unknown name", main("  foo();"), "Undefined identifier foo."],
  ["an assignment from an unknown name", main("  int n = foo();", "  n++;"), "Undefined identifier foo."],
  ["a loop over an unknown name", main("  foreach (foo, int z) z++;"), "Undefined identifier foo."],
  ["an unknown name as argument", main("  write(foo);"), "Undefined identifier foo."],
  ["a method of an unknown name", main("  foo->bar(1);"), "Undefined identifier foo."],
  ["a name a module does not have", main("  Array.nope(1);"), "Index 'nope' not present in module Array."],
  ["a name a module does not have, without arguments", main("  Stdio.nosuch();"), "Index 'nosuch' not present in module Stdio."],
  ["an unknown type in a declaration", main("  Stdio.Nope n;"), "Index 'Nope' not present in module Stdio."],
  ["a member of a float", "constant half = 0.5;\nconstant whole = half->x;\n", "Indexing on illegal type."],
  ["an unclosed block", "int main() {\n  return 0;\n", "Missing '}'."],
  ["an illegal character", main("  int a = 1 $ 2;"), "Illegal character '$'"],
  ["an argument twice", "int f(int a, int a) { return a; }\n", "Variable a appears twice in argument list."],
  ["a macro with too few arguments", "#define ADD(A, B) A + B\nint n = ADD(1);\n", "Too few arguments to macro ADD"],
  ["replace() with lists of two lengths", 'string swap(string s) { return replace(s, ({ "a", "b" }), ({ "b" })); }\n', "Optimizer failure in replace()."],
  ["a program that does not exist", 'inherit "nope";\nint main() { return 0; }\n', "Error finding program"],
  ["a deprecated function", "__deprecated__ int old() { return 1; }\nint main() { return old(); }\n", "old is deprecated."],
];

const old = "__deprecated__ int old() { return 1; } __deprecated__ string word = \"w\"; ";
const nothing = "void nothing() { } ";
/** Programs with several mistakes: name, program, the line and the code of each published diagnostic. */
const MANY: [string, string, string[]][] = [
  ["three lines that each miss a brace", main("  array a = ({ 1, 2 );", "  array b = ({ 3, 4 );", "  array c = ({ 5, 6 );"),
    ["2 missing-token", "3 missing-token", "4 missing-token"]],
  ["two lines that each miss a bracket", main('  mapping m = ([ "a": 1 );', '  mapping n = ([ "b": 2 );', "  return sizeof(m) + sizeof(n);"),
    ["2 missing-token", "3 missing-token"]],
  ["a reserved word, a missing brace on the next line", main("  int class = 1;", "  array b = ({ 3, 4 );", "  return sizeof(b);"),
    ["2 reserved-word", "3 missing-token"]],
  ["a void call beside an unknown name", nothing + main("  bar(); nothing()();"), ["2 undefined-identifier", "2 void-call"]],
  ["a void condition beside an unknown name", nothing + main("  if (baz) { } if (nothing()) { }"), ["2 undefined-identifier", "2 void-condition"]],
  ["a void assignment beside an unknown name", nothing + main("  foo(); int v = nothing();", "  v++;"), ["2 undefined-identifier", "2 void-assignment"]],
  ["one unknown name twice", main("  nope(); nope();"), ["2 undefined-identifier", "2 undefined-identifier"]],
  ["two unknown names", main("  foo(); bar();"), ["2 undefined-identifier", "2 undefined-identifier"]],
  ["two members two modules do not have", main("  mixed v = Array.nosuch(1) + String.nosuch(2);", "  v++;"),
    ["2 index-not-in-module", "2 index-not-in-module"]],
  ["two equal assignments", main('  int c = "x"; int d = "x";', "  c + d;"), ["2 bad-assignment-type", "2 bad-assignment-type"]],
  ["one deprecated function twice", old + main("  int n = old() + old();", "  n++;"), ["1 deprecated", "2 deprecated", "2 deprecated"]],
  ["two deprecated values", old + main("  write(word + old);"), ["1 deprecated", "2 deprecated", "2 deprecated"]],
  ["a deprecated function, and a member that only pike knows", old + main("  return old() + sizeof(indices(SSL.Context()->rsa));"),
    ["1 deprecated", "2 deprecated", "2 deprecated"]],
  // The parser skips the character after an earlier error. The syntax error after it is another mistake.
  ["a stray bracket, an illegal character that is skipped, a missing semicolon", main("  int x = ) $ 3; int c = 4; int d = 5; int e = 6 int f;"),
    ["2 illegal-character", "2 syntax-error", "2 syntax-error"]],
  ["two blocks left open", "int main() {\n  {\n    return 0;\n", ["3 missing-token", "3 missing-token"]],
];

const textOf = ({ message }: Diagnostic): string => String(message);
/** Pike's words without its padding: `Got     : int.` is published as `Got: int`. */
const words = (message: string): string => message.trim().replace(/^(Got) +: /, "$1: ").replace(/^((?:Expected|Got): .*)\.$/, "$1");
const linesAndCodes = (published: Diagnostic[]): string[] => published.map(({ range, code }) => `${range.start.line + 1} ${code}`).sort();

describe.skipIf(!pikeAvailable).each([true, false])("one mistake is one diagnostic, relatedInformation: %p", (relatedInformation) => {
  let server: TestServer;
  let live: LiveDiagnostics;
  let said: PikeMessage[][];
  beforeAll(async () => {
    server = await createTestServer({ publishDiagnostics: { relatedInformation }, initializationOptions: { diagnosticDebounceMs: 1 } });
    live = new LiveDiagnostics(server);
    said = await compileAll(ONE.map(([, source]) => source));
  });
  afterAll(async () => { await server.teardown(); });

  test.each(ONE.map((program, i) => [...program, i] as const))("%s", async (_name, source, start, i) => {
    // The function type of "Too few arguments" stands on a line of its own.
    const lines = said[i].map(({ message }) => words(message)).filter(line => line !== "Function type:");
    expect(lines.length).toBeGreaterThan(1);

    const published = await live.open(`file:///one/mistake${i}.pike`, source);
    expect(published.map(textOf)).toHaveLength(1);
    const [diagnostic] = published;
    expect(textOf(diagnostic)).toStartWith(start);
    if (!relatedInformation) expect(diagnostic).not.toHaveProperty("relatedInformation");
    const text = [textOf(diagnostic), ...(diagnostic.relatedInformation ?? []).map(({ message }) => message)].join("\n");
    expect(lines.filter(line => !text.includes(line))).toEqual([]);
  });

  test.each(MANY.map((program, i) => [...program, i] as const))("each of %s", async (_name, source, expected, i) => {
    expect(linesAndCodes(await live.open(`file:///many/mistakes${i}.pike`, source))).toEqual(expected);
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

  test("a file that does not compile is named and linked, after an edit too", async () => {
    const { source, file } = inOwnFolder('inherit "broken_lib.pike";\n', { "broken_lib.pike": "\nint f() { return nope; }\n" });
    const uri = pathToFileURL(file).href;
    for (const edit of ["", "\n"]) {
      const [diagnostic] = await live.open(uri, source + edit);
      expect(diagnostic.code).toBe("compilation-failed");
      expect(textOf(diagnostic)).toStartWith("Compilation failed. (broken_lib.pike)");
      if (relatedInformation) {
        const start = { line: 1, character: 0 };
        expect(diagnostic.relatedInformation?.[0]).toEqual({
          location: { uri: pathToFileURL(join(dirname(file), "broken_lib.pike")).href, range: { start, end: start } },
          message: "Undefined identifier nope.",
        });
      } else {
        expect(textOf(diagnostic)).toContain("\nUndefined identifier nope. (broken_lib.pike:2)");
      }
      server.client.sendNotification("textDocument/didClose", { textDocument: { uri } });
    }
  });
});

/** Why a line that Pike gives with one line is published at another. */
function reasonToMove(root: string, { file, line, message }: PrintedLine): string | null {
  // Pike gives the end of the lambda, class or file. The name is where it is declared.
  if (compilerCode(message, "warning").startsWith("unused-")) return "unused";
  // Pike gives the line it had read by then.
  if (message === "Opening '{' was here.") return "brace";
  // Pike gives the end of the file. The comment is where it starts.
  if (message === "End of file in comment.") return "comment";
  // At the end of the file the last token is marked. The preprocessor counts lines past the end.
  const text = readFileSync(join(root, file), "utf8").split("\n")[line - 1];
  if (text === undefined || text.trim() === "") return "nothing on the line";
  return null;
}

describe.skipIf(!pikeAvailable)("every line that pike prints is published, at its line", () => {
  const CORPUS = resolve(import.meta.dir, "../../corpus/files");
  const EXAMPLES = readPages().flatMap(({ example, files }) => example ? [{ source: `${example}\n`, files }] : []);
  const libraryOf = (): string => {
    const { stdout } = Bun.spawnSync([PIKE_BINARY, "-e", 'write("%s", dirname(master()->_master_file_name))']);
    return stdout.toString();
  };

  const nothingLost = { lost: [], repeated: [], still: [] };

  /** The numbers of lines are floors: less means that a file was not read, or that no code was off. */
  test.each([
    ["the corpus, which the goldens are made from", () => CORPUS, 250, 100],
    ["small programs with mistakes", () => programTree(MISTAKES), 400, 600],
    ["the examples of the pages", () => programTree(EXAMPLES), 100, 40],
    ["Pike's own library", libraryOf, 50, 50],
  ] as const)("%s", async (name, rootOf, linesMin, linesOfOtherCodesMin) => {
    const root = rootOf();
    const audit = await auditDiagnostics(root, 2, true);
    const { comparison: { printed, lost, moved, repeated }, switchedOff } = audit;
    console.log(`${name}\n${summary(audit)}`);
    expect(printed).toBeGreaterThan(linesMin);
    expect({ lost, repeated }).toEqual({ lost: [], repeated: [] });
    expect(moved.filter(line => reasonToMove(root, line) === null)).toEqual([]);

    expect(switchedOff.printed).toBeGreaterThan(linesOfOtherCodesMin);
    expect(switchedOff.suppressed).toBeGreaterThan(linesMin);
    expect(switchedOff).toMatchObject(nothingLost);
  }, 60_000);

  test("small programs with mistakes, each code suppressed by a comment", async () => {
    const said = await runPike(MISTAKES.map(({ source, files }) => inOwnFolder(source, files)));
    // Above the program: below one, it can be inside a string or a comment that does not end.
    const programs = MISTAKES.flatMap(({ source, files }, i) => codesOf(said[i].messages).filter(isSuppressible)
      .map(code => ({ source: `// pike-lsp: ignore-file ${code}\n${source}`, files, code })));
    const root = programTree(programs);
    const codeOf = (path: string): string => programs[Number(relative(root, path).slice(0, 3))].code;
    const output = new Map([...await pikeOutput(root, 4)].filter(([path]) => path.endsWith("main.pike")));
    const rows = (await sweepDiagnostics(root, 2, { files: [...output.keys()] })).map(row => ({ ...row, off: codeOf(join(root, row.file)) }));
    const switchedOff = compareSwitchedOff(root, rows, output, path => [codeOf(path)]);
    console.log(`each code suppressed by a comment: ${switchedOff.runs} programs, ${switchedOff.suppressed} lines suppressed, ${switchedOff.printed} of other codes, ${switchedOff.lost.length} lost`);
    expect(switchedOff.runs).toBe(programs.length);
    expect(switchedOff.printed).toBeGreaterThan(600);
    expect(switchedOff.suppressed).toBeGreaterThan(400);
    expect(switchedOff).toMatchObject(nothingLost);
  }, 60_000);
});

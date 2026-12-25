/**
 * A setting and a comment switch a code off (ADR 0054).
 *
 * The compiler's messages come from the real worker. For the quick fixes, a
 * separate `pike` process compiles every program before and after the edit: a
 * comment must not change what it says.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { DiagnosticSeverity, DiagnosticTag } from "vscode-languageserver/node";
import type { CodeAction, Diagnostic } from "vscode-languageserver/node";
import { applyAction, codeActionsFor, compileAll, LiveDiagnostics, runPike } from "../helpers/liveQuickFixes";
import { pikeAvailable } from "../helpers/pikeAvailable";
import { inOwnFolder } from "../helpers/programFolders";
import { readPages } from "../../scripts/diagnostics-index";
import { EXTENSION_MANIFEST_PATH } from "../../scripts/sync-manifest";
import { DIAGNOSTIC_CODES } from "../../server/src/features/diagnosticCodes";
import { DiagnosticRules, SEVERITY_NAMES } from "../../server/src/features/diagnosticRules";
import { createTestServer, type TestServer } from "./helpers";

const everything = (): boolean => true;
const codes = (diagnostics: Diagnostic[]): string[] => diagnostics.map(({ code }) => String(code)).sort();
/** One problem of the compiler, one of the server's lint, one of both. */
const PROGRAM = "int one(int spare) {\n  int n;\n  return 1;\n  one(2);\n}\n";
const PROGRAM_CODES = ["unreachable-code", "unused-local", "unused-parameter"];

const body = (...lines: string[]): string => ["void nothing() { }", "int main() {", ...lines, "  return 0;", "}", ""].join("\n");
const fromPike = (diagnostics: Diagnostic[]): Diagnostic[] => diagnostics.filter(({ source }) => source === "pike");
/** Mistakes beside each other or folded into one: name, line, the code to switch off, and what is left of Pike's messages. */
const LEFT: [string, string, string, string[]][] = [
  ["a void assignment beside an unknown name", "  foo(); int v = nothing(); v++;", "undefined-identifier", ["void-assignment", "void-call"]],
  ["a missing brace after a reserved word", "  int class = 1;\n  array b = ({ 3, 4 );\n  sizeof(b);", "reserved-word", ["missing-token"]],
  ["the first message of one mistake", "  int n = foo; n++;", "undefined-identifier", ["void-assignment"]],
  ["the follow-up of one mistake", "  int n = foo; n++;", "void-assignment", ["undefined-identifier"]],
];

async function start(options: Record<string, unknown> = {}): Promise<{ server: TestServer; live: LiveDiagnostics; log: string[] }> {
  const server = await createTestServer({ initializationOptions: { diagnosticDebounceMs: 1, ...options } });
  const log: string[] = [];
  server.client.onNotification("pike/log", ({ lines }: { lines: string[] }) => { log.push(lines.join("\n")); });
  return { server, live: new LiveDiagnostics(server, everything), log };
}

test("the extension offers every code and every severity", () => {
  const manifest = JSON.parse(readFileSync(EXTENSION_MANIFEST_PATH, "utf8"));
  const setting = manifest.contributes.configuration.properties["pike.languageServer.diagnosticSeverity"];
  // To mend it: write the codes of diagnosticCodes.ts into extension.package.json, then `bun run manifest:sync`.
  expect(setting.propertyNames.enum).toEqual([...DIAGNOSTIC_CODES]);
  expect(setting.additionalProperties.enum).toEqual([...SEVERITY_NAMES]);
});

describe("the setting, by itself", () => {
  test("mistakes in it are logged once and the rest holds", () => {
    const logged: string[] = [];
    const rules = new DiagnosticRules({
      sendNotification: (_method: string, { lines }: { lines: string[] }) => { logged.push(lines.join("\n")); },
    } as never);
    const setting = { "unused-lokal": "off", "missing-return": "loud", "unused-local": "error", "toString": "off", "unused-private": "toString" };
    expect(rules.configure(setting)).toBe(true);
    const about = (text: string): number => logged.filter(message => message.includes(text)).length;
    expect(["unused-lokal", "missing-return", '"toString"', "unused-private"].map(about)).toEqual([1, 1, 1, 1]);
    const at = { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } };
    const applied = rules.apply([{ code: "unused-local", range: at, message: "a" }, { code: "missing-return", range: at, message: "b", severity: 2 }]);
    expect(applied.map(({ severity }) => severity)).toEqual([DiagnosticSeverity.Error, DiagnosticSeverity.Warning]);

    const before = logged.length;
    expect(rules.configure({ ...setting })).toBe(false);
    expect(rules.configure({ ...setting, "unused-local": "off" })).toBe(true);
    expect(logged.length).toBe(before);
    expect(rules.configure(["unused-local"])).toBe(true);
    expect(logged.length).toBe(before + 1);
  });
});

describe.skipIf(!pikeAvailable)("the setting", () => {
  test("at start-up: off, and another severity", async () => {
    const { server, live } = await start({ diagnosticSeverity: { "unused-local": "off", "unused-parameter": "error" } });
    try {
      const published = await live.open("file:///rules/start.pike", PROGRAM);
      expect(codes(published)).toEqual(["unreachable-code", "unused-parameter"]);
      expect(published.find(({ code }) => code === "unused-parameter")?.severity).toBe(DiagnosticSeverity.Error);
    } finally {
      await server.teardown();
    }
  });

  test.each([true, false])("one code of several mistakes, relatedInformation: %p", async (relatedInformation) => {
    const server = await createTestServer({ publishDiagnostics: { relatedInformation }, initializationOptions: { diagnosticDebounceMs: 1 } });
    const live = new LiveDiagnostics(server, everything);
    try {
      for (const [i, [, line, code, left]] of LEFT.entries()) {
        server.server.context.diagnosticManager.configureRules({ [code]: "off" });
        const published = await live.open(`file:///rules/left${i}.pike`, body(line));
        expect(codes(fromPike(published))).toEqual(left);
        if (i === LEFT.length - 1) expect(JSON.stringify(published)).not.toContain("Assigning a void");
      }
    } finally {
      await server.teardown();
    }
  });

  test("a follow-up that is more severe than its head stands by itself", async () => {
    const { server, live } = await start({ diagnosticSeverity: { "undefined-identifier": "hint" } });
    try {
      const published = await live.open("file:///rules/severe.pike", body("  int n = foo; n++;"));
      expect(published.map(({ code, severity }) => [code, severity]).sort()).toEqual([
        ["undefined-identifier", DiagnosticSeverity.Hint], ["void-assignment", DiagnosticSeverity.Error],
      ]);
    } finally {
      await server.teardown();
    }
  });

  test("a change reaches the open files, without a new compile, and can be taken back", async () => {
    const { server, live, log } = await start();
    try {
      const uri = "file:///rules/change.pike";
      expect(codes(await live.open(uri, PROGRAM))).toEqual(PROGRAM_CODES);
      const compiledAt = server.server.context.diagnosticManager.diagnosedAt(uri);
      const configure = (diagnosticSeverity: unknown): void => {
        void server.client.sendNotification("workspace/didChangeConfiguration", { settings: { pike: { languageServer: { diagnosticSeverity } } } });
      };
      configure({ "unused-local": "off", "unreachable-code": "hint", "no-such-code": "off" });
      const changed = await live.until(uri, found => found.length === 2);
      expect(changed.map(({ severity }) => severity)).toEqual([DiagnosticSeverity.Hint, DiagnosticSeverity.Hint]);
      configure({});
      expect(codes(await live.until(uri, found => found.length === 3))).toEqual(PROGRAM_CODES);
      expect(server.server.context.diagnosticManager.diagnosedAt(uri)).toBe(compiledAt);
      expect(log.filter(message => message.includes("no-such-code"))).toHaveLength(1);
    } finally {
      await server.teardown();
    }
  });

  test("the notice about hidden problems has a code like the others", async () => {
    const { server, live } = await start({ maxNumberOfProblems: 1, diagnosticSeverity: { "too-many-problems": "off" } });
    try {
      expect(codes(await live.open("file:///rules/notice.pike", PROGRAM))).toEqual(["unused-parameter"]);
    } finally {
      await server.teardown();
    }
  });
});

describe.skipIf(!pikeAvailable)("a comment", () => {
  let server: TestServer;
  let live: LiveDiagnostics;
  beforeAll(async () => { ({ server, live } = await start()); });
  afterAll(async () => { await server.teardown(); });
  let files = 0;
  const open = (source: string): Promise<Diagnostic[]> => live.open(`file:///rules/comment${files++}.pike`, source);

  const local = (...above: string[]): string => ["int main() {", ...above, "  int n;", "  return 0;", "}", ""].join("\n");

  test.each([
    ["for the next line", local("  // pike-lsp: ignore-next-line unused-local"), []],
    ["without spaces", local("//pike-lsp:ignore-next-line unused-local"), []],
    ["for the file, at its end", `${local()}// pike-lsp: ignore-file unused-local\n`, []],
    ["in a file with CRLF", local("  // pike-lsp: ignore-next-line unused-local").replaceAll("\n", "\r\n"), []],
    ["two codes, both used", "// pike-lsp: ignore-next-line unused-local, unused-parameter\nint f(int a) { int n; return 0; }\n", []],
    ["two comments above one line", "// pike-lsp: ignore-next-line unused-local\n// pike-lsp: ignore-next-line unused-parameter\nint f(int a) { int n; return 0; }\n", []],
    ["an error of the compiler", '// pike-lsp: ignore-next-line bad-assignment-type\nint n = "x";\n', []],
    ["another code", local("  // pike-lsp: ignore-next-line unused-parameter"), ["unused-local", "unused-suppression"]],
    ["another line", local("  // pike-lsp: ignore-next-line unused-local", "  int m = 1; m++;"), ["unused-local", "unused-suppression"]],
    ["a code that does not exist", "// pike-lsp: ignore-file unused-lokal\n", ["unused-suppression"]],
    ["no code", local("  // pike-lsp: ignore-next-line"), ["unused-local", "unused-suppression"]],
    ["another word", local("  // pike-lsp: disable unused-local"), ["unused-local", "unused-suppression"]],
    ["about itself", "// pike-lsp: ignore-file unused-suppression\n", ["unused-suppression"]],
    ["a second one for the file, not needed", "// pike-lsp: ignore-file unused-local unused-private\nint main() { int n; return 0; }\n", ["unused-suppression"]],
    ["autodoc", local("  //! pike-lsp: ignore-next-line unused-local"), ["unused-local"]],
    ["behind code", local("  int m = 1; m++; // pike-lsp: ignore-next-line unused-local"), ["unused-local"]],
    ["in a block comment", local("  /*", "  // pike-lsp: ignore-next-line unused-local", "  */"), ["unused-local"]],
    ["in a string", 'string s = #"\n// pike-lsp: ignore-file unused-local\n";\nint main() { int n; return 0; }\n', ["unused-local"]],
    // After an error Pike does not say that `n` is unused.
    ["unused only because of an error", local("  // pike-lsp: ignore-next-line deprecated", "  nope();"), ["undefined-identifier", "unused-local"]],
  ] as const)("%s", async (_name, source, expected) => {
    expect(codes(await open(source))).toEqual([...expected]);
  });

  test.each(LEFT)("for one code only: %s", async (_name, line, code, left) => {
    expect(codes(fromPike(await open(body(`  // pike-lsp: ignore-next-line ${code}\n${line}`))))).toEqual(left);
  });

  test("an unused code is faded, and the used one beside it is not", async () => {
    const [found, ...rest] = await open(local("  // pike-lsp: ignore-next-line unused-local, deprecated"));
    expect(rest).toEqual([]);
    expect(found).toMatchObject({
      severity: DiagnosticSeverity.Hint, tags: [DiagnosticTag.Unnecessary], message: 'Nothing to suppress: there is no "deprecated" on the next line.',
      range: { start: { line: 1, character: 46 }, end: { line: 1, character: 56 } },
    });
  });

  const suppressing = (actions: CodeAction[]): CodeAction[] => actions.filter(({ title }) => title.startsWith("Suppress"));

  test("the quick fixes add to the comment that is there", async () => {
    const source = "#!/usr/bin/env pike\n// pike-lsp: ignore-file missing-return\n\n// pike-lsp: ignore-next-line unused-local\nint f(int a) { int n; }\n";
    const uri = `file:///rules/comment${files}.pike`;
    const found = await open(source);
    expect(codes(found)).toEqual(["unused-parameter"]);
    const actions = suppressing(await codeActionsFor(server, uri, found));
    expect(actions.map(({ title }) => title)).toEqual(["Suppress unused-parameter for this line", "Suppress unused-parameter in this file"]);
    expect(applyAction(uri, source, actions[0])).toBe(source.replace("unused-local", "unused-local, unused-parameter"));
    expect(applyAction(uri, source, actions[1])).toBe(source.replace("missing-return", "missing-return, unused-parameter"));
  });

  test("the quick fix names what is folded into the message too", async () => {
    const source = body("  int n = foo; n++;");
    const uri = `file:///rules/comment${files}.pike`;
    const [action] = suppressing(await codeActionsFor(server, uri, await open(source)));
    expect(action.title).toBe("Suppress undefined-identifier, void-assignment for this line");
    expect(await open(applyAction(uri, source, action))).toEqual([]);
  });

  test("the quick fix leaves the documentation at its declaration", async () => {
    const documented = "//! Adds one.\n//! More.\nint documented(int p) { return 1; }\n";
    const plain = "//! Plain doc.\nint plain() { return 2; }\n";
    const uri = `file:///rules/comment${files}.pike`;
    const [action] = suppressing(await codeActionsFor(server, uri, await open(documented + plain)));
    const after = applyAction(uri, documented + plain, action);
    expect(after).toBe(`// pike-lsp: ignore-next-line unused-parameter\n${documented}${plain}`);
    expect(await open(after)).toEqual([]);
    const hover = await server.client.sendRequest("textDocument/hover", {
      textDocument: { uri: `file:///rules/comment${files - 1}.pike` }, position: { line: 3, character: 6 },
    });
    expect(JSON.stringify(hover)).toContain("Adds one.");

    // Another code goes into the same comment.
    const more = documented.replace("return 1", "int n; return 1");
    const second = `file:///rules/comment${files}.pike`;
    const source = `// pike-lsp: ignore-next-line unused-parameter\n${more}`;
    const [added] = suppressing(await codeActionsFor(server, second, await open(source)));
    expect(applyAction(second, source, added)).toBe(source.replace("unused-parameter", "unused-parameter, unused-local"));
  });

  test("a comment under the documentation of a name leaves it documented", async () => {
    const source = "//! @deprecated\n// pike-lsp: ignore-next-line unused-parameter\nint old(int a) { return 1; }\nint main() { return old(1); }\n";
    const uri = `file:///rules/comment${files}.pike`;
    await open(source);
    expect(codes(await live.until(uri, found => found.some(({ code }) => code === "deprecated")))).toEqual(["deprecated"]);
  });

  test("a file that does not compile: its errors stay when only the failure is suppressed", async () => {
    const program = inOwnFolder("// pike-lsp: ignore-next-line compilation-failed, program-not-found, not-a-program\ninherit \"other.pike\";\n",
      { "other.pike": "int f() {\n  int n = \"x\";\n  return n;\n}\n" });
    const [{ messages }] = await runPike([program]);
    expect(messages.filter(({ file }) => file.endsWith("other.pike")).map(({ line, message }) => `${line} ${message}`)).toEqual(
      ["2 Bad type in assignment.", "2 Expected: int.", "2 Got     : string(120..120)."]);
    const uri = pathToFileURL(program.file).href;
    const found = await live.open(uri, program.source);
    expect(found.map(({ code, message, range }) => [code, message, range.start.line])).toEqual(
      [["bad-assignment-type", "other.pike:2: Bad type in assignment.\nExpected: int\nGot: string(120..120)", 1]]);

    // The quick fix names what the failure holds, so that this does not come up.
    const bare = program.source.split("\n").slice(1).join("\n");
    const second = pathToFileURL(program.file.replace("main", "second")).href;
    const [action] = suppressing(await codeActionsFor(server, second, await live.open(second, bare)));
    expect(await live.open(second.replace("second", "third"), applyAction(second, bare, action))).toEqual([]);
  });

  test("a comment is not put into a macro of several lines, and fixAll writes none", async () => {
    const source = "#define VALUE \\\n  nope\nint n = VALUE;\n";
    const uri = `file:///rules/comment${files}.pike`;
    await open(source);
    const inMacro = [{ range: { start: { line: 1, character: 2 }, end: { line: 1, character: 6 } }, code: "undefined-identifier", message: "", source: "pike" }];
    expect(suppressing(await codeActionsFor(server, uri, inMacro)).map(({ title }) => title)).toEqual(["Suppress undefined-identifier in this file"]);
    expect(suppressing(await codeActionsFor(server, uri, inMacro, ["source.fixAll"]))).toEqual([]);
  });

  test("both quick fixes, on each problem of the examples in docs/diagnostics", async () => {
    const cases: { title: string; code: string; before: string; after: string }[] = [];
    for (const { code: page, example } of readPages()) {
      if (!example) continue;
      const source = `${example}\n`;
      const uri = `file:///rules/page-${page}.pike`;
      const found = (await live.open(uri, source)).filter(({ code }) => code !== "unused-suppression");
      for (const diagnostic of found) {
        const actions = suppressing(await codeActionsFor(server, uri, [diagnostic]));
        expect(actions.length).toBeGreaterThan(0);
        for (const action of actions) cases.push({ title: `${page}: ${action.title}`, code: String(diagnostic.code), before: source, after: applyAction(uri, source, action) });
      }
    }
    expect(cases.length).toBeGreaterThan(150);

    const [before, after] = await Promise.all([cases.map(one => one.before), cases.map(one => one.after)].map(compileAll));
    const texts = (messages: { message: string }[]): string[] => messages.map(({ message }) => message);
    const wrong: string[] = [];
    for (const [i, one] of cases.entries()) {
      if (Bun.deepEquals(texts(before[i]), texts(after[i])) === false) wrong.push(`${one.title}: pike says something else`);
      const left = await live.open(`file:///rules/after${i}.pike`, one.after);
      const lineOf = one.after.split("\n").findIndex(line => line.includes("// pike-lsp:")) + 1;
      const same = left.filter(({ code, range }) => code === one.code && (one.title.endsWith("in this file") || range.start.line === lineOf));
      if (same.length > 0) wrong.push(`${one.title}: still there`);
      if (codes(left).includes("unused-suppression")) wrong.push(`${one.title}: suppresses nothing`);
    }
    expect(wrong).toEqual([]);
  }, 60_000);
});

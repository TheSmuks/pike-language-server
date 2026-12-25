/**
 * Quick fixes answer the messages Pike prints (#276).
 *
 * The fixes used to be tested with invented messages, and two of three never
 * matched a real one. Here no message is written down: every program is opened
 * in the server, `pike` raises the diagnostic, the client asks for code actions
 * on it, and each action offered is applied and compiled by a separate `pike`
 * process. The diagnostic must be gone and no error may be new.
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { CodeAction, Diagnostic } from "vscode-languageserver/node";
import { createTestServer, type TestServer } from "./helpers";
import { pikeAvailable } from "../helpers/pikeAvailable";
import {
  applyAction, codeActionsFor, compileAll, fixes, LiveDiagnostics, type PikeMessage,
} from "../helpers/liveQuickFixes";

interface Case {
  name: string;
  /** Message family, for the count. Declined cases have none. */
  family?: string;
  source: string;
  /** Zero-based line of the diagnostic to fix. */
  line: number;
  /** Titles offered, in order. */
  titles: string[];
  /** The text after the first action. */
  fixed?: string;
}

const lines = (...text: string[]): string => text.join("\n") + "\n";
const ADD = "int add(int a, string b) { return a + sizeof(b); }";

const CASES: Case[] = [
  {
    name: "unused local variable", family: "unused variable",
    source: lines("int main() {", "  int spare;", "  return 0;", "}"), line: 1,
    titles: ["Remove unused variable"],
    fixed: lines("int main() {", "  return 0;", "}"),
  },
  {
    name: "a function an import brings in", family: "add import",
    source: lines("int main() {", '  write_file("a", "b");', "  return 0;", "}"), line: 1,
    titles: ["Add import Stdio"],
    fixed: lines("import Stdio;", "int main() {", '  write_file("a", "b");', "  return 0;", "}"),
  },
  {
    name: "an import goes below the interpreter line and the imports", family: "add import",
    source: lines("#!/usr/bin/env pike", "import Array;", "", "int main() {", '  return write_file("a", "b");', "}"),
    line: 4, titles: ["Add import Stdio"],
    fixed: lines("#!/usr/bin/env pike", "import Array;", "import Stdio;", "", "int main() {", '  return write_file("a", "b");', "}"),
  },
  {
    name: "a misspelt local", family: "did you mean (identifier)",
    source: lines("int main() {", "  int count = 1;", "  return cuont;", "}"), line: 2,
    titles: ["Did you mean count?"],
    fixed: lines("int main() {", "  int count = 1;", "  return count;", "}"),
  },
  {
    name: "a misspelt module", family: "did you mean (identifier)",
    source: lines("int main() {", '  return sizeof(Sttdio.read_file("a"));', "}"), line: 1,
    titles: ["Did you mean Stdio?"],
    fixed: lines("int main() {", '  return sizeof(Stdio.read_file("a"));', "}"),
  },
  {
    name: "a misspelt inherited member behind ::", family: "did you mean (identifier)",
    source: lines("class A { int total; }", "class B {", "  inherit A;", "  int f() { return A::totla; }", "}"), line: 3,
    titles: ["Did you mean total?"],
    fixed: lines("class A { int total; }", "class B {", "  inherit A;", "  int f() { return A::total; }", "}"),
  },
  {
    name: "a misspelt module member", family: "did you mean (module member)",
    source: lines("int main() {", "  return sizeof(Array.flaten(({ 1 })));", "}"), line: 1,
    titles: ["Did you mean flatten?"],
    fixed: lines("int main() {", "  return sizeof(Array.flatten(({ 1 })));", "}"),
  },
  {
    name: "a misspelt submodule", family: "did you mean (module member)",
    source: lines("int main() {", '  Protocols.HTPP.get_url("a");', "  return 0;", "}"), line: 1,
    titles: ["Did you mean HTTP?"],
    fixed: lines("int main() {", '  Protocols.HTTP.get_url("a");', "  return 0;", "}"),
  },
  {
    name: "one missing argument", family: "too few arguments",
    source: lines(ADD, "int main() {", "  return add(1);", "}"), line: 2,
    titles: ["Add missing argument to add: string"],
    fixed: lines(ADD, "int main() {", '  return add(1, "");', "}"),
  },
  {
    name: "a value for every type, optional arguments left out", family: "too few arguments",
    source: lines(
      "void all(string s, int i, float f, array a, mapping m, multiset u, function c, object o, mixed x, int(3..5) r, int|void z) {}",
      "int main() {", "  all();", "  return 0;", "}"), line: 2,
    titles: ["Add missing arguments to all: string, int, float, array, mapping, multiset, function, object, mixed, int(3..5)"],
    fixed: lines(
      "void all(string s, int i, float f, array a, mapping m, multiset u, function c, object o, mixed x, int(3..5) r, int|void z) {}",
      "int main() {", '  all("", 0, 0.0, ({}), ([]), (<>), 0, 0, 0, 3);', "  return 0;", "}"),
  },
  {
    name: "a constructor", family: "too few arguments",
    source: lines("class Dog { void create(string name) {} }", "int main() {", "  Dog();", "  return 0;", "}"), line: 2,
    titles: ["Add missing argument to Dog: string"],
    fixed: lines("class Dog { void create(string name) {} }", "int main() {", '  Dog("");', "  return 0;", "}"),
  },
  {
    name: "a function Pike knows by a longer name", family: "too few arguments",
    source: lines("int main() {", "  return sizeof(String.trim_all_whites());", "}"), line: 1,
    titles: ["Add missing argument to string_trim_all_whites: string"],
    fixed: lines("int main() {", '  return sizeof(String.trim_all_whites(""));', "}"),
  },
  {
    name: "extra literals and names", family: "too many arguments",
    source: lines(ADD, "int main(int argc) {", '  return add(1, "a", argc, 3);', "}"), line: 2,
    titles: ["Remove extra arguments: argc, 3"],
    fixed: lines(ADD, "int main(int argc) {", '  return add(1, "a");', "}"),
  },
  {
    name: "a function without parameters", family: "too many arguments",
    source: lines("int zero() { return 0; }", "int main() {", '  return zero("a");', "}"), line: 2,
    titles: ['Remove extra argument: "a"'],
    fixed: lines("int zero() { return 0; }", "int main() {", "  return zero();", "}"),
  },
  {
    name: "the right one of two calls on a line", family: "too many arguments",
    source: lines("int one(int a) { return a; }", "class C { int one(int a, int b) { return a + b; } }",
      "int main() {", "  return C()->one(1, 2) + one(1, 2);", "}"), line: 3,
    titles: ["Remove extra argument: 2"],
    fixed: lines("int one(int a) { return a; }", "class C { int one(int a, int b) { return a + b; } }",
      "int main() {", "  return C()->one(1, 2) + one(1);", "}"),
  },
  {
    name: "static", family: "deprecated modifier",
    source: lines('static string s = "static";', "static int f(int x) { return x; }"),
    line: 0, titles: ["Replace static with protected"],
    fixed: lines('protected string s = "static";', "static int f(int x) { return x; }"),
  },
  {
    name: "nomask twice on a line", family: "deprecated modifier",
    source: lines("nomask int a; nomask int b;"), line: 0,
    titles: ["Replace nomask with final"],
    fixed: lines("final int a; final int b;"),
  },
  {
    name: "one of more errors than Pike reports", family: "did you mean (identifier)",
    source: lines("int f(int count) {", "  return cuont;", "}",
      ...Array.from({ length: 30 }, (_, i) => `int g${i}() { return missing_name_${i}; }`)), line: 1,
    titles: ["Did you mean count?"],
  },

  // Declined.
  {
    name: "no name is near", line: 1, titles: [],
    source: lines("int main() {", "  Foobarbaz x;", "  return 0;", "}"),
  },
  {
    name: "the near name has the wrong type", line: 2, titles: [],
    source: lines("int main() {", '  string count = "a";', "  int n = cuont;", "  return n;", "}"),
  },
  {
    name: "the extra argument is a call", line: 2, titles: [],
    source: lines(ADD, "int main() {", '  return add(1, "a", random(3));', "}"),
  },
  {
    name: "the extra argument is a macro", line: 3, titles: [],
    source: lines("int n;", "#define NEXT n++", "int one(int a) { return a; }", "int main() { return one(1, NEXT); }"),
  },
  {
    name: "an overloaded function, where Pike cannot say what is missing", line: 1, titles: [],
    source: lines("int main() {", "  return search(({ 1 }));", "}"),
  },
];

describe.skipIf(!pikeAvailable)("quick fixes on what pike prints", () => {
  let server: TestServer;
  let plainServer: TestServer;
  let live: LiveDiagnostics;
  // Per case: what pike says about the source, the diagnostic, and its fixes.
  const seen = new Map<string, {
    uri: string; diagnostic: Diagnostic; all: Diagnostic[]; actions: CodeAction[];
    before: PikeMessage[]; after: PikeMessage[][];
  }>();

  beforeAll(async () => {
    server = await createTestServer({ snippetEdits: true });
    plainServer = await createTestServer();
    live = new LiveDiagnostics(server);
    const opened = await Promise.all(CASES.map(async (c, i) => {
      const uri = `file:///test/quickfix-${i}.pike`;
      const all = await live.open(uri, c.source);
      const diagnostic = all.find(d => d.range.start.line === c.line);
      if (!diagnostic) throw new Error(`${c.name}: pike says nothing about line ${c.line}: ${JSON.stringify(all)}`);
      const actions = fixes(await codeActionsFor(server, uri, [diagnostic], ["quickfix"]));
      return { c, uri, all, diagnostic, actions, texts: actions.map(a => applyAction(uri, c.source, a)) };
    }));
    // One process compiles everything: sources and results.
    const compiled = await compileAll(opened.flatMap(o => [o.c.source, ...o.texts]));
    for (const { c, uri, all, diagnostic, actions, texts } of opened) {
      const [before, ...after] = compiled.splice(0, 1 + texts.length);
      seen.set(c.name, { uri, all, diagnostic, actions, before, after });
    }
  }, 60_000);

  afterAll(async () => {
    await server.teardown();
    await plainServer.teardown();
  });

  for (const c of CASES) {
    test(`${c.family ?? "declined"}: ${c.name}`, () => {
      const { uri, actions, diagnostic, before, after } = seen.get(c.name)!;
      const printed = String(diagnostic.message).split("\n")[0];
      expect(before.map(m => m.message)).toContain(printed);
      expect(actions.map(a => a.title)).toEqual(c.titles);
      if (c.fixed !== undefined) expect(applyAction(uri, c.source, actions[0])).toBe(c.fixed);

      const count = (messages: PikeMessage[], text: string) => messages.filter(m => m.message === text).length;
      for (const messages of after) {
        expect(count(messages, printed), printed).toBeLessThan(count(before, printed));
        // Pike stops at 21 errors: later ones only become visible.
        const cut = before.filter(m => m.severity === "error").length > 20;
        const last = cut ? Math.max(...before.map(m => m.line)) : Infinity;
        const added = messages.filter(m => m.severity === "error" && m.line <= last &&
          count(messages, m.message) > count(before, m.message));
        expect(added).toEqual([]);
      }
    });
  }

  test("at least 6 message families have a working fix", () => {
    const families = new Set(CASES.filter(c => seen.get(c.name)!.actions.length > 0).map(c => c.family));
    console.log(`message families with a working quick fix: ${families.size} (${[...families].join(", ")})`);
    expect(families.size).toBeGreaterThanOrEqual(6);
  });

  test("missing arguments are snippets, and a client without them gets no fix", async () => {
    const { actions, diagnostic } = seen.get("one missing argument")!;
    expect(actions[0].edit).toEqual({
      documentChanges: [{
        textDocument: { uri: seen.get("one missing argument")!.uri, version: expect.any(Number) },
        edits: [{
          range: { start: { line: 2, character: 14 }, end: { line: 2, character: 14 } },
          snippet: { kind: "snippet", value: ', ${1:""}' },
        }],
      }],
    } as never);

    const source = CASES.find(c => c.name === "one missing argument")!.source;
    const uri = plainServer.openDoc("file:///test/quickfix-plain.pike", source);
    expect(fixes(await codeActionsFor(plainServer, uri, [diagnostic], ["quickfix"]))).toEqual([]);
  });

  test("source.fixAll applies every fix with one right answer, and no guess", async () => {
    const fixAll = async (name: string, source: string) => {
      const uri = `file:///test/${name}.pike`;
      const actions = await codeActionsFor(server, uri, await live.open(uri, source), ["source.fixAll"]);
      expect(actions.map(a => a.kind)).toEqual(["source.fixAll"]);
      return applyAction(uri, source, actions[0]);
    };
    expect(await fixAll("fixall-certain", lines("static int age;", "int main() {", "  int spare;", "  return 0;", "}")))
      .toBe(lines("protected int age;", "int main() {", "  return 0;", "}"));
    // `count` is offered for `cuont` as a quick fix, but not applied on save.
    expect(await fixAll("fixall-guess", lines("static int count;", "int main() { return cuont; }")))
      .toBe(lines("protected int count;", "int main() { return cuont; }"));
  });

  test.each(["_Static_assert", "static_assert"])("a guess never runs code the user did not write: %s", async keyword => {
    // Pike calls the function in a static assertion when it compiles one.
    const marker = join(mkdtempSync(join(tmpdir(), "quickfix-assert-")), "ran");
    const source = lines("void f() {", `  ${keyword}(write_file("${marker}", "x"), "x");`, "}");
    const uri = `file:///test/quickfix-${keyword}.pike`;
    const diagnostics = await live.open(uri, source);
    expect(diagnostics.length).toBeGreaterThan(0);
    const actions = fixes(await codeActionsFor(server, uri, diagnostics, ["quickfix"]));
    expect(existsSync(marker), "the server ran write_file").toBe(false);
    expect(actions).toEqual([]);
    // The danger is real: with the import, compiling writes the file.
    await compileAll([`import Stdio;\n${source}`]);
    expect(existsSync(marker), "pike no longer evaluates the call").toBe(true);
    rmSync(dirname(marker), { recursive: true });
  });

  test("a diagnostic of an older text offers no fix", async () => {
    const { diagnostic } = seen.get("a misspelt local")!;
    const uri = "file:///test/quickfix-stale.pike";
    await live.open(uri, lines("int main() {", "  int count = 1;", "  return count;", "}"));
    expect(fixes(await codeActionsFor(server, uri, [diagnostic], ["quickfix"]))).toEqual([]);
  });
});

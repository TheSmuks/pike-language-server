/**
 * textDocument/codeAction through the server: the shape of the answer, and the
 * kinds it is filtered by. What each quick fix does to a real compiler message
 * is in quickFixes.test.ts.
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import type { CodeAction, Diagnostic } from "vscode-languageserver/node";
import { createTestServer, type TestServer } from "./helpers";
import { codeActionsFor, fixes, LiveDiagnostics } from "../helpers/liveQuickFixes";
import { pikeAvailable } from "../helpers/pikeAvailable";

let server: TestServer;
let live: LiveDiagnostics;

beforeAll(async () => {
  server = await createTestServer();
  live = new LiveDiagnostics(server);
});

afterAll(async () => {
  await server.teardown();
});

describe.skipIf(!pikeAvailable)("US-018: textDocument/codeAction", () => {
  async function actionsOn(
    name: string, src: string, change: (d: Diagnostic) => Diagnostic = d => d,
  ): Promise<{ uri: string; diagnostics: Diagnostic[]; actions: CodeAction[] }> {
    const uri = `file:///test/codeaction-${name}.pike`;
    const diagnostics = (await live.open(uri, src)).map(change);
    return { uri, diagnostics, actions: await codeActionsFor(server, uri, diagnostics) };
  }

  const UNUSED = "int main() {\n  int unused;\n  return 0;\n}";

  test("an unfiltered request yields the quick fix and its source.fixAll companion", async () => {
    const { uri, diagnostics, actions } = await actionsOn("unused", UNUSED);
    const wholeLine = [{
      range: { start: { line: 1, character: 0 }, end: { line: 2, character: 0 } }, newText: "",
    }];
    expect(fixes(actions)).toEqual([
      { title: "Remove unused variable", kind: "quickfix", diagnostics, edit: { changes: { [uri]: wholeLine } } },
      { title: "Fix all auto-fixable issues", kind: "source.fixAll", edit: { changes: { [uri]: wholeLine } } },
    ]);
  });

  test("a message without a fix can only be suppressed", async () => {
    const { diagnostics, actions } = await actionsOn("nofix", 'int main() {\n  return "a";\n}');
    expect(diagnostics.length).toBeGreaterThan(0);
    // The message stands on the returned value, which "Extract to variable" takes.
    expect(actions.filter(({ kind }) => !kind?.startsWith("refactor")).map(({ title }) => title))
      .toEqual(["Suppress wrong-return-type for this line", "Suppress wrong-return-type in this file"]);
  });

  test("a clean file offers nothing", async () => {
    const { actions } = await actionsOn("used", "int main() {\n  int x = 42;\n  return x;\n}");
    expect(actions).toEqual([]);
  });

  test("a declaration that shares its line leaves the rest of it", async () => {
    const { uri, actions } = await actionsOn("lastline", "int main() { return 0; }\nvoid f() {\n  int unused; }");
    expect(actions[0].edit?.changes?.[uri]).toEqual([
      { range: { start: { line: 2, character: 2 }, end: { line: 2, character: 14 } }, newText: "" },
    ]);
  });

  test("ignores diagnostics from other sources", async () => {
    const { diagnostics, actions } = await actionsOn("other-source", UNUSED, d => ({ ...d, source: "tree-sitter" }));
    expect(diagnostics.length).toBe(1);
    expect(actions).toEqual([]);
  });
});

/**
 * Kinds are hierarchical: a request for `refactor` includes
 * `refactor.extract.variable` (LSP 3.17, CodeActionKind). Each case asks the
 * server for one kind and compares the kinds of everything that came back.
 */
describe("context.only is matched hierarchically (#278)", () => {
  const src = [
    "import Stdio;",
    "import Array;",
    "class Dog {",
    "  int age;",
    "  //!!",
    "  int older(int by) { return age + by; }",
    "}",
    "int main() {",
    "  int total = 1 + 2 * 3;",
    "  return total;",
    "}",
  ].join("\n");
  const EXPRESSION = { start: { line: 8, character: 14 }, end: { line: 8, character: 23 } };
  const MEMBER = { start: { line: 3, character: 6 }, end: { line: 3, character: 6 } };
  const AUTODOC = { start: { line: 4, character: 4 }, end: { line: 4, character: 4 } };

  async function kinds(range: object, only?: string[]): Promise<string[]> {
    const uri = server.openDoc("file:///test/codeaction-kinds.pike", src);
    const result = await server.client.sendRequest("textDocument/codeAction", {
      textDocument: { uri }, range, context: { diagnostics: [], only },
    }) as CodeAction[];
    return [...new Set(result.map((a) => a.kind ?? ""))].sort();
  }

  test("a parent kind returns the actions below it", async () => {
    expect(await kinds(EXPRESSION, ["refactor"])).toEqual(["refactor.extract.variable"]);
    expect(await kinds(EXPRESSION, ["refactor.extract"])).toEqual(["refactor.extract.variable"]);
    expect(await kinds(EXPRESSION, ["source"])).toEqual(["source.organizeImports"]);
  });

  test("the advertised kind itself returns the action", async () => {
    expect(await kinds(EXPRESSION, ["refactor.extract.variable"])).toEqual(["refactor.extract.variable"]);
  });

  test("no filter and the empty kind return everything", async () => {
    const all = ["refactor.extract.variable", "source.organizeImports"];
    expect(await kinds(EXPRESSION)).toEqual(all);
    expect(await kinds(EXPRESSION, [""])).toEqual(all);
  });

  test("a child kind or a longer word does not return its parent's actions", async () => {
    expect(await kinds(EXPRESSION, ["refactor.extract.variable.typed"])).toEqual([]);
    expect(await kinds(EXPRESSION, ["refactor.ext"])).toEqual([]);
    expect(await kinds(EXPRESSION, ["sourcery"])).toEqual([]);
  });

  test("getter/setter and AutoDoc actions only answer for refactor.rewrite and above", async () => {
    for (const range of [MEMBER, AUTODOC]) {
      expect(await kinds(range, ["quickfix"])).toEqual([]);
      expect(await kinds(range, ["source"])).toEqual(["source.organizeImports"]);
      expect(await kinds(range, ["refactor.extract"])).toEqual([]);
      expect(await kinds(range, ["refactor"])).toEqual(["refactor.rewrite"]);
      expect(await kinds(range, ["refactor.rewrite"])).toEqual(["refactor.rewrite"]);
    }
  });
});

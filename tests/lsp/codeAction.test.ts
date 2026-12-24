/**
 * Code action tests (US-018).
 *
 * Tests textDocument/codeAction via LSP protocol.
 * Verifies remove-unused-variable action for Pike compiler warnings.
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { createTestServer, type TestServer } from "./helpers";

interface CodeActionResult {
  title: string;
  kind: string;
  edit?: {
    changes?: Record<string, Array<{
      range: {
        start: { line: number; character: number };
        end: { line: number; character: number };
      };
      newText: string;
    }>>;
  };
  diagnostics?: Array<{
    range: {
      start: { line: number; character: number };
      end: { line: number; character: number };
    };
    message: string;
    source?: string;
  }>;
}

let server: TestServer;

beforeAll(async () => {
  server = await createTestServer();
});

afterAll(async () => {
  await server.teardown();
});

describe("US-018: textDocument/codeAction", () => {
  test("provides remove-unused-variable action for unused local", async () => {
    const src = [
      "int main() {",
      "  int unused = 42;",
      "  return 0;",
      "}",
    ].join("\n");
    const uri = server.openDoc("file:///test/codeaction-unused.pike", src);

    // Simulate diagnostic from Pike compiler
    const result = await server.client.sendRequest(
      "textDocument/codeAction",
      {
        textDocument: { uri },
        range: {
          start: { line: 1, character: 6 },
          end: { line: 1, character: 12 },
        },
        context: {
          diagnostics: [
            {
              range: {
                start: { line: 1, character: 0 },
                end: { line: 1, character: 0 },
              },
              message: "Unused local variable 'unused'",
              source: "pike",
              severity: 2,
            },
          ],
        },
      },
    ) as CodeActionResult[] | null;

    expect(result).not.toBeNull();
    // An unfiltered request yields the individual quick-fix plus the
    // source.fixAll companion that applies every auto-fixable diagnostic.
    expect(result!.map((a) => a.kind)).toEqual(["quickfix", "source.fixAll"]);

    const action = result![0];
    expect(action.title).toBe("Remove unused variable");
    expect(action.kind).toBe("quickfix");
    expect(action.edit).toBeDefined();
    expect(action.edit!.changes).toBeDefined();

    const edits = action.edit!.changes![uri];
    expect(edits).toBeDefined();
    expect(edits.length).toBe(1);

    // Edit should delete line 1 (the unused variable declaration)
    const edit = edits[0];
    expect(edit.newText).toBe("");
    expect(edit.range.start.line).toBe(1);
    expect(edit.range.start.character).toBe(0);
    expect(edit.range.end.line).toBe(2);
    expect(edit.range.end.character).toBe(0);
  });

  test("returns empty array when no diagnostics match", async () => {
    const src = [
      "int main() {",
      "  int x = 42;",
      "  return x;",
      "}",
    ].join("\n");
    const uri = server.openDoc("file:///test/codeaction-used.pike", src);

    const result = await server.client.sendRequest(
      "textDocument/codeAction",
      {
        textDocument: { uri },
        range: {
          start: { line: 0, character: 0 },
          end: { line: 0, character: 0 },
        },
        context: {
          diagnostics: [
            {
              range: {
                start: { line: 0, character: 0 },
                end: { line: 0, character: 0 },
              },
              message: "Some other warning",
              source: "pike",
              severity: 2,
            },
          ],
        },
      },
    ) as CodeActionResult[] | null;

    expect(result).not.toBeNull();
    expect(result!.length).toBe(0);
  });

  test("returns empty for used variable with unused diagnostic (no false positives)", async () => {
    const src = [
      "int main() {",
      "  int used = 42;",
      "  return used;",
      "}",
    ].join("\n");
    const uri = server.openDoc("file:///test/codeaction-nofix.pike", src);

    // Even if someone requests code actions, but the diagnostic
    // is NOT "Unused local variable", no action should appear.
    const result = await server.client.sendRequest(
      "textDocument/codeAction",
      {
        textDocument: { uri },
        range: {
          start: { line: 1, character: 0 },
          end: { line: 1, character: 0 },
        },
        context: {
          diagnostics: [
            {
              range: {
                start: { line: 1, character: 0 },
                end: { line: 1, character: 0 },
              },
              message: "Bad assignment",
              source: "pike",
              severity: 1,
            },
          ],
        },
      },
    ) as CodeActionResult[] | null;

    expect(result).not.toBeNull();
    expect(result!.length).toBe(0);
  });

  test("removes last line correctly", async () => {
    const src = [
      "int main() {",
      "  return 0;",
      "  int unused = 1;",
    ].join("\n");
    const uri = server.openDoc("file:///test/codeaction-lastline.pike", src);

    const result = await server.client.sendRequest(
      "textDocument/codeAction",
      {
        textDocument: { uri },
        range: {
          start: { line: 2, character: 0 },
          end: { line: 2, character: 0 },
        },
        context: {
          diagnostics: [
            {
              range: {
                start: { line: 2, character: 0 },
                end: { line: 2, character: 0 },
              },
              message: "Unused local variable 'unused'",
              source: "pike",
              severity: 2,
            },
          ],
        },
      },
    ) as CodeActionResult[] | null;

    expect(result).not.toBeNull();
    expect(result!.map((a) => a.kind)).toEqual(["quickfix", "source.fixAll"]);

    const edits = result![0].edit!.changes![uri];
    expect(edits.length).toBe(1);

    // Last line: edit should delete from previous line's end to this line's end
    const edit = edits[0];
    expect(edit.newText).toBe("");
    expect(edit.range.start.line).toBe(1);
    expect(edit.range.end.line).toBe(2);
  });

  test("ignores diagnostics from other sources", async () => {
    const src = [
      "int main() {",
      "  int unused = 42;",
      "  return 0;",
      "}",
    ].join("\n");
    const uri = server.openDoc("file:///test/codeaction-other-source.pike", src);

    // Diagnostic from a different source (e.g., tree-sitter parse)
    const result = await server.client.sendRequest(
      "textDocument/codeAction",
      {
        textDocument: { uri },
        range: {
          start: { line: 1, character: 0 },
          end: { line: 1, character: 0 },
        },
        context: {
          diagnostics: [
            {
              range: {
                start: { line: 1, character: 0 },
                end: { line: 1, character: 0 },
              },
              message: "Unused local variable 'unused'",
              source: "tree-sitter",
              severity: 2,
            },
          ],
        },
      },
    ) as CodeActionResult[] | null;

    expect(result).not.toBeNull();
    expect(result!.length).toBe(0);
  });

  test("provides 'add import' for undefined identifier matching stdlib module", async () => {
    const src = [
      "int main() {",
      "  Stdio.File f = Stdio.STDOUT;",
      "  return 0;",
      "}",
    ].join("\n");
    const uri = server.openDoc("file:///test/codeaction-import.pike", src);

    const result = await server.client.sendRequest(
      "textDocument/codeAction",
      {
        textDocument: { uri },
        range: {
          start: { line: 1, character: 2 },
          end: { line: 1, character: 6 },
        },
        context: {
          diagnostics: [
            {
              range: {
                start: { line: 1, character: 2 },
                end: { line: 1, character: 6 },
              },
              message: "Undefined identifier 'Stdio'",
              source: "pike",
              severity: 1,
            },
          ],
        },
      },
    ) as CodeActionResult[] | null;

    // Should produce two actions: remove-unused and add-import
    expect(result).not.toBeNull();
    const importAction = result!.find(a => a.title.startsWith("Add import"));
    expect(importAction).toBeDefined();
    expect(importAction!.title).toBe("Add import Stdio");

    const edits = importAction!.edit!.changes![uri];
    expect(edits).toBeDefined();
    expect(edits.length).toBe(1);

    const edit = edits[0];
    expect(edit.newText).toBe("import Stdio;\n");
    expect(edit.range.start.line).toBe(0);
    expect(edit.range.start.character).toBe(0);
  });

  test("add import inserts after existing imports and directives", async () => {
    const src = [
      "#pike 8.1",
      "import Array;",
      "",
      "int main() {",
      "  Stdio.File f;",
      "  return 0;",
      "}",
    ].join("\n");
    const uri = server.openDoc("file:///test/codeaction-import-after.pike", src);

    const result = await server.client.sendRequest(
      "textDocument/codeAction",
      {
        textDocument: { uri },
        range: {
          start: { line: 4, character: 2 },
          end: { line: 4, character: 6 },
        },
        context: {
          diagnostics: [
            {
              range: {
                start: { line: 4, character: 2 },
                end: { line: 4, character: 6 },
              },
              message: "Undefined identifier 'Stdio'",
              source: "pike",
              severity: 1,
            },
          ],
        },
      },
    ) as CodeActionResult[] | null;

    expect(result).not.toBeNull();
    const importAction = result!.find(a => a.title.startsWith("Add import"));
    expect(importAction).toBeDefined();

    const edits = importAction!.edit!.changes![uri];
    const edit = edits[0];
    // Insert after 'import Array;' (line 1) → line 2
    expect(edit.range.start.line).toBe(2);
    expect(edit.newText).toBe("import Stdio;\n");
  });

  test("no import action for unknown identifier", async () => {
    const src = [
      "int main() {",
      "  Foobar x;",
      "  return 0;",
      "}",
    ].join("\n");
    const uri = server.openDoc("file:///test/codeaction-no-import.pike", src);

    const result = await server.client.sendRequest(
      "textDocument/codeAction",
      {
        textDocument: { uri },
        range: {
          start: { line: 1, character: 2 },
          end: { line: 1, character: 8 },
        },
        context: {
          diagnostics: [
            {
              range: {
                start: { line: 1, character: 2 },
                end: { line: 1, character: 8 },
              },
              message: "Undefined identifier 'Foobar'",
              source: "pike",
              severity: 1,
            },
          ],
        },
      },
    ) as CodeActionResult[] | null;

    expect(result).not.toBeNull();
    const importAction = result!.find(a => a.title.startsWith("Add import"));
    expect(importAction).toBeUndefined();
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
    }) as CodeActionResult[];
    return [...new Set(result.map((a) => a.kind))].sort();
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

/**
 * Real-codebase verification (US-026).
 *
 * Exercises all LSP features against corpus files to verify zero crashes.
 * This is an automated crash test — semantic correctness is verified by
 * the dedicated feature tests.
 *
 * Corpus covers: classes, functions, variables, enums, cross-file imports,
 * type errors, modifiers, autoDoc, stdlib, preprocessor.
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { createTestServer, type TestServer } from "../lsp/helpers";
import { compileAll } from "../helpers/liveQuickFixes";
import { pikeAvailable } from "../helpers/pikeAvailable";
import { readdirSync, readFileSync } from "node:fs";
import { resolve, extname } from "node:path";

const CORPUS_DIR = resolve(import.meta.dir, "..", "..", "corpus", "files");

let server: TestServer;
let corpusFiles: Array<{ uri: string; name: string; src: string }>;

beforeAll(async () => {
  server = await createTestServer();

  // Load all corpus .pike files
  const entries = readdirSync(CORPUS_DIR).filter(f => f.endsWith(".pike"));
  corpusFiles = entries.map(name => ({
    uri: `file:///corpus/${name}`,
    name,
    src: readFileSync(resolve(CORPUS_DIR, name), "utf-8"),
  }));

  // Open all files
  for (const file of corpusFiles) {
    server.openDoc(file.uri, file.src);
  }
});

afterAll(async () => {
  await server.teardown();
});

describe("US-026: Real-codebase verification", () => {
  test("documentSymbol does not crash on any corpus file", async () => {
    for (const file of corpusFiles) {
      const result = await server.client.sendRequest("textDocument/documentSymbol", {
        textDocument: { uri: file.uri },
      });
      expect(result).toBeDefined();
      expect(Array.isArray(result)).toBe(true);
    }
  });

  /** Collect all symbol names at every nesting depth. */
  function collectNames(symbols: Array<{ name: string; children?: unknown[] }>): string[] {
    const out: string[] = [];
    const stack = [...symbols];
    while (stack.length > 0) {
      const sym = stack.pop()!;
      out.push(sym.name);
      if (sym.children) {
        for (const child of sym.children as Array<{ name: string; children?: unknown[] }>) {
          stack.push(child);
        }
      }
    }
    return out;
  }

  test("documentSymbol returns specific named symbols from corpus files", async () => {
    const expectations: Array<{ file: string; names: string[] }> = [
      {
        file: "basic-types.pike",
        names: ["main", "do_nothing"],
      },
      {
        file: "class-single-inherit.pike",
        names: ["Animal", "Dog", "GuideDog", "describe", "get_name", "get_breed"],
      },
      {
        file: "enum-basic.pike",
        names: ["Color", "Status", "TokenKind", "RED", "GREEN", "BLUE", "color_name"],
      },
      {
        file: "fn-types.pike",
        names: ["add", "map_ints", "make_adder", "main"],
      },
      {
        file: "class-create.pike",
        names: ["Base", "Middle", "Leaf", "Simple", "get_id", "get_label", "info"],
      },
      {
        file: "mod-access.pike",
        names: ["Visibility", "SubVisibility", "get_secret", "test"],
      },
    ];

    for (const { file, names } of expectations) {
      const entry = corpusFiles.find(f => f.name === file);
      expect(entry, `corpus file ${file} should exist`).toBeDefined();

      const result = await server.client.sendRequest("textDocument/documentSymbol", {
        textDocument: { uri: entry!.uri },
      }) as Array<{ name: string; children?: unknown[] }>;

      const found = collectNames(result);
      for (const name of names) {
        expect(found, `${file}: expected symbol "${name}"`).toContain(name);
      }
    }
  });

  test("semanticTokens does not crash on any corpus file", async () => {
    for (const file of corpusFiles) {
      const result = await server.client.sendRequest("textDocument/semanticTokens/full", {
        textDocument: { uri: file.uri },
      });
      expect(result).toBeDefined();
      expect((result as { data: unknown[] }).data).toBeDefined();
    }
  });

  test("foldingRange does not crash on any corpus file", async () => {
    for (const file of corpusFiles) {
      const result = await server.client.sendRequest("textDocument/foldingRange", {
        textDocument: { uri: file.uri },
      });
      expect(result).toBeDefined();
    }
  });

  test("hover does not crash at various positions", async () => {
    // Test hover at a few positions in the first 5 files
    for (const file of corpusFiles.slice(0, 5)) {
      const lines = file.src.split("\n");
      for (let line = 0; line < Math.min(lines.length, 10); line++) {
        const result = await server.client.sendRequest("textDocument/hover", {
          textDocument: { uri: file.uri },
          position: { line, character: 0 },
        });
        // Result can be null (no hover info) — just must not crash
        expect(result).toBeDefined();
      }
    }
  });

  test("definition does not crash at various positions", async () => {
    for (const file of corpusFiles.slice(0, 5)) {
      const lines = file.src.split("\n");
      for (let line = 0; line < Math.min(lines.length, 5); line++) {
        const result = await server.client.sendRequest("textDocument/definition", {
          textDocument: { uri: file.uri },
          position: { line, character: 0 },
        });
        expect(result).toBeDefined();
      }
    }
  });

  test("completion does not crash at various positions", async () => {
    for (const file of corpusFiles.slice(0, 5)) {
      const lines = file.src.split("\n");
      for (let line = 0; line < Math.min(lines.length, 5); line++) {
        const result = await server.client.sendRequest("textDocument/completion", {
          textDocument: { uri: file.uri },
          position: { line, character: 0 },
          context: { triggerKind: 1 },
        });
        expect(result).toBeDefined();
      }
    }
  });

  test("documentHighlight does not crash", async () => {
    for (const file of corpusFiles.slice(0, 5)) {
      const result = await server.client.sendRequest("textDocument/documentHighlight", {
        textDocument: { uri: file.uri },
        position: { line: 0, character: 0 },
      });
      expect(result).toBeDefined();
    }
  });

  test("rename returns edits for a real identifier", async () => {
    // Use a safe file with known identifiers
    const file = corpusFiles.find(f => f.name === "basic-types.pike");
    if (!file) return;

    // Target the local `count` in `int count = 42;` — line 0 is a comment, and
    // renaming there correctly fails rather than exercising this path.
    const lines = file.src.split("\n");
    const line = lines.findIndex(l => l.includes("int count = 42;"));
    expect(line).toBeGreaterThanOrEqual(0);
    const character = lines[line].indexOf("count");

    const result = await server.client.sendRequest("textDocument/rename", {
      textDocument: { uri: file.uri },
      position: { line, character },
      newName: "renamed_var",
    }) as { changes?: Record<string, unknown[]> };

    expect(result).toBeDefined();
    expect(result.changes?.[file.uri]?.length).toBeGreaterThan(0);
  });

  test("rename at a non-renamable position fails cleanly rather than crashing", async () => {
    const file = corpusFiles.find(f => f.name === "basic-types.pike");
    if (!file) return;

    // Line 0 is a `// Corpus: ...` comment — no symbol to rename.
    const attempt = server.client.sendRequest("textDocument/rename", {
      textDocument: { uri: file.uri },
      position: { line: 0, character: 0 },
      newName: "renamed_var",
    });

    // A clean LSP error, not a crashed server: the next request still works.
    await expect(attempt).rejects.toThrow(/No renamable symbol/);
    expect(await server.client.sendRequest("textDocument/documentSymbol", {
      textDocument: { uri: file.uri },
    })).toBeDefined();
  });

  test("workspace symbol search returns results from corpus files", async () => {
    // Search for common Pike identifiers
    const queries = ["main", "create", "Class", "int"];
    let totalFound = 0;

    for (const query of queries) {
      const result = await server.client.sendRequest("workspace/symbol", {
        query,
      }) as Array<{ name: string }> | null;

      expect(result).not.toBeNull();
      totalFound += result!.length;
    }

    // Should find at least some symbols across the corpus
    expect(totalFound).toBeGreaterThan(0);
  });

  test.skipIf(!pikeAvailable)("codeAction does not crash on what pike says about the corpus", async () => {
    const messages = await compileAll(corpusFiles.map(file => file.src));
    const files = corpusFiles
      .map((file, i) => ({ ...file, messages: messages[i] }))
      .filter(file => file.messages.length > 0)
      .slice(0, 3);
    expect(files.length).toBe(3);
    for (const file of files) {
      const result = await server.client.sendRequest("textDocument/codeAction", {
        textDocument: { uri: file.uri },
        range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
        context: {
          diagnostics: file.messages.map(({ line, message, severity }) => ({
            range: { start: { line: line - 1, character: 0 }, end: { line: line - 1, character: 0 } },
            message, source: "pike", severity: severity === "error" ? 1 : 2,
          })),
        },
      });
      expect(Array.isArray(result)).toBe(true);
    }
  });
});

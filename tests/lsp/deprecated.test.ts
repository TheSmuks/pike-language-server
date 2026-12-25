/**
 * Deprecated things look deprecated everywhere (#286).
 *
 * The fixture marks each use: ‹› where `pike` warns, «» where only the server
 * knows. A separate `pike` process decides which lines have a warning; pike
 * gives no columns and no names, so the marks inside a line were checked by eye.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { CompletionItemTag, DiagnosticSeverity, DiagnosticTag, SymbolTag } from "vscode-languageserver/node";
import type { CompletionItem, Diagnostic, DocumentSymbol, SymbolInformation } from "vscode-languageserver/node";
import { TOKEN_MODIFIERS } from "../../server/src/features/semanticTokens";
import { SymbolIndex } from "../../server/src/features/symbolIndex";
import { manifestSymbolsFrom } from "../../server/src/features/cacheManifest";
import { compileAll, LiveDiagnostics } from "../helpers/liveQuickFixes";
import { pikeAvailable } from "../helpers/pikeAvailable";
import { createTestServer, type TestServer } from "./helpers";

const MARKED = readFileSync(join(import.meta.dir, "../fixtures/deprecated-uses.pike.txt"), "utf8");
const SOURCE = MARKED.replace(/[‹›«»]/g, "");
const isDeprecation = ({ code }: Diagnostic): boolean => code === "deprecated";

/** The source with the diagnostics drawn into it. */
function drawn(source: string, diagnostics: Diagnostic[]): string {
  const lines = source.split("\n");
  const places = diagnostics.filter(isDeprecation).sort((a, b) => b.range.start.character - a.range.start.character);
  for (const { range: { start, end }, severity } of places) {
    const [open, close] = severity === DiagnosticSeverity.Warning ? "‹›" : "«»";
    const text = lines[start.line];
    lines[start.line] = text.slice(0, start.character) + open + text.slice(start.character, end.character) + close + text.slice(end.character);
  }
  return lines.join("\n");
}

describe.skipIf(!pikeAvailable)("deprecated names", () => {
  let server: TestServer;
  let live: LiveDiagnostics;
  let root: string;
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "deprecated-"));
    server = await createTestServer({
      rootUri: pathToFileURL(root).href, completionTags: true,
      publishDiagnostics: { relatedInformation: true }, initializationOptions: { diagnosticDebounceMs: 1 },
    });
    live = new LiveDiagnostics(server, isDeprecation);
  });
  afterAll(async () => {
    await server.teardown();
    rmSync(root, { recursive: true, force: true });
  });

  test("each use is marked on its name, as a warning where pike warns", async () => {
    const [said] = await compileAll([SOURCE]);
    const warned = [...new Set(said.filter(({ message }) => / deprecated /.test(message)).map(({ line }) => line))].sort((a, b) => a - b);
    const marked = MARKED.split("\n").flatMap((line, i) => line.includes("‹") ? [i + 1] : []);
    expect(warned).toEqual(marked);
    expect(warned.length).toBeGreaterThan(10);

    const published = await live.open("file:///deprecated/uses.pike", SOURCE);
    expect(drawn(SOURCE, published)).toBe(MARKED);
    for (const { tags } of published) expect(tags).toEqual([DiagnosticTag.Deprecated]);
  });

  test("a warning names the symbol and keeps pike's words", async () => {
    const source = "__deprecated__ int old() { return 1; }\nint main() { return old() + old(); }\n";
    const published = await live.open("file:///deprecated/words.pike", source);
    expect(published.map(({ message }) => message)).toEqual(["old is deprecated.", "old is deprecated."]);
    const [said] = await compileAll([source]);
    const words = published.flatMap(({ relatedInformation = [] }) => relatedInformation.map(({ message }) => message));
    expect(words).toEqual([...new Set(said.map(({ message }) => message.trim()))]);
  });

  test("names that come from another file", async () => {
    writeFileSync(join(root, "base.pike"), "__deprecated__ int old() { return 1; }\n//! @deprecated\nint documented() { return 1; }\nint kept() { return 1; }\nclass Box { __deprecated__ int size() { return 1; } }\n");
    writeFileSync(join(root, "head.h"), "__deprecated__ int from_head() { return 1; }\n");
    const marked = 'inherit "base.pike";\n#include "head.h"\nint a() { return ‹old›() + kept(); }\nint b() { return «documented»(); }\nint c() { return ‹from_head›(); }\nint d(Box box) { return box->‹size›() + kept(); }\n';
    const source = marked.replace(/[‹›«»]/g, "");
    const uri = pathToFileURL(join(root, "user.pike")).href;
    writeFileSync(join(root, "user.pike"), source);
    await live.open(uri, source);
    // base.pike is read after the file is opened, and the names are marked then.
    expect(await live.until(uri, found => drawn(source, found) === marked)).toHaveLength(4);
  });

  test("a deprecated member that only pike knows", async () => {
    // SSL.Context()->rsa is deprecated in Pike's library; the server does not follow the call.
    const source = "int main() {\n  return sizeof(indices(SSL.Context()->rsa));\n}\n";
    const [said] = await compileAll([source]);
    expect(said.map(({ line, message }) => [line, /deprecated/.test(message)])).toContainEqual([2, true]);
    const published = await live.open("file:///deprecated/member.pike", source);
    expect(drawn(source, published)).toBe(source.replace("->rsa", "->‹rsa›"));
    expect(published[0].tags).toEqual([DiagnosticTag.Deprecated]);
  });

  /** The declarations of SOURCE with the modifier or an `@deprecated` directly above. */
  const DECLARED = ["count", "documented", "fact", "hidden", "old", "spare", "started", "total"];

  test("the outline and the workspace symbols", async () => {
    const uri = server.openDoc("file:///deprecated/outline.pike", SOURCE);
    const flat = (symbols: DocumentSymbol[]): DocumentSymbol[] => symbols.flatMap(symbol => [symbol, ...flat(symbol.children ?? [])]);
    const outline = flat(await server.client.sendRequest("textDocument/documentSymbol", { textDocument: { uri } }));
    const isTagged = ({ tags }: { tags?: SymbolTag[] }): boolean => tags?.includes(SymbolTag.Deprecated) ?? false;
    const names = (symbols: { name: string }[]): string[] => [...new Set(symbols.map(({ name }) => name))].sort();
    // `create` of Made has the modifier too.
    expect(names(outline.filter(isTagged))).toEqual([...DECLARED, "create"].sort());
    expect(names(outline.filter(symbol => !isTagged(symbol)))).toEqual(["Box", "Made", "keep", "main", "not_documented", "same"].sort());

    const found: SymbolInformation[] = await server.client.sendRequest("workspace/symbol", { query: "" });
    const here = found.filter(({ location }) => location.uri === uri);
    expect(names(here.filter(isTagged))).toEqual([...DECLARED, "create"].sort());

    // The index of files that are not loaded keeps it too.
    const table = (await server.server.context.index.getOrIndexSymbolTable(uri))!;
    const resident = new SymbolIndex([{ uri, version: 1, contentHash: "", dependencies: [], symbols: manifestSymbolsFrom(table.declarations, table.scopes) }]);
    expect(names(resident.search("").filter(({ deprecated }) => deprecated))).toEqual([...DECLARED, "create"].sort());
  });

  test("semantic tokens of a use and of a declaration", async () => {
    const uri = server.openDoc("file:///deprecated/tokens.pike", "__deprecated__ int old() { return 1; }\nint kept() { return old(); }\n");
    const { data } = await server.client.sendRequest("textDocument/semanticTokens/full", { textDocument: { uri } }) as { data: number[] };
    const bit = 1 << TOKEN_MODIFIERS.indexOf("deprecated");
    const tokens = Array.from({ length: data.length / 5 }, (_, i) => data.slice(i * 5, i * 5 + 5));
    // old, kept, old
    expect(tokens.map(([, , , , modifiers]) => (modifiers & bit) !== 0)).toEqual([true, false, true]);
  });

  /** The completion items after `text`, by name. */
  async function complete(on: TestServer, name: string, text: string): Promise<Map<string, CompletionItem>> {
    const uri = on.openDoc(`file:///deprecated/${name}.pike`, text);
    const lines = text.split("\n");
    const { items } = await on.client.sendRequest("textDocument/completion", {
      textDocument: { uri }, position: { line: lines.length - 1, character: lines.at(-1)!.length },
    }) as { items: CompletionItem[] };
    return new Map(items.map(item => [item.label, item]));
  }
  const OWN = "__deprecated__ int old_one() { return 1; }\n//! @deprecated\nint old_two() { return 1; }\nint old_not() { return 1; }\nint main() { return old_";
  const LIBRARY = "int main() { Protocols.HTTP.";

  test("completion, for a client that reads tags", async () => {
    const own = await complete(server, "own", OWN);
    const library = await complete(server, "library", LIBRARY);
    for (const item of [own.get("old_one"), own.get("old_two"), library.get("unentity")]) {
      expect(item?.tags).toEqual([CompletionItemTag.Deprecated]);
      expect(item?.deprecated).toBeUndefined();
    }
    for (const item of [own.get("old_not"), library.get("get_url")]) {
      expect(item).toBeDefined();
      expect(item?.tags).toBeUndefined();
    }
  });

  test("completion, for a client that does not", async () => {
    const plain = await createTestServer();
    try {
      const own = await complete(plain, "own", OWN);
      const library = await complete(plain, "library", LIBRARY);
      for (const item of [own.get("old_one"), own.get("old_two"), library.get("unentity")]) {
        expect(item?.deprecated).toBe(true);
        expect(item?.tags).toBeUndefined();
      }
      expect(own.get("old_not")?.deprecated).toBeUndefined();
    } finally {
      await plain.teardown();
    }
  });
});

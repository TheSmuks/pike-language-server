/**
 * One file must not take the parser from the others (ADR 0069).
 *
 * Goal: a text that costs too much, or that is nested deeper than tree-sitter's
 * stack, is refused with a reason that the user sees, and every other text is
 * parsed as before. Method: the texts are parsed here, and one of them in a
 * whole server that is asked about another file afterwards. Before, `#define`
 * lines in a row or calls inside each other ended in "memory access out of
 * bounds", and from then on no file had a tree.
 */

import { beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Parser } from "web-tree-sitter";
import { initParser, parse, UnreadableText } from "../../server/src/parser";
import { createTestServer } from "./helpers";
import { renamingEditor } from "../helpers/fileRename";
import { startStdioServer, type Message } from "../helpers/stdioClient";

beforeAll(() => initParser());

function refusalOf(source: string, uri: string): UnreadableText {
  try {
    parse(source, uri);
  } catch (error) {
    if (error instanceof UnreadableText) return error;
    throw error;
  }
  throw new Error("The text was not refused");
}

/** How often tree-sitter parses a text that begins with this while `work` runs. */
async function parsesDuring(work: () => Promise<unknown>, beginning = ""): Promise<number> {
  const { parse: original } = Parser.prototype;
  let parses = 0;
  Parser.prototype.parse = function (...args) {
    const text = typeof args[0] === "string" ? args[0] : args[0](0, { row: 0, column: 0 });
    if (text?.startsWith(beginning)) parses++;
    return original.apply(this, args);
  };
  try {
    await work();
  } finally {
    Parser.prototype.parse = original;
  }
  return parses;
}

/** Statements of this shape cost the square of their length. */
const chain = (calls: number): string => `class Dog { int bark() { return 1; } }\nvoid f(object x) {\n  x = Dog();\n  x${'\n    ->then(m, "i")'.repeat(calls)}\n    ->then(x->\n}\n`;

describe("a text that costs too much", () => {
  test.each([
    ["comments without an end", "/* a ".repeat(12_000), "has no end"],
    ["quotes and comments without an end", '"/*'.repeat(20_000), "has no end"],
    ["includes without an end", "#include <\n".repeat(6_000), "has no end"],
    ["a chain of calls", chain(6_000), "too long"],
  ])("%s", async (what, source, reason) => {
    const uri = `file:///${what}.pike`;
    const first = refusalOf(source, uri);
    expect(first.message).toContain(reason);
    // The same text costs nothing the second time.
    expect(await parsesDuring(async () => { expect(refusalOf(source, uri)).toBe(first); })).toBe(0);
    // The parser is ready for the next text of the file, and has kept nothing of this one.
    expect(parse("int a;\n", uri).rootNode.toString()).toBe(parse("int a;\n", "file:///other.pike").rootNode.toString());
  }, 60_000);

  test("is not a long table, or a long comment at the top of real code", () => {
    parse(`array t = ({ ${"1, ".repeat(20_000)} });\n`).delete();
    parse(`/*\n${'  dir("a/*"); // all\n'.repeat(20_000)}`).delete();
  }, 60_000);
});

describe("a text that is nested too deeply", () => {
  const DEEP = `int age = 1;\n${"write(".repeat(40_000)}`;
  const URI = "file:///work/deep.pike";
  const OTHER = "file:///work/other.pike";

  test("says so, and the other files keep their answers", async () => {
    const server = await startStdioServer({ initialize: { initializationOptions: { trust: "syntaxOnly" } } });
    const hoverIn = (uri: string) => server.client.sendRequest("textDocument/hover", { textDocument: { uri }, position: { line: 0, character: 5 } });
    const problems = ({ method, params }: Message): boolean => method === "textDocument/publishDiagnostics" && params.uri === URI;
    try {
      server.open(OTHER, "int legs = 4;\n");
      server.open(URI, DEEP);
      const { params } = await server.message(message => problems(message) && message.params.diagnostics.length > 0);
      expect(params.diagnostics).toEqual([expect.objectContaining({ code: "file-not-parsed", message: expect.stringContaining("nested too deeply") })]);
      expect(JSON.stringify(await hoverIn(OTHER))).toContain("legs");
      // What an editor asks for by itself has no answer. What the user asks for says why.
      expect(await hoverIn(URI)).toBeNull();
      const renamed = server.client.sendRequest("textDocument/rename", { textDocument: { uri: URI }, position: { line: 0, character: 5 }, newName: "years" });
      await expect(renamed).rejects.toThrow("nested too deeply");

      server.notifications.length = 0;
      void server.client.sendNotification("textDocument/didChange", { textDocument: { uri: URI, version: 2 }, contentChanges: [{ text: "int age = 1;\n" }] });
      expect((await server.message(problems)).params.diagnostics).toEqual([]);
      expect(JSON.stringify(await hoverIn(URI))).toContain("age");
    } finally {
      await server.stop();
    }
  }, 60_000);

  test("lets no rename leave out what it uses", async () => {
    const root = mkdtempSync(join(tmpdir(), "parser-fails-"));
    writeFileSync(join(root, "deep.pike"), `inherit "dog.pike";\nint f() { return bark(); }\n${"write(".repeat(40_000)}`);
    writeFileSync(join(root, "dog.pike"), "int bark() { return 1; }\nint tail;\n");
    const uri = pathToFileURL(join(root, "dog.pike")).href;
    const server = await startStdioServer({ initialize: { rootUri: pathToFileURL(root).href, initializationOptions: { trust: "syntaxOnly" } } });
    const rename = (line: number) => server.client.sendRequest("textDocument/rename", { textDocument: { uri }, position: { line, character: 5 }, newName: "howl" });
    try {
      server.open(uri, "int bark() { return 1; }\nint tail;\n");
      await expect(rename(0)).rejects.toThrow('deep.pike" has the name "bark"');
      expect(await rename(1)).toHaveProperty("changes");
    } finally {
      await server.stop();
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
});

/** Lets each parse take this much more time, by the clock and by the CPU. */
async function withParsesOf(ms: number, work: () => Promise<void>): Promise<void> {
  const { parse } = Parser.prototype;
  const { now } = performance;
  const { cpuUsage } = process;
  let added = 0;
  Parser.prototype.parse = function (...args) {
    const tree = parse.apply(this, args);
    added += ms;
    return tree;
  };
  performance.now = () => now.call(performance) + added;
  process.cpuUsage = Object.assign((before?: NodeJS.CpuUsage) => {
    const { user, system } = cpuUsage.call(process, before);
    return { user: user + added * 1000, system };
  }, cpuUsage);
  try {
    await work();
  } finally {
    Parser.prototype.parse = parse;
    performance.now = now;
    process.cpuUsage = cpuUsage;
  }
}

test("completion parses no second time what was slow to parse", async () => {
  const server = await createTestServer({ initializationOptions: { trust: "syntaxOnly" } });
  try {
    const text = chain(10);
    const before = text.slice(0, text.indexOf("x->\n") + 3).split("\n");
    const position = { line: before.length - 1, character: before[before.length - 1].length };
    const parsesOf = async (name: string): Promise<number> => {
      const uri = server.openDoc(`file:///work/${name}.pike`, text);
      await server.client.sendRequest("textDocument/hover", { textDocument: { uri }, position });
      return await parsesDuring(() => server.client.sendRequest("textDocument/completion", { textDocument: { uri }, position }), "class Dog");
    };
    // A finished copy of the text. The word before the caret is parsed, too, but only by the first who asks.
    expect(await parsesOf("quick")).toBe(1);
    // The text has 500 ms and a bit.
    await withParsesOf(400, async () => { expect(await parsesOf("slow")).toBe(0); });
  } finally {
    await server.teardown();
  }
}, 60_000);

test("a tree still has its text after it was read a thousand times", () => {
  // The tree reads the text where the parser did, whose reading has a limit.
  const text = `string word = "${"a".repeat(8_000)}";\n`;
  const { rootNode } = parse(text);
  for (let reading = 0; reading < 1_000; reading++) void rootNode.text;
  expect(rootNode.text).toBe(text);
});

test("the rename of a file says that a file which cannot be read names it too", async () => {
  const editor = await renamingEditor({
    "Zoo.pmod/Lab.pike": "int age = 4;\n",
    "main.pike": "int main() { return Zoo.Lab()->age; }\n",
    "worst.pike": `Zoo.Lab first;\n${'"/*'.repeat(20_000)}\n`,
  });
  try {
    editor.open("main.pike");
    expect(await editor.ask(["Zoo.pmod/Lab.pike", "Zoo.pmod/Lynx.pike"])).toEqual({ "main.pike": ["int main() { return Zoo.Lynx()->age; }"] });
    expect(editor.messages.join()).toMatch(/worst\.pike.* spells "Lab" in code that could not be read/);
  } finally {
    await editor.stop();
  }
}, 30_000);

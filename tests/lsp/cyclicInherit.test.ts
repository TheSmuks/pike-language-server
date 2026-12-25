/**
 * Classes that inherit themselves, directly or in a circle, do not hang the server.
 *
 * Pike 8.0.1116 rejects every shape here ("Cannot inherit program in pass 1
 * which is only a placeholder. (You probably have a cyclic symbol dependency
 * that the compiler cannot handle.)"), but a file that does not compile is what
 * an editor holds most of the time. Pike's own lib/7.6 has the first shape in
 * Parser.pmod/XML.pmod, and compiles it, because there the name leads to the
 * class of a newer version.
 *
 * Wiring copied the inherited class into the table, found the same `inherit` in
 * the copy, copied it again, and never ended. Once that loop runs, nothing in
 * the server does: no timer, no SIGTERM. So the server is a process of its own,
 * each request has a deadline, and SIGKILL ends it whatever state it is in.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createClient, type StdioClient } from "../../tools/lsp-audit/lsp-stdio.mjs";

const MAIN = resolve(import.meta.dir, "..", "..", "server", "src", "main.ts");
const ANSWER_MS_MAX = 10_000;
let server: ChildProcess;
let client: StdioClient;
let root: string;
/** What the server logged as an error: a build that failed answers from an empty table. */
let errors: string[];

async function start(files: Record<string, string>): Promise<void> {
  root = realpathSync(mkdtempSync(join(tmpdir(), "cyclic-inherit-")));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  server = spawn(process.execPath, [MAIN, "--stdio"], { env: process.env, stdio: ["pipe", "pipe", "ignore"] });
  errors = [];
  client = createClient(server, {
    timeoutMs: ANSWER_MS_MAX,
    onNotification: ({ method, params }) => {
      if (method === "pike/log" && params.level === "ERROR") errors.push(params.lines.join("\n"));
    },
  });
  // Without the compiler: what Pike says about these programs is logged as an error too, some seconds later.
  await client.request("initialize", {
    processId: process.pid, rootUri: pathToFileURL(root).href, capabilities: {}, initializationOptions: { trust: "syntaxOnly" },
  });
  client.notify("initialized", {});
}

afterEach(async () => {
  const ended = once(server, "exit");
  server.kill("SIGKILL");
  await ended;
  rmSync(root, { recursive: true, force: true });
});

const uriOf = (name: string): string => pathToFileURL(join(root, name)).href;

function open(name: string, text: string): void {
  client.notify("textDocument/didOpen", { textDocument: { uri: uriOf(name), languageId: "pike", version: 1, text } });
}

/** The names in the outline, once the server has asked what the first class inherits. */
async function outlineOf(name: string): Promise<string[]> {
  const textDocument = { uri: uriOf(name) };
  await client.request("textDocument/hover", { textDocument, position: { line: 0, character: 6 } });
  const symbols: Array<{ name: string }> = await client.request("textDocument/documentSymbol", { textDocument });
  return symbols.map(symbol => symbol.name);
}

interface Shape { title: string; files: Record<string, string>; classes: Record<string, string[]> }

const SHAPES: Shape[] = [
  {
    title: "a class that inherits itself through its module",
    files: { "Lib.pmod/Tree.pmod": "inherit Lib;\n", "Lib.pmod/module.pmod": "class Simple { inherit Lib.Simple; }\n" },
    classes: { "Lib.pmod/module.pmod": ["Simple"] },
  },
  {
    title: "two modules whose classes inherit each other",
    files: {
      "A.pmod/module.pmod": "class X { inherit B.X; int in_a; }\n",
      "B.pmod/module.pmod": "class X { inherit A.X; int in_b; }\n",
    },
    classes: { "A.pmod/module.pmod": ["X"], "B.pmod/module.pmod": ["X"] },
  },
  {
    title: "a circle of three modules",
    files: {
      "A.pmod/module.pmod": "class X { inherit B.X; int in_a; }\n",
      "B.pmod/module.pmod": "class X { inherit C.X; int in_b; }\n",
      "C.pmod/module.pmod": "class X { inherit A.X; int in_c; }\n",
    },
    classes: { "A.pmod/module.pmod": ["X"], "B.pmod/module.pmod": ["X"], "C.pmod/module.pmod": ["X"] },
  },
  {
    // Meant as `inherit middle::Item;`, which Pike compiles.
    title: "a class that overrides an inherited one, and inherits by its own name",
    files: {
      "base.pike": "class Item { int in_base; }\n",
      "middle.pike": "inherit \"base\";\nclass Item { inherit Item; int in_middle; }\n",
      "end.pike": "inherit \"middle\";\nclass Item { inherit Item; int in_end; }\n",
    },
    classes: { "base.pike": ["Item"], "middle.pike": ["Item"], "end.pike": ["Item"] },
  },
  {
    title: "two classes of one file that inherit each other, and a name neither has",
    files: { "pair.pike": "class One { inherit Two; int own() { return in_neither; } }\nclass Two { inherit One; }\n" },
    classes: { "pair.pike": ["One", "Two"] },
  },
  {
    title: "two classes of one file that inherit each other, and a third file that inherits one",
    files: {
      "Pair.pmod": "class One { inherit Two; int in_one; }\nclass Two { inherit One; int in_two; }\n",
      "user.pike": "class User { inherit Pair.One; int own() { return in_neither; } }\n",
    },
    classes: { "Pair.pmod": ["One", "Two"], "user.pike": ["User"] },
  },
];

describe("classes that inherit in a circle", () => {
  for (const { title, files, classes } of SHAPES) {
    test(title, async () => {
      await start(files);
      for (const [name, text] of Object.entries(files)) {
        open(name, text);
        await outlineOf(name);
        client.notify("textDocument/didClose", { textDocument: { uri: uriOf(name) } });
      }
      for (const [name, text] of Object.entries(files)) {
        open(name, text);
        await outlineOf(name);
      }
      // Now every file finds the tables of the others.
      for (const [name, text] of Object.entries(files)) {
        client.notify("textDocument/didChange", {
          textDocument: { uri: uriOf(name), version: 2 }, contentChanges: [{ text: `${text}// Edited.\n` }],
        });
        expect(await outlineOf(name)).toEqual(expect.arrayContaining(classes[name] ?? []));
      }
      expect(errors).toEqual([]);
    }, 60_000);
  }
});

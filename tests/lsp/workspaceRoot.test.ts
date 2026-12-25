/**
 * Which folder is the workspace, for each way a client can say it (#291).
 *
 * `rootUri` and `rootPath` are deprecated in favour of `workspaceFolders`
 * (LSP 3.17), so a client may send the folders alone. Each case starts a server
 * over stdio with exactly those parameters and searches the workspace for a
 * function in a file that was never opened: only a server that knows its
 * workspace finds it.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { InitializeParams, SymbolInformation } from "vscode-languageserver-protocol";
import { startStdioServer } from "../helpers/stdioClient";

let folder: string;
let uri: string;

beforeAll(() => {
  // A space, as in a real home directory: the URI and the path differ.
  folder = join(mkdtempSync(join(tmpdir(), "root-")), "my work");
  mkdirSync(folder);
  writeFileSync(join(folder, "tool.pike"), "int only_in_this_folder() { return 1; }\n");
  uri = pathToFileURL(folder).href;
});
afterAll(() => { rmSync(folder, { recursive: true, force: true }); });

async function findsTheWorkspace(initialize: Partial<InitializeParams>): Promise<boolean> {
  const server = await startStdioServer({ initialize });
  try {
    const found = await server.client.sendRequest<SymbolInformation[]>("workspace/symbol", { query: "only_in_this" });
    return found.length === 1;
  } finally {
    await server.stop();
  }
}

describe("workspace root", () => {
  // Neovim 0.10 and Helix 25.01 send all three (nvim: runtime/lua/vim/lsp/client.lua,
  // Helix: helix-lsp/src/client.rs); without a root, Neovim sends null for each.
  const cases: Array<[string, () => Partial<InitializeParams>, boolean]> = [
    ["workspaceFolders alone", () => ({ rootUri: undefined, workspaceFolders: [{ uri, name: "w" }] }), true],
    ["workspaceFolders, and null for the deprecated two", () => ({ rootUri: null, rootPath: null, workspaceFolders: [{ uri, name: "w" }] }), true],
    ["Neovim and Helix: all three", () => ({ rootUri: uri, rootPath: folder, workspaceFolders: [{ uri, name: folder }] }), true],
    ["rootUri alone", () => ({ rootUri: uri }), true],
    ["rootPath alone", () => ({ rootUri: null, rootPath: folder }), true],
    ["Neovim without a root: null three times", () => ({ rootUri: null, rootPath: null, workspaceFolders: null }), false],
    ["an empty list of folders", () => ({ rootUri: null, workspaceFolders: [] }), false],
  ];

  for (const [name, initialize, expected] of cases) {
    test.concurrent(name, async () => {
      expect(await findsTheWorkspace(initialize())).toBe(expected);
    }, 30_000);
  }
});

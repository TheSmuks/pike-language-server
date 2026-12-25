/**
 * The reference lens is clickable only where a click does something (#279).
 *
 * `pike.showReferences` is a command of the VS Code extension. The server used
 * to name it to every client, so in other editors the lens was a button that
 * failed. A client now says that it has the command through the initialization
 * option `showReferencesCommand`; without it the lens is a title with an empty
 * command.
 *
 * Method: a real server process over stdio, asked for its lenses and to resolve
 * them, with the option on, off and absent.
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "../../tools/lsp-audit/lsp-stdio.mjs";

const ROOT = resolve(import.meta.dir, "..", "..");
const SOURCE = "int add(int left, int right) { return left + right; }\nint main() { return add(1, 2) + add(3, 4); }\n";

const workspace = mkdtempSync(join(tmpdir(), "pike-lens-"));
const uri = pathToFileURL(join(workspace, "sum.pike")).href;

beforeAll(() => { writeFileSync(join(workspace, "sum.pike"), SOURCE); });
afterAll(() => { rmSync(workspace, { recursive: true, force: true }); });

/** The commands of all resolved lenses in a session started with `options`. */
async function lensCommands(options: Record<string, unknown> | undefined): Promise<unknown[]> {
  const server = spawn("bun", [join(ROOT, "server", "src", "main.ts"), "--stdio"], {
    // `env` by name: bun gives children the environment it was launched with (#202).
    stdio: ["pipe", "pipe", "ignore"], env: process.env,
  });
  try {
    const client = createClient(server);
    await client.request("initialize", {
      processId: process.pid, rootUri: pathToFileURL(workspace).href, capabilities: {}, initializationOptions: options,
    });
    client.notify("initialized", {});
    client.notify("textDocument/didOpen", { textDocument: { uri, languageId: "pike", version: 1, text: SOURCE } });
    const lenses = await client.request("textDocument/codeLens", { textDocument: { uri } }) as object[];
    const commands: unknown[] = [];
    for (const lens of lenses) {
      commands.push((await client.request("codeLens/resolve", lens) as { command: unknown }).command);
    }
    return commands;
  } finally {
    server.kill("SIGKILL");
  }
}

describe("the command of a reference lens", () => {
  const titleOnly = [{ title: "2 references", command: "" }, { title: "0 references", command: "" }];

  test("a client that has pike.showReferences gets it, with the lens position", async () => {
    expect(await lensCommands({ showReferencesCommand: true })).toEqual([
      { title: "2 references", command: "pike.showReferences", arguments: [uri, { line: 0, character: 4 }] },
      { title: "0 references", command: "pike.showReferences", arguments: [uri, { line: 1, character: 4 }] },
    ]);
  }, 30_000);

  test("any other client gets a title without a command", async () => {
    const [noOptions, optionOff, notABoolean] = await Promise.all([
      lensCommands(undefined),
      lensCommands({ showReferencesCommand: false }),
      lensCommands({ showReferencesCommand: "yes" }),
    ]);
    expect(noOptions).toEqual(titleOnly);
    expect(optionOff).toEqual(titleOnly);
    expect(notABoolean).toEqual(titleOnly);
  }, 30_000);
});

/**
 * A Roxen module switches the compiler off for itself, not for its neighbours
 * (#281, ADR 0049).
 *
 * Roxen hover and completion follow the directory: a helper beside a module
 * gets them. The compiler used to follow the same rule, up to the workspace
 * root, so one marked file hid the type errors of every plain file beside and
 * below it, and nothing said so.
 *
 * Method: one workspace on disk, one server per case. What the compiler thinks
 * of each file comes from `pike` in the first test. The server's last word on a
 * file is awaited, not timed: it is the publish that follows the compile, or
 * the notice that there will be none.
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { PIKE_BINARY, pikeAvailable } from "../helpers/pikeAvailable";
import { createTestServer } from "./helpers";

const TYPE_ERROR = "int main() {\n  int count = 1;\n  string name = \"x\";\n  count = name;\n  return count;\n}\n";
const FILES = {
  "a/module.pike": "#include <module.h>\ninherit \"module\";\nconstant module_type = MODULE_LOCATION;\nstring get(RequestID id) { return Roxen.html_encode_string(id->query); }\n",
  "a/plain.pike": TYPE_ERROR,
  "a/b/c/plain.pike": TYPE_ERROR,
  "a/helper.pike": "string where() { return roxen_path(\"$VARDIR/state\"); }\n",
  "plain/capital.pike": "string shout(string s) { return capitalize(s); }\n",
} as const;
type FileName = keyof typeof FILES;

const workspace = mkdtempSync(join(tmpdir(), "pike-neighbours-"));
const uriOf = (name: FileName) => pathToFileURL(join(workspace, name)).href;

beforeAll(() => {
  for (const [name, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(workspace, name)), { recursive: true });
    writeFileSync(join(workspace, name), text);
  }
});
afterAll(() => { rmSync(workspace, { recursive: true, force: true }); });

async function waitFor(done: () => boolean): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for diagnostics");
    await new Promise((wake) => setTimeout(wake, 10));
  }
}

interface Outcome { messages: string[]; checksOff: boolean; log: string[] }

/** Open the file in a new server, type into it `edits` times, and return what the user ends up with. */
async function outcomeFor(name: FileName, options: Record<string, unknown> = {}, edits = 0): Promise<Outcome> {
  const server = await createTestServer({
    rootUri: pathToFileURL(workspace).href,
    initializationOptions: { diagnosticDebounceMs: 1, logPathRedactionEnabled: false, ...options },
  });
  try {
    const uri = uriOf(name);
    const outcome: Outcome = { messages: [], checksOff: false, log: [] };
    let published = 0;
    server.client.onNotification("textDocument/publishDiagnostics", (p: { uri: string; diagnostics: Array<{ source?: string; message: string }> }) => {
      // "Analysis in progress" on a slow machine is not the last word.
      if (p.uri !== uri || p.diagnostics.some((d) => d.source === "pike-lsp")) return;
      published++;
      outcome.messages = p.diagnostics.filter((d) => d.source === "pike").map((d) => d.message);
    });
    server.client.onNotification("pike/compilerChecks", (p: { uri: string; off: boolean }) => {
      if (p.uri === uri) outcome.checksOff = p.off;
    });
    server.client.onNotification("pike/log", (p: { lines: string[] }) => { outcome.log.push(...p.lines); });

    // One publish for the parse, one when compiling is over or was skipped.
    server.openDoc(uri, FILES[name]);
    await waitFor(() => published >= 2);
    for (let edit = 1; edit <= edits; edit++) {
      await server.client.sendNotification("textDocument/didChange", {
        textDocument: { uri, version: 1 + edit }, contentChanges: [{ text: FILES[name] + "\n".repeat(edit) }],
      });
      await waitFor(() => published >= 2 + 2 * edit);
    }
    return outcome;
  } finally {
    await server.teardown();
  }
}

const offLines = (outcome: Outcome) => outcome.log.filter((line) => line.includes("compiler checks off"));

describe.skipIf(!pikeAvailable)("compiler checks beside a Roxen module", () => {
  test("oracle: what pike says about each file", () => {
    const compile = (name: FileName) => spawnSync(PIKE_BINARY, ["-e", `compile_file(${JSON.stringify(join(workspace, name))});`], { encoding: "utf8" }).stderr;
    expect(compile("a/plain.pike")).toContain(":4:Bad type in assignment.");
    expect(compile("a/b/c/plain.pike")).toContain(":4:Bad type in assignment.");
    expect(compile("a/helper.pike")).toContain("Undefined identifier roxen_path.");
    expect(compile("plain/capital.pike")).toContain("Undefined identifier capitalize.");
  });

  test.each(["a/plain.pike", "a/b/c/plain.pike"] as const)("%s shows its type error", async (name) => {
    const outcome = await outcomeFor(name);
    expect(outcome.messages.join("\n")).toContain("Bad type in assignment.");
    expect(outcome.checksOff).toBe(false);
    expect(offLines(outcome)).toEqual([]);
  }, 40_000);

  test("the module itself is not compiled, and the server says so once", async () => {
    const outcome = await outcomeFor("a/module.pike", {}, 2);
    expect(outcome.messages).toEqual([]);
    expect(outcome.checksOff).toBe(true);
    expect(offLines(outcome)).toHaveLength(1);
    expect(offLines(outcome)[0]).toContain("module.pike");
  }, 60_000);

  test("a helper that needs a Roxen global shows none of the errors, and the server says so", async () => {
    const outcome = await outcomeFor("a/helper.pike", {}, 1);
    expect(outcome.messages).toEqual([]);
    expect(outcome.checksOff).toBe(true);
    expect(offLines(outcome)).toHaveLength(1);
  }, 40_000);

  // `capitalize` is also a name Roxen's loader adds. Away from Roxen it is a mistake.
  test("without a Roxen file around, an undefined name is reported even when Roxen has it", async () => {
    const outcome = await outcomeFor("plain/capital.pike");
    expect(outcome.messages.join("\n")).toContain("Undefined identifier capitalize.");
    expect(outcome.checksOff).toBe(false);
  }, 40_000);

  test("mode on: every file counts as Roxen, and the server says so", async () => {
    const outcome = await outcomeFor("plain/capital.pike", { roxenMode: "on" });
    expect(outcome.messages).toEqual([]);
    expect(outcome.checksOff).toBe(true);
  }, 40_000);

  test("mode off: a helper is compiled like any other file", async () => {
    const outcome = await outcomeFor("a/helper.pike", { roxenMode: "off" });
    expect(outcome.messages.join("\n")).toContain("Undefined identifier roxen_path.");
    expect(outcome.checksOff).toBe(false);
  }, 40_000);
});

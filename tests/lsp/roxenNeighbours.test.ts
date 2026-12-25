/**
 * A Roxen module switches the compiler off for itself, not for its neighbours
 * (#281, ADR 0050).
 *
 * Roxen hover and completion follow the directory: a helper beside a module
 * gets them. The compiler used to follow the same rule, up to the workspace
 * root, so one marked file hid the type errors of every plain file beside and
 * below it, and nothing said so. A file is now skipped only when it is Roxen
 * code itself. In any other file the lines that miss a name of Roxen get a
 * note, and every other message of the compiler is shown.
 *
 * Method: one workspace on disk. What the compiler says about each file comes
 * from `pike` itself, and the server must show exactly that, less the lines
 * named in the test. The server's last word on a text is awaited, not timed: a
 * publish for the parse, then one when compiling is over or was skipped.
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "../../tools/lsp-audit/lsp-stdio.mjs";
import { PIKE_BINARY, pikeAvailable } from "../helpers/pikeAvailable";
import { createTestServer } from "./helpers";
import { diagnosticPage } from "../../server/src/features/diagnosticCodes";

const TYPE_ERROR = "int main() {\n  int count = 1;\n  string name = \"x\";\n  count = name;\n  return count;\n}\n";
const FILES = {
  "a/module.pike": "#include <module.h>\ninherit \"module\";\nconstant module_type = MODULE_LOCATION;\nstring get(RequestID id) { return Roxen.html_encode_string(id->query); }\n",
  "a/plain.pike": TYPE_ERROR,
  "a/b/c/plain.pike": TYPE_ERROR,
  "a/helper.pike": "string where() { return roxen_path(\"$VARDIR/state\"); }\n",
  // `status` is a method of Roxen's module prototype, and here a typo.
  "a/typoRoxenName.pike": TYPE_ERROR.replace("return count;", "return count + status();"),
  // `cache` is a global of Roxen, but it is `Missing` that Pike cannot index.
  "a/unknownType.pike": "void handle(object cache) { Missing.Type value = cache.get(); }\n",
  "a/twoNames.pike": "string both() { return roxen_path(\"x\") + capitalize(\"y\"); }\n",
  "plain/capital.pike": "string shout(string s) { return capitalize(s); }\n",
  "plain/comment.pike": "// Ported from Roxen.http_date, see there.\n" + TYPE_ERROR,
  "plain/text.pike": "string doc = \"use Roxen.http_date instead\";\n" + TYPE_ERROR,
  "plain/oldModule.pike": "/*\n#include <module.h>\ninherit \"module\";\n*/\n" + TYPE_ERROR,
  "plain/runtime.pike": TYPE_ERROR + "string quote(string s) { return Roxen.html_encode_string(s); }\n",
  "plain/type.pike": "void handle(RXML.Tag tag, string s) { }\n",
  "broken/module.pike": "#include <module.h>\nint main() {\n  int x = ;\n  return 0\n}\n",
  "own/module.pike": "int mine() { return 1; }\n",
  "own/user.pike": "inherit \"module\";\n" + TYPE_ERROR,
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

/** What `pike` prints about the file, as "line: message", without the types it adds. */
function pikeSays(name: FileName): string[] {
  const path = join(workspace, name);
  const { stderr } = spawnSync(PIKE_BINARY, ["-e", `compile_file(${JSON.stringify(path)});`], { encoding: "utf8" });
  return stderr.split("\n")
    .filter((line) => line.startsWith(`${path}:`) && !/:(Expected|Got) *: /.test(line))
    .map((line) => line.slice(path.length + 1).replace(":", ": "))
    .sort();
}
const without = (messages: string[], line: number) => messages.filter((message) => !message.startsWith(`${line}: `));

async function waitFor(done: () => boolean): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for diagnostics");
    await new Promise((wake) => setTimeout(wake, 10));
  }
}

interface Range { start: { line: number; character: number }; end: { line: number; character: number } }
interface Diagnostic {
  source?: string; code?: string; codeDescription?: { href: string }; severity: number; message: string; range: Range;
  relatedInformation?: { message: string; location: { range: Range } }[];
}

/** One server and what a client learns from it about one file. */
async function openSession(name: FileName, options: Record<string, unknown> = {}) {
  const server = await createTestServer({
    rootUri: pathToFileURL(workspace).href,
    initializationOptions: { diagnosticDebounceMs: 1, compilerChecksNotification: true, ...options },
  });
  const uri = uriOf(name);
  const seen = { errors: [] as string[], notes: [] as Diagnostic[], off: [] as boolean[], log: [] as string[], syntax: 0 };
  let published = 0;
  let version = 1;
  server.client.onNotification("textDocument/publishDiagnostics", (p: { uri: string; diagnostics: Diagnostic[] }) => {
    // The placeholder of a slow compile is not the last word.
    if (p.uri !== uri || p.diagnostics.some((d) => d.message.includes("being updated"))) return;
    published++;
    // What follows from a message is its related information (ADR 0053). The types are lines of it.
    seen.errors = p.diagnostics.filter((d) => d.source === "pike")
      .flatMap((d) => [d, ...(d.relatedInformation ?? []).map(({ message, location: { range } }) => ({ message, range }))])
      .map((d) => `${d.range.start.line + 1}: ${d.message.split("\n")[0]}`).sort();
    seen.syntax = p.diagnostics.filter((d) => /parse error|missing/i.test(d.message)).length;
    seen.notes = p.diagnostics.filter((d) => d.code === "roxen-name");
  });
  server.client.onNotification("pike/compilerChecks", (p: { uri: string; off: boolean }) => { if (p.uri === uri) seen.off.push(p.off); });
  server.client.onNotification("pike/log", (p: { lines: string[] }) => { seen.log.push(...p.lines.filter((line) => line.includes("Compiler checks are off"))); });

  const settled = async (action: () => unknown): Promise<void> => {
    const before = published;
    await action();
    await waitFor(() => published >= before + 2);
  };
  const change = (text: string) => server.client.sendNotification("textDocument/didChange", {
    textDocument: { uri, version: ++version }, contentChanges: [{ text }],
  });
  return {
    seen, server, uri, change,
    open: () => settled(() => server.openDoc(uri, FILES[name])),
    edit: (text: string) => settled(() => change(text)),
    published: () => published,
  };
}

/** Open the file in a new server and return what the user ends up with. */
async function outcomeFor(name: FileName, options: Record<string, unknown> = {}) {
  const session = await openSession(name, options);
  try {
    await session.open();
    return session.seen;
  } finally {
    await session.server.teardown();
  }
}

describe.skipIf(!pikeAvailable)("files that are compiled", () => {
  test.each([
    "a/plain.pike", "a/b/c/plain.pike", "a/unknownType.pike", // Beside and below a module.
    "plain/comment.pike", "plain/text.pike", "plain/oldModule.pike", // Roxen in a comment or a string only.
    "own/user.pike", // Its `inherit "module"` is a program of the project.
    // Away from Roxen an undefined name is a mistake, even when Roxen has it.
    "plain/capital.pike",
  ] as const)("%s shows all that pike says", async (name) => {
    const expected = pikeSays(name);
    expect(expected).not.toEqual([]);
    const { errors, notes, off, log } = await outcomeFor(name);
    expect(errors).toEqual(expected);
    expect({ notes, off, log }).toEqual({ notes: [], off: [], log: [] });
  }, 40_000);

  test("one name of Roxen hides its own line, not the type error above it", async () => {
    const pike = pikeSays("a/typoRoxenName.pike");
    expect(pike).toEqual(["4: Bad type in assignment.", "5: Calling a void expression.", "5: Undefined identifier status."]);
    const { errors, notes, off } = await outcomeFor("a/typoRoxenName.pike");
    expect(errors).toEqual(without(pike, 5));
    expect(notes).toEqual([{
      range: { start: { line: 4, character: 17 }, end: { line: 4, character: 23 } },
      severity: 3, source: "pike-lsp", code: "roxen-name",
      codeDescription: { href: diagnosticPage("roxen-name") },
      message: "status is provided by Roxen when the module runs. This line is not checked, and Pike may leave other lines unchecked.",
    }]);
    expect(off).toEqual([]);
  }, 40_000);

  test.each([
    ["a/helper.pike", 1, ["roxen_path"]],
    ["a/twoNames.pike", 1, ["roxen_path", "capitalize"]],
    ["plain/runtime.pike", 7, ["Roxen"]],
    ["plain/type.pike", 1, ["RXML"]], // Pike says "Indexing on illegal type." and names nothing.
  ] as const)("%s gets a note for each name of Roxen on line %d", async (name, line, names) => {
    const pike = pikeSays(name);
    expect(without(pike, line)).not.toEqual(pike);
    const { errors, notes } = await outcomeFor(name);
    expect(errors).toEqual(without(pike, line));
    expect(notes.map((note) => [note.range.start.line + 1, note.message.split(" ")[0]!])).toEqual(names.map((missing) => [line, missing]));
  }, 40_000);

  test.each(["a/helper.pike", "a/typoRoxenName.pike", "a/module.pike", "plain/comment.pike", "plain/runtime.pike", "own/user.pike"] as const)(
    "mode off: %s shows all that pike says", async (name) => {
      const { errors, notes, off } = await outcomeFor(name, { roxenMode: "off" });
      expect(errors).toEqual(pikeSays(name));
      expect({ notes, off }).toEqual({ notes: [], off: [] });
    }, 40_000);
});

describe.skipIf(!pikeAvailable)("files that are not compiled", () => {
  test.each([["a/module.pike", {}], ["plain/capital.pike", { roxenMode: "on" }]] as const)("%s with %o: no message, and the server says so once", async (name, options) => {
    const session = await openSession(name, options);
    try {
      await session.open();
      await session.edit(`${FILES[name]}\n`);
      expect(session.seen.errors).toEqual([]);
      expect(session.seen.off).toEqual([true]);
      expect(session.seen.log).toHaveLength(1);
      expect(session.seen.log[0]).toContain(name.split("/")[1]!);
    } finally {
      await session.server.teardown();
    }
  }, 40_000);

  test("a syntax error in a module is still shown: finding it takes no compiler", async () => {
    const { errors, syntax, off } = await outcomeFor("broken/module.pike");
    expect(errors).toEqual([]);
    expect(syntax).toBeGreaterThan(0);
    expect(off).toEqual([true]);
  }, 40_000);

  test("the state follows the text through edits, close and reopen", async () => {
    const session = await openSession("a/module.pike");
    const { seen, server, uri } = session;
    const typeError = without(pikeSays("a/plain.pike"), 0);
    try {
      await session.open();
      expect([seen.errors, seen.off]).toEqual([[], [true]]);

      await session.edit(TYPE_ERROR); // The module becomes plain.
      expect([seen.errors, seen.off]).toEqual([typeError, [true, false]]);

      await session.edit(FILES["a/module.pike"]); // And a module again.
      expect([seen.errors, seen.off]).toEqual([[], [true, false, true]]);

      await session.edit(TYPE_ERROR); // Known text: this answer comes from the cache.
      expect([seen.errors, seen.off]).toEqual([typeError, [true, false, true, false]]);

      await session.edit(FILES["a/typoRoxenName.pike"]); // A helper that names Roxen's `status`.
      expect([seen.errors, seen.notes.length]).toEqual([typeError, 1]);
      await session.edit(FILES["a/typoRoxenName.pike"].replace("status()", "1")); // And no longer does.
      expect([seen.errors, seen.notes.length, seen.off.length]).toEqual([typeError, 0, 4]);

      // A marker typed while the compile of the text before it runs.
      await session.change(`${TYPE_ERROR}\n// one more line\n`);
      const before = session.published();
      await waitFor(() => session.published() > before);
      await session.change(`#include <module.h>\n${TYPE_ERROR}`);
      await waitFor(() => seen.off.length === 5 && seen.errors.length === 0);
      expect([seen.errors, seen.off.at(-1)]).toEqual([[], true]);

      await server.client.sendNotification("textDocument/didClose", { textDocument: { uri } });
      await waitFor(() => seen.off.length === 6);
      expect(seen.off.at(-1)).toBe(false);

      await session.open();
      expect([seen.errors, seen.off.length, seen.off.at(-1)]).toEqual([[], 7, true]);
    } finally {
      await server.teardown();
    }
  }, 60_000);
});

interface Notification { method: string; params: any }

/** Open a module, a second one, the first again and a plain file over stdio, and return what arrives. */
async function notificationsOverStdio(options: Record<string, unknown> | undefined): Promise<Notification[]> {
  const server = spawn("bun", [join(resolve(import.meta.dir, "..", ".."), "server", "src", "main.ts"), "--stdio"], {
    // `env` by name: bun gives children the environment it was launched with (#202).
    stdio: ["pipe", "pipe", "ignore"], env: process.env,
  });
  try {
    const all: Notification[] = [];
    const client = createClient(server, { onNotification: (message) => { all.push(message); } });
    await client.request("initialize", { processId: process.pid, rootUri: pathToFileURL(workspace).href, capabilities: {}, initializationOptions: options });
    client.notify("initialized", {});
    const openAndClose = async (name: FileName | "a/second.pike", text: string): Promise<void> => {
      const uri = pathToFileURL(join(workspace, name)).href;
      const before = all.length;
      client.notify("textDocument/didOpen", { textDocument: { uri, languageId: "pike", version: 1, text } });
      // One publish for the parse, one when compiling is over or was skipped.
      await waitFor(() => all.slice(before).filter((n) => n.method === "textDocument/publishDiagnostics").length >= 2);
      client.notify("textDocument/didClose", { textDocument: { uri } });
      // The answer to a request comes after everything the close sent.
      await client.request("workspace/symbol", { query: "" });
    };
    await openAndClose("a/module.pike", FILES["a/module.pike"]);
    await openAndClose("a/second.pike", FILES["a/module.pike"]);
    await openAndClose("a/module.pike", FILES["a/module.pike"]);
    await openAndClose("a/plain.pike", TYPE_ERROR);
    return all;
  } finally {
    server.kill("SIGKILL");
  }
}

describe.skipIf(!pikeAvailable)("who is told about a file that is not compiled", () => {
  const about = (all: Notification[], method: string) =>
    all.filter((n) => n.method === method && (method !== "window/logMessage" || n.params.message.includes("Compiler checks")));

  test("a client that shows pike/compilerChecks gets that and nothing else", async () => {
    const all = await notificationsOverStdio({ compilerChecksNotification: true });
    expect(about(all, "pike/compilerChecks").map((n) => n.params.off)).toEqual([true, false, true, false, true, false]);
    expect(about(all, "window/logMessage")).toEqual([]);
    expect(about(all, "window/showMessage")).toEqual([]);
  }, 40_000);

  test("any other client gets a log line per file and one message per session", async () => {
    const all = await notificationsOverStdio(undefined);
    expect(about(all, "pike/compilerChecks")).toEqual([]);
    const logged = about(all, "window/logMessage").map((n) => n.params);
    expect(logged.map((p) => /off for (\S+):/.exec(p.message)?.[1])).toEqual(["module.pike", "second.pike"]);
    const shown = about(all, "window/showMessage").map((n) => n.params);
    expect(shown).toEqual([logged[0]]);
    expect(shown[0].type).toBe(3); // MessageType.Info
    expect(shown[0].message).toContain('"roxenMode") to "off"');
  }, 40_000);
});

/**
 * No text of a file may hold the server while it looks for what names a file
 * (ADR 0066): the limit on the search is only as good as the longest step
 * between two looks at it, and other requests wait for that step too. White
 * space after a string held it for minutes, and before that one long line did.
 *
 * So each text here is the worst for something that reads whole files, and long
 * enough that a pattern which reads parts of it again and again needs minutes,
 * where one that reads it once needs milliseconds. While the server looks for
 * the names, it is asked something else. Only after that answer does the test
 * set off the limit: no answer means that a step did not end. The rename itself
 * then has its edits, or the message of the limit.
 */

import { afterEach, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CancellationToken, type WorkspaceEdit } from "vscode-languageserver/node";
import { willRenameFiles } from "../../server/src/features/fileRename";
import type { NavigationContext } from "../../server/src/features/navigationHandler";
import { initParser } from "../../server/src/parser";
import { renamingEditor, type RenamingEditor } from "../helpers/fileRename";
import { poll } from "../helpers/stdioClient";

const CHARS = 300_000;
/** A step that has not ended after this long is stuck. A sound search takes a twentieth of it. */
const STUCK_MS = 20_000;
/** Long, because a macro can join it from as many parts as it has letters. The more it has, the more ways there are to divide it. */
const MODULE = "Labradoodle".repeat(6);
const many = (part: string, chars = CHARS): string => part.repeat(Math.ceil(chars / part.length));

const TEXTS: Record<string, string> = {
  "spaces after a string": `string s = "x"${many(" ")};`,
  "lines after a string": `string s = "x"${many("\n")};`,
  "lines of Windows after a string": `string s = "x"${many("\r\n")};`,
  "spaces around a plus": `string s = "x"${many(" ")}+${many(" ")}1;`,
  "tabs and nothing else": many("\t"),
  "spaces after this": `mixed m() { return this${many(" ")}; }`,
  "spaces after an import": `import${many(" ")}1;`,
  "spaces after an inherit": `inherit${many(" ")};`,
  "spaces in a cast": `mixed m = (program${many(" ")}1`,
  "spaces after a cast": `mixed m = (program)${many(" ")}"x";`,
  "spaces after an arrow": `int i = a->${many(" ")}b;`,
  "spaces around a comma": `f(D${many(" ")},${many(" ")}og);`,
  "strings on one line": `array a = ({ ${many('"x",')} });`,
  "strings that Pike joins": `string s = ${many('"x" ')};`,
  "strings in a sum": `string s = ${many('"x"+')}"";`,
  "a comment after each string": `string s = ${many('"x" /* a */ ')};`,
  "a line comment after each string": `string s = ${many('"x" // a "b"\n')};`,
  "one long string": `string s = "${many("ab ")}";`,
  "a string of escapes": `string s = "${many("\\56")}";`,
  "a string without an end": `string s = "${many('\\"')}`,
  "quotes": many('"'),
  "characters without an end": many("'\\"),
  "comments without an end": many("/* a "),
  "comments without an end after quotes": many('"/*'),
  "line comments after quotes": many('"//'),
  "one long comment": `/*${many("a ")}*/`,
  "one long line comment": `//${many("a")}`,
  "one long name": many("a"),
  "names on one line": many("a "),
  "dots": `mixed m = a${many(" .")};`,
  "open brackets": many("("),
  "calls that are open": many("write("),
  "calls that load, without an end": many('resolv("'),
  "a macro over many lines": `#define M ${many("a \\\n")}`,
  "a macro on one line": `#define M ${many("a ", 1_000_000)}`,
  "a macro that joins many names": `#define M(a) ${many("a##")}b`,
  "a macro that joins many arguments": `#define M(a) ${"a##".repeat(MODULE.length / 2)}b`,
  "a macro that joins over spaces": `#define M(a) a${many(" ")}##b`,
  "a macro that joins nothing": `#define M(a) a${many(" ##")}`,
  "many macros": many("#define A b\n"),
  "spaces after a define": `#define${many(" ")}`,
  "includes without an end": many("#include <\n"),
  "an include of brackets": `#include ${many("<")}`,
};

/** What the parser reads again and again or not at all, for any request: a file that names the module has none of these. */
const NOT_FOR_THE_PARSER = new Set([
  "comments without an end", "comments without an end after quotes", "includes without an end", "calls that are open", "open brackets", "many macros",
]);

let editor: RenamingEditor;
let other: string;
beforeAll(async () => { await initParser(); });
afterEach(async () => {
  await editor.stop();
  rmSync(other, { recursive: true, force: true });
});

/** A workspace of two folders, because names are then read once more for each. */
async function start(files: Record<string, string>): Promise<void> {
  other = mkdtempSync(join(tmpdir(), "file-rename-other-"));
  writeFileSync(join(other, "apart.pike"), "int age = 1;\n");
  editor = await renamingEditor(files, { initializationOptions: { diagnosticMode: "off" }, workspaceFolders: [other] });
}

const askSomethingElse = async (): Promise<unknown> =>
  await editor.server.client.sendRequest("textDocument/foldingRange", { textDocument: { uri: editor.uri("main.pike") } });

/** The answer to a rename, during which something else was asked and answered; null with the message of the limit. */
async function askWhileOthersAsk(from: string, to: string): Promise<WorkspaceEdit | null> {
  const { server, uri, messages } = editor;
  messages.length = 0;
  const limit = new AbortController();
  const ctx = Object.assign(Object.create(server.server.context), { filesAppeared: async () => {} }) as NavigationContext;
  const asked = willRenameFiles(ctx, [{ oldUri: uri(from), newUri: uri(to) }], CancellationToken.None, limit.signal);
  await askSomethingElse();
  const isDone = await Promise.race([asked.then(() => true), new Promise(resolve => setTimeout(resolve, STUCK_MS / 10, false))]);
  if (!isDone) limit.abort();
  const edit = await asked;
  if (!isDone) await poll(() => messages.some(message => message.endsWith("Finding them took too long.")) || null);
  return edit;
}

test.each(Object.keys(TEXTS))("%s", async (what) => {
  const text = TEXTS[what];
  await start({
    [`Zoo.pmod/${MODULE}.pike`]: "int age = 4;\n", "main.pike": `int main() { return Zoo.${MODULE}()->age; }\n`, "pad.pike": text,
    ...(NOT_FOR_THE_PARSER.has(what) ? {} : { "named.pike": `Zoo.${MODULE} first;\n${text}\n` }),
  });
  editor.open("main.pike");
  // The rename is asked for without the client, and must not overtake what the client has sent.
  await askSomethingElse();
  // The file, the folder of the module, and the long file itself, which is searched for what it names beside it.
  const edit = await askWhileOthersAsk(`Zoo.pmod/${MODULE}.pike`, "Zoo.pmod/Lynx.pike");
  if (editor.messages.length === 0) expect(Object.keys(edit?.changes ?? {})).toContain(editor.uri("main.pike"));
  await askWhileOthersAsk("Zoo.pmod", "Park.pmod");
  mkdirSync(join(editor.root, "sub"));
  await askWhileOthersAsk("pad.pike", "sub/pad.pike");
}, STUCK_MS);

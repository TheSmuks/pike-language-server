/**
 * A compiler message stands on the part of the line it is about (#230).
 *
 * Pike reports a line and no column. The programs are the examples of
 * docs/diagnostics/ and a few with several candidates on a line. The server
 * opens each, `pike` raises the message, and the range must be the text
 * between the marks. Each mark was checked by eye against what the message says.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Diagnostic } from "vscode-languageserver/node";
import { LiveDiagnostics } from "../helpers/liveQuickFixes";
import { pikeAvailable } from "../helpers/pikeAvailable";
import { readPages } from "../../scripts/diagnostics-index";
import { COMPILER_CODES } from "../../server/src/features/diagnosticCodes";
import { sweepDiagnostics } from "../../tools/lsp-audit/diagnostics-sweep";
import markedExamples from "../fixtures/message-places.json";
import { createTestServer, type TestServer } from "./helpers";

/** The line, with marks around the range. */
function marked(source: string, { range: { start, end } }: Diagnostic): string {
  const line = source.split("\n")[start.line] ?? "";
  const to = end.line === start.line ? end.character : line.length;
  return `${line.slice(0, start.character)}‹${line.slice(start.character, to)}›${line.slice(to)}`;
}

const SPLIT = "int add(int a, int b) { return a + b; }\n";
/** What is marked, the code of the message, and the program with the marks. */
const PROGRAMS: [string, string, string][] = [
  ["the assignment of the type Pike expects (the case of #230)", "bad-assignment-type",
    "int main() {\n  int x = 1; string ‹s = x›;\n  return 0;\n}\n"],
  ["the value of the type Pike got", "bad-assignment-type", 'int a = 1, ‹b = "x"›, c = 3;\n'],
  ["both, when nothing tells them apart", "bad-assignment-type",
    'int main() {\n  int x, y;\n  ‹x = "a"; y = "b"›;\n  return x + y;\n}\n'],
  ["the value, when it is below the name", "bad-assignment-type", "int main() {\n  string s =\n    ‹random(3)›;\n  s += \"\";\n  return 0;\n}\n"],
  ["the second argument", "bad-argument-type", `${SPLIT}int main() { return add(1, ‹"2"›); }\n`],
  ["the argument of the call that is named", "bad-argument-type", `${SPLIT}int main() { return sizeof("a") + add(‹"1"›, sizeof("b")); }\n`],
  ["the operand of an operator", "bad-argument-type", 'int main() { return 1 - ‹({ 2 })›; }\n'],
  ["the returned value", "wrong-return-type", 'int main() { if (random(2)) return 1; ‹return "done"›; }\n'.replace('‹return "done"›', 'return ‹"done"›')],
  ["the token before the end of the file", "missing-token", "int main() {\n  return 0‹;›\n\n\n"],
  ["the inner call", "too-few-arguments", `${SPLIT}int main() { return sizeof(({ ‹add›(1) })); }\n`],
];

describe.skipIf(!pikeAvailable)("a message stands on what it is about", () => {
  let server: TestServer;
  let live: LiveDiagnostics;
  beforeAll(async () => {
    server = await createTestServer({
      publishDiagnostics: { relatedInformation: true }, initializationOptions: { diagnosticDebounceMs: 1 },
    });
    live = new LiveDiagnostics(server);
  });
  afterAll(async () => { await server.teardown(); });

  const examples = readPages().filter(({ code }) => code in markedExamples);
  test("there is a marked example for every compiler code but two", () => {
    // In the examples of these, the message is part of another one (ADR 0053).
    const partOfAnother = ["missing-token", "unexpected-end-of-file"];
    expect(Object.keys(COMPILER_CODES).filter(code => !(code in markedExamples)).sort()).toEqual(partOfAnother);
  });

  test.each(examples.map(({ code, example }) => [code, example] as const))("%s", async (code, example = "") => {
    const published = await live.open(`file:///places/${code}.pike`, `${example}\n`);
    const diagnostic = published.find(found => found.code === code);
    expect(diagnostic).toBeDefined();
    expect(marked(example, diagnostic!)).toBe((markedExamples as Record<string, string>)[code]);
  });

  test.each(PROGRAMS)("%s", async (name, code, program) => {
    const source = program.replace(/[‹›]/g, "");
    const published = await live.open(`file:///places/${name.replace(/\W/g, "")}.pike`, source);
    const places = published.filter(found => found.code === code).map(found => marked(source, found));
    expect(new Set(places)).toEqual(new Set([program.split("\n").find(line => line.includes("‹"))!]));
  });

  test("on the corpus no message stands at the first token for want of a better place", async () => {
    const rows = (await sweepDiagnostics("corpus/files", 2)).filter(({ source }) => source === "pike");
    expect(rows.length).toBeGreaterThan(200);
    const placeless = rows.filter(({ range: { start, end } }) => start.line === end.line && start.character === end.character);
    expect(placeless.map(({ file, range, message }) => `${file}:${range.start.line + 1}: ${message}`)).toEqual([]);
  }, 60_000);
});

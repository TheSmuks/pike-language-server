/**
 * What `pike` says about unused names, as the client sees it (#286).
 *
 * Pike reports a line: the line of the name for a local, the last line of the
 * class or file for a private member. The program below is opened in the
 * server, and `pike` compiles it on its own. Each warning of `pike` must
 * arrive once, on the declared name, faded.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { DiagnosticTag, type Diagnostic } from "vscode-languageserver/node";
import { compileAll, LiveDiagnostics } from "../helpers/liveQuickFixes";
import { MISTAKES } from "../fixtures/mistakes";
import { pikeAvailable } from "../helpers/pikeAvailable";
import { createTestServer, type TestServer } from "./helpers";

/** `‹name›` marks a declared name that Pike reports, `«name»` one that only the server reports. */
const MARKED = readFileSync("tests/fixtures/unused-names.pike.txt", "utf8");
const MARK = /‹(\S+?)›|«(\S+?)»/g;
const SOURCE = MARKED.replace(MARK, "$1$2");

interface Place { name: string; at: string; byPike: boolean }

function markedPlaces(): Place[] {
  return MARKED.split("\n").flatMap((text, line) => {
    let markers = 0;
    return [...text.matchAll(MARK)].map(match => ({
      name: match[1] ?? match[2], byPike: match[1] !== undefined, at: `${line}:${match.index - 2 * markers++}`,
    }));
  });
}

const placeOf = ({ range, source }: Diagnostic): Place => ({
  name: SOURCE.split("\n")[range.start.line].slice(range.start.character, range.end.character),
  at: `${range.start.line}:${range.start.character}`,
  byPike: source === "pike",
});
const byPlace = (a: Place, b: Place): number => a.at.localeCompare(b.at, undefined, { numeric: true });

describe.skipIf(!pikeAvailable)("one diagnostic per unused name, on the name", () => {
  let server: TestServer;
  let published: Diagnostic[];
  let said: string[];

  beforeAll(async () => {
    server = await createTestServer({ initializationOptions: { diagnosticDebounceMs: 1 } });
    const all = new LiveDiagnostics(server, () => true);
    published = await all.open("file:///unused/names.pike", SOURCE);
    said = (await compileAll([SOURCE]))[0].map(({ message }) => message.trim());
  });
  afterAll(async () => { await server.teardown(); });

  test("the marked names are what pike reports", () => {
    const names = said.map(message => /^Unused local variable (\S+)\.$|^(\S+) is private but not/.exec(message))
      .map(match => match?.[1] ?? match?.[2]);
    expect(names.sort()).toEqual(markedPlaces().filter(({ byPike }) => byPike).map(({ name }) => name).sort());
  });

  test("each is published once, where it is declared", () => {
    expect(published.map(placeOf).sort(byPlace)).toEqual(markedPlaces().sort(byPlace));
  });

  test("a name with letters beyond ASCII is marked once too", async () => {
    // Pike's message has lost the letters, or has them as bytes.
    const { source } = MISTAKES.find(({ name }) => name === "unused names with letters beyond ASCII")!;
    const found = await new LiveDiagnostics(server, () => true).open("file:///unused/letters.pike", source);
    const marked = found.map(({ range }) => source.split("\n")[range.start.line].slice(range.start.character, range.end.character));
    expect(marked.sort()).toEqual(["oanvänd", "räksmörgås"]);
    expect(found.map(({ source: by }) => by)).toEqual(["pike", "pike"]);
  });

  test("each is faded and has the code of its kind", () => {
    for (const diagnostic of published) {
      expect(diagnostic.tags).toEqual([DiagnosticTag.Unnecessary]);
      expect(String(diagnostic.code)).toBe(
        /private/.test(String(diagnostic.message)) ? "unused-private" : String(diagnostic.code));
      expect(String(diagnostic.code)).toMatch(/^unused-(?:local|private|parameter)$/);
    }
  });
});

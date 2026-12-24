/**
 * No test invents a compiler message (#276).
 *
 * Two of three quick fixes were dead for months because their tests fed them
 * messages Pike does not print. A message literal in a test must have the
 * wording of one `pike` printed: in the oracle snapshots, or for the programs
 * in PROVOKED just now. Names and numbers may differ.
 */

import { beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { compileAll } from "../helpers/liveQuickFixes";
import { pikeAvailable } from "../helpers/pikeAvailable";

const ROOT = resolve(import.meta.dir, "..", "..");
const SNAPSHOTS = join(ROOT, "tools", "pike-oracle", "snapshots");

/** Programs for messages no corpus file provokes. */
const PROVOKED = [
  "int main() { return Stdio.no_such_thing; }",
];

/** A `message:` property with a literal value. */
const LITERAL_RE = /["']?message["']?\s*:\s*(["'`])((?:\\.|(?!\1).)*)\1/g;
/** The openings of the messages quick fixes and ranges depend on. `No such
 *  variable (x) in object.` is left out: the text is in Pike's binary, but no
 *  program was found that provokes it. */
const COMPILER_RE = /^(?:Undefined identifier|Unused local|Wrong (?:number|return)|Too (?:few|many)|Bad (?:type|argument|assignment)|Index '|syntax error|Keyword )/;

/** The wording, without what the program under test contributes. */
function wording(message: string): string {
  return message
    .replace(/(Undefined identifier|local variable|module|to) [\w:.$`{}]+?(?=\.?( \(|$))/g, "$1 _")
    .replace(/^Index '\w+'/, "Index '_'")
    .replace(/\d+/g, "N");
}

async function pikeWordings(): Promise<Set<string>> {
  const messages = readdirSync(SNAPSHOTS).filter(f => f.endsWith(".json")).flatMap(file => {
    const snapshot = JSON.parse(readFileSync(join(SNAPSHOTS, file), "utf8")) as
      { diagnostics?: { message: string }[] };
    return (snapshot.diagnostics ?? []).map(d => wording(d.message));
  });
  return new Set([...messages, ...(await compileAll(PROVOKED)).flat().map(m => wording(m.message))]);
}

function testFiles(): string[] {
  return readdirSync(join(ROOT, "tests"), { recursive: true, encoding: "utf8" })
    .filter(file => /\.(ts|pike)$/.test(file) && !file.includes("node_modules"))
    .map(file => join("tests", file));
}

describe.skipIf(!pikeAvailable)("compiler messages in tests", () => {
  let known: Set<string>;
  beforeAll(async () => { known = await pikeWordings(); });

  /** The messages in `text` that have no wording of Pike's. */
  const invented = (text: string): string[] => [...text.matchAll(LITERAL_RE)]
    .map(match => match[2])
    .filter(message => COMPILER_RE.test(message) && !known.has(wording(message)));

  test("the check knows an invented message from a real one", () => {
    const property = "message";
    expect(invented(`{ ${property}: "Undefined identifier foo." }`)).toEqual([]);
    expect(invented(`{ ${property}: "Too few arguments to foo (got 7)." }`)).toEqual([]);
    for (const message of ["Undefined identifier 'foo'", "Unused local variable x",
      "Wrong number of arguments to foo(). Expected 2, got 1."]) {
      expect(invented(`{ "${property}": "${message}" }`)).toEqual([message]);
    }
  });

  test("every message literal has wording pike printed", () => {
    const files = testFiles();
    expect(files.length).toBeGreaterThan(150);
    const found = files.flatMap(file =>
      invented(readFileSync(join(ROOT, file), "utf8")).map(message => `${file}: ${message}`));
    expect(found, "Take the message from pike: compileAll() in tests/helpers/liveQuickFixes.ts").toEqual([]);
  });
});

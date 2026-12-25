/**
 * The `$pike` problem matcher: an error of a task can be clicked.
 *
 * Method: the pattern is read from the manifest, as VS Code reads it, and
 * applied to what both supported versions of Pike printed for the programs in
 * tests/fixtures/pike-task-output (`$ pike <file>`, run in that directory).
 * Then the Pike of this machine compiles a file whose name is a trap.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PIKE_BINARY, pikeAvailable } from "../helpers/pikeAvailable";

const ROOT = join(import.meta.dir, "..", "..");
const FIXTURES = join(ROOT, "tests", "fixtures", "pike-task-output");
const [matcher] = JSON.parse(readFileSync(join(ROOT, "extension.package.json"), "utf8")).contributes.problemMatchers;
const pattern = new RegExp(matcher.pattern.regexp);

type Problem = [file: string, line: number, severity: string, message: string];

function problem(line: string): Problem | undefined {
  const found = pattern.exec(line);
  const { file, line: lineGroup, severity, message } = matcher.pattern;
  return found ? [found[file], Number(found[lineGroup]), (found[severity] ?? matcher.severity).toLowerCase(), found[message]] : undefined;
}

const TYPE_ERROR: Problem[] = [
  ["type_error.pike", 3, "error", "Undefined identifier undefined_name."],
  ["type_error.pike", 2, "error", "Bad type in assignment."],
  ["type_error.pike", 2, "error", "Expected: int."],
  ["type_error.pike", 2, "error", "Got     : string(101..120)."],
];
const WARNING: Problem = ["warning.pike", 3, "warning", "Unused local variable unused."];
const SYNTAX_ERROR = { "8.0.1116": "syntax error, unexpected TOK_RETURN, expecting TOK_LEX_EOF or ';'", "8.0.1956": "syntax error" };

describe("the $pike problem matcher", () => {
  for (const [version, syntaxError] of Object.entries(SYNTAX_ERROR)) {
    test(`finds file, line and severity in every message of Pike ${version}`, () => {
      const lines = readFileSync(join(FIXTURES, `${version}.txt`), "utf8").trimEnd().split("\n");
      expect(lines.map(problem).filter(Boolean)).toEqual([["syntax_error.pike", 3, "error", syntaxError], ...TYPE_ERROR, WARNING]);
      // What is left names no place in the source, or is a frame of a backtrace.
      expect(lines.filter((line) => !problem(line) && !line.startsWith("$ "))).toEqual([
        "Pike: Failed to compile script.", "Pike: Failed to compile script.",
        "Attempt to index the empty array with 1.",
        "runtime_error.pike:2: /main()->fail(({}))",
        "runtime_error.pike:5: /main()->main()",
      ]);
    });
  }

  test("leaves the output of a program alone", () => {
    for (const line of ["12:30:45 started", "Listening on localhost:8080: ready", "http://localhost:80:x", "a: 1:2"]) {
      expect(problem(line), line).toBeUndefined();
    }
  });
});

describe.skipIf(!pikeAvailable)("the Pike of this machine", () => {
  const scratch = mkdtempSync(join(tmpdir(), "problem-matcher-"));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  test("prints whole paths for a task of the extension, whatever the name of the file", () => {
    const file = join(scratch, "a b;'q' \"$(x)\" `y`:3.pike");
    writeFileSync(file, "int main() { return nope; }\n");
    const { stderr } = Bun.spawnSync([PIKE_BINARY, file], { cwd: scratch, env: { ...process.env, LONG_PIKE_ERRORS: "1" }, stderr: "pipe" });
    const problems = stderr.toString().split("\n").map(problem).filter(Boolean);
    expect(problems).toEqual([[file, 1, "error", "Undefined identifier nope."]]);
  });
});

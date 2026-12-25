/**
 * The three outputs of `pike-language-server check` say the same thing (ADR 0060).
 *
 * SARIF is held against the schema of OASIS, a copy of
 * https://docs.oasis-open.org/sarif/sarif/v2.1.0/errata01/os/schemas/sarif-schema-2.1.0.json,
 * for the corpus and for a tree with everything a report can hold. The second
 * test is the control: the validator must see a broken document.
 */

import { beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Validator, type Schema } from "@cfworker/json-schema";
import { pikeAvailable } from "../helpers/pikeAvailable";
import { REPOSITORY, runCheck, type CheckRun, type JsonReport } from "../helpers/runCheck";

const schema = JSON.parse(readFileSync(join(REPOSITORY, "tests/tooling/fixtures/sarif-schema-2.1.0.json"), "utf8")) as Schema;
const validator = new Validator(schema, "4", false);

function mistakes(sarif: unknown): string[] {
  return validator.validate(sarif).errors.map(({ instanceLocation, error }) => `${instanceLocation}: ${error}`);
}

/** A clean file, all severities, a second place, several lines, a space and an umlaut in a path, more than is shown, and each kind that was not checked. */
const FILES = {
  "many.pike": `int main() {\n${Array.from({ length: 120 }, (_, index) => `  int unused_${index};\n`).join("")}  return 0;\n}\n`,
  "clean.pike": "int main() { return 0; }\n",
  "sub dir/bäd.pike": 'int main(int argc) {\n  int unused;\n  /* 𝄞 */ return missing_name;\n}\nint f(int a) { return a; }\nint g() { return f("x"); }\n',
  "deprecated.pike": "__deprecated__ int old() { return 1; }\nint main() { return old(); }\n",
  "names.pike": "int main() {\n  RXML.bar();\n  return Roxen.x;\n}\n",
  "require.pike": "#require constant(Nope.nope)\n",
  "roxen.pike": '#include <module.h>\ninherit "module";\nconstant module_type = MODULE_TAG;\n',
};

describe.skipIf(!pikeAvailable)("the outputs of check", () => {
  const root = mkdtempSync(join(tmpdir(), "check formats-"));
  let text: CheckRun, json: JsonReport, sarif: any;

  beforeAll(async () => {
    mkdirSync(join(root, "sub dir"));
    for (const [name, content] of Object.entries(FILES)) writeFileSync(join(root, name), content);
    symlinkSync("clean.pike", join(root, "link.pike"));
    const runs = await Promise.all(["text", "json", "sarif"].map((format) => runCheck(["--trust", "--format", format], root)));
    expect(runs.map(({ status }) => status)).toEqual([2, 2, 2]);
    text = runs[0];
    json = JSON.parse(runs[1].stdout);
    sarif = JSON.parse(runs[2].stdout);
  }, 60_000);

  test("SARIF is what the schema of OASIS says, for this tree and for the corpus", async () => {
    expect(mistakes(sarif)).toEqual([]);
    const corpus = await runCheck(["--trust", "--format", "sarif", "corpus/files"], REPOSITORY);
    const ofCorpus = JSON.parse(corpus.stdout);
    expect(mistakes(ofCorpus)).toEqual([]);
    expect(ofCorpus.runs[0].results.length).toBeGreaterThan(200);
  }, 60_000);

  test("the validator sees a mistake", () => {
    const [result] = sarif.runs[0].results;
    const withResult = (change: object): unknown => ({ ...sarif, runs: [{ ...sarif.runs[0], results: [{ ...result, ...change }] }] });
    expect(mistakes(withResult({}))).toEqual([]);
    expect(mistakes(withResult({ level: "information" })).length).toBeGreaterThan(0);
    expect(mistakes(withResult({ locations: [{ physicalLocation: { region: { startLine: 0 } } }] })).length).toBeGreaterThan(0);
    expect(mistakes({ ...sarif, version: "2.0.0" }).length).toBeGreaterThan(0);
  });

  test("SARIF holds each diagnostic once, with places that count from 1", () => {
    const [run] = sarif.runs;
    const LEVELS = ["", "error", "warning", "note", "note"];
    const expected = json.files.flatMap(({ path, diagnostics }) => diagnostics.map(({ code, severity, range: { start, end }, message }) => ({
      file: path.split("/").map(encodeURIComponent).join("/"), code, level: LEVELS[severity!], message,
      region: { startLine: start.line + 1, startColumn: start.character + 1, endLine: end.line + 1, endColumn: end.character + 1 },
    })));
    const found = run.results.map(({ ruleId, ruleIndex, level, message, locations: [{ physicalLocation }] }: any) => {
      expect(run.tool.driver.rules[ruleIndex].id).toBe(ruleId);
      return { file: physicalLocation.artifactLocation.uri, code: ruleId, level, message: message.text, region: physicalLocation.region };
    });
    expect(found).toEqual(expected);
    expect(new Set(found.map(({ level }: { level: string }) => level))).toEqual(new Set(["error", "warning", "note"]));
    expect(found.map(({ file }: { file: string }) => file)).toContain("sub%20dir/b%C3%A4d.pike");
    expect(run.results.some(({ relatedLocations }: any) => relatedLocations?.length > 0)).toBe(true);
  });

  test("what was not checked is in all three, with the reason", () => {
    expect(json.notChecked.map(({ path, kind, lines, isFailure }) => [path, kind, lines, isFailure])).toEqual([
      ["names.pike", "roxen-lines", [2, 3], true], ["require.pike", "require", undefined, false],
      ["roxen.pike", "roxen", undefined, true], ["link.pike", "link", undefined, false],
    ]);
    const ofText = text.stdout.split("\n").filter((line) => line.includes(": not checked: "));
    expect(ofText).toEqual(json.notChecked.map(({ path, reason }) => `${path}: not checked: ${reason}`));
    const [{ executionSuccessful, exitCode, toolExecutionNotifications }] = sarif.runs[0].invocations;
    expect({ executionSuccessful, exitCode }).toEqual({ executionSuccessful: false, exitCode: 2 });
    const [hidden, ...others] = toolExecutionNotifications.filter(({ level }: any) => level === "note");
    expect({ text: hidden.message.text, others }).toEqual({ text: "21 more problems are not shown", others: [] });
    expect(text.stdout).toContain("many.pike: 21 more problems are not shown\n");
    expect(json.files.find(({ path }) => path === "many.pike")!.hidden).toBe(21);
    const ofSarif = toolExecutionNotifications.filter(({ level }: any) => level !== "note").map(({ level, message, locations }: any) => ({
      path: locations[0].physicalLocation.artifactLocation.uri, reason: message.text.replace("Not checked: ", ""), isFailure: level === "error",
      lines: locations.map(({ physicalLocation }: any) => physicalLocation.region?.startLine).filter(Boolean),
    }));
    expect(ofSarif).toEqual(json.notChecked.map(({ path, reason, isFailure, lines = [] }) => ({ path, reason, isFailure, lines })));
  });

  test("text has a line for each diagnostic, and what belongs to it is indented", () => {
    const places = text.stdout.split("\n").filter((line) => line !== "" && !line.startsWith("    ") && !/: (?:not checked: |21 more problems)/.test(line));
    const count = json.files.flatMap(({ diagnostics }) => diagnostics).length;
    expect(places.length).toBe(count);
    for (const line of places) expect(line).toMatch(/^[^:]+\.pike:\d+:\d+: (?:error|warning|information|hint): .+ \[[a-z-]+\]$/);
    // The clef is two UTF-16 units, so 18 units stand before `missing_name`.
    expect(places.find((line) => line.includes("missing_name"))).toStartWith("sub dir/bäd.pike:3:19: error: ");
    expect(json.summary).toMatchObject({ files: 7, checked: 4, notChecked: 4 });
  });
});

/**
 * Two properties of rename and references, over every declaration and use in
 * corpus/files:
 *
 * - a rename changes no program, with Pike as the judge;
 * - what definition resolves, references find.
 *
 * Each sweep has a list of known failures in tools/lsp-audit/known-failures.
 * A new failure is a regression. A listed one that passes must be deleted from
 * the list in the same change, so that it cannot come back unseen.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSession, type AuditSession } from "../../tools/lsp-audit/audit-session";
import { compareFailures, readKnownFailures } from "../../tools/lsp-audit/known-failures";
import { collectUses, runInverseSweep, sampleOf } from "../../tools/lsp-audit/reference-inverse-sweep";
import {
  askForRenames, programFiles, runRenameSweep, type RenamedDeclaration,
} from "../../tools/lsp-audit/rename-run-sweep";
import { pikeAvailable } from "../helpers/pikeAvailable";

const CORPUS = join(import.meta.dir, "../../corpus/files");
const KNOWN = join(import.meta.dir, "../../tools/lsp-audit/known-failures");
const SWEEP_TIMEOUT_MS = 240_000;

describe("the corpus", () => {
  let session: AuditSession;
  beforeAll(async () => { session = await openSession(CORPUS); }, 60_000);
  afterAll(() => session.close());

  test.skipIf(!pikeAvailable)("renames that change a program, or are refused, are the known ones", async () => {
    const sweep = await runRenameSweep(CORPUS, await askForRenames(session), session.texts);
    // Zero programs run would find zero failures.
    expect(sweep.programs).toBeGreaterThan(40);
    expect(sweep.exercised).toBeGreaterThan(400);
    // It prints the time. Counting it reported nine sound renames as broken.
    expect(sweep.unstable).toContain("import-nested.pike");
    const known = readKnownFailures<keyof typeof sweep.failures>(join(KNOWN, "rename-run.json"));
    for (const list of ["broken", "refused", "disagrees"] as const) {
      expect({ list, ...compareFailures(sweep.failures[list], known[list]) }).toEqual({ list, unlisted: {}, passing: [] });
    }
  }, SWEEP_TIMEOUT_MS);

  test("uses that definition resolves and references miss are the known ones", async () => {
    const sweep = await runInverseSweep(session, await collectUses(session));
    expect(sweep.uses).toBeGreaterThan(700);
    const known = readKnownFailures<"missing">(join(KNOWN, "reference-inverse.json"));
    expect(compareFailures(sweep.missing, known.missing)).toEqual({ unlisted: {}, passing: [] });
  }, SWEEP_TIMEOUT_MS);
});

describe("the sweeps themselves", () => {
  test("a list reports what is new and what passes", () => {
    expect(compareFailures({ a: "now", b: "" }, { a: "before", c: "" })).toEqual({ unlisted: { b: "" }, passing: ["c"] });
  });

  test("a sample is spread over all declarations and always the same", () => {
    const uses = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`f.pike:${i + 1}:1`, ["g.pike:1:1"]]));
    expect(Object.keys(sampleOf(uses, 3))).toEqual(["f.pike:1:1", "f.pike:4:1", "f.pike:7:1"]);
  });

  test("a program is built from the files it names and the ones those name", () => {
    const files = programFiles(new Map([
      ["main.pike", 'inherit "a-b.pike";'], ["a-b.pike", "int f() { return Lib.x; }"],
      ["Lib.pmod/module.pmod", "int x;"], ["other.pike", "int x;"],
    ]));
    expect([...files.get("main.pike") ?? []].sort()).toEqual(["Lib.pmod/module.pmod", "a-b.pike", "main.pike"]);
  });

  test.skipIf(!pikeAvailable)("Pike decides: a partial rename is broken, a clock is not", async () => {
    const root = join(mkdtempSync(join(tmpdir(), "rename-run-")), "w");
    mkdirSync(root);
    const texts = new Map([
      ["lib.pike", "int count() { return 1; }\n"],
      ["user.pike", 'inherit "lib.pike";\nint main() { write("%d\\n", count()); return 0; }\n'],
      ["clock.pike", 'inherit "lib.pike";\nint main() { write("%d %d\\n", time(), count()); return 0; }\n'],
    ]);
    for (const [file, text] of texts) writeFileSync(join(root, file), text);
    const edit = (file: string, written = "count") => {
      const line = file === "lib.pike" ? 0 : 1;
      const character = texts.get(file)?.split("\n")[line].indexOf(written) ?? -1;
      return { range: { start: { line, character }, end: { line, character: character + 5 } }, newText: "zqRenamed" };
    };
    const rename = (key: string, edits: RenamedDeclaration["edits"]): RenamedDeclaration =>
      ({ key, name: "count", edits, refusal: null, disagreement: null });
    const sweep = await runRenameSweep(root, [
      rename("partial", new Map([["lib.pike", [edit("lib.pike")]]])),
      rename("whole", new Map([...texts.keys()].map(file => [file, [edit(file)]]))),
      rename("elsewhere", new Map([["lib.pike", [edit("lib.pike", "int")]]])),
    ], texts, 2);
    expect(sweep.unstable).toEqual(["clock.pike"]);
    expect(sweep.failures.broken).toEqual({
      partial: "user.pike: exit 1: user.pike:2:Undefined identifier count.",
      elsewhere: 'lib.pike: edit at 1:1 replaces "int c"',
    });
  }, 30_000);
});

/**
 * Two properties of rename and references, over every name in corpus/files and
 * in the workspaces of tests/fixtures/rename, at declarations and at uses, with
 * every file open, with one open and no cache, and with one open on the cache
 * an earlier session left:
 *
 * - a rename changes no program, with Pike as the judge, also when the new name
 *   is in use already, which is asked of a sample;
 * - what definition resolves, references find.
 *
 * Each sweep has lists of known failures in tools/lsp-audit/known-failures.
 * A new failure is a regression. A listed one that passes must be deleted from
 * the list in the same change, so that it cannot come back unseen.
 *
 * The sweeps are scripts of their own, run side by side: one after the other
 * they take four minutes.
 */

import { beforeAll, describe, expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { readWorkspace, SERVER_STATES, type ServerState } from "../../tools/lsp-audit/audit-session";
import { compareFailures, readKnownFailures, type Failures } from "../../tools/lsp-audit/known-failures";
import { sampleOf, type InverseSweep } from "../../tools/lsp-audit/reference-inverse-sweep";
import { disagreements, isExplained, refusals, withoutPikeHome, type RenameAnswer } from "../../tools/lsp-audit/rename-answers";
import {
  judgeRenames, programFiles, type Rename, type RenameSweep,
} from "../../tools/lsp-audit/rename-run-sweep";
import type { UsedNamesSweep } from "../../tools/lsp-audit/rename-used-names";
import { pikeAvailable } from "../helpers/pikeAvailable";

const ROOT = join(import.meta.dir, "../..");
const TOOLS = join(ROOT, "tools/lsp-audit");
const FIXTURES = ["--fixtures", join(ROOT, "tests/fixtures/rename")];
const SWEEP_TIMEOUT_MS = 480_000;

/** Run a sweep script and read what it wrote. */
async function runSweep<T>(script: string, args: string[]): Promise<T> {
  const out = join(mkdtempSync(join(tmpdir(), "sweep-")), "out.json");
  await promisify(execFile)(process.execPath, [join(TOOLS, script), ...args, "--out", out], { env: process.env });
  return JSON.parse(readFileSync(out, "utf8")) as T;
}

type Inverse = { sweeps: Partial<Record<ServerState, InverseSweep>>; failures: Record<"missing" | "listsDiffer", Failures> };

describe.skipIf(!pikeAvailable)("a rename changes no program, and definition and references agree", () => {
  let renames: { corpus: RenameSweep; fixtures: RenameSweep };
  let inverse: { corpus: Inverse[]; fixtures: Inverse };
  let usedNames: UsedNamesSweep[];
  beforeAll(async () => {
    const used = Promise.all([["--sample", "300"], [...FIXTURES, "--sample", "12", "--state", "later"]].map(args =>
      runSweep<UsedNamesSweep>("rename-used-names.ts", args)));
    const [corpus, fixtures, inverseFixtures, ...inverseCorpus] = await Promise.all([
      runSweep<RenameSweep>("rename-run-sweep.ts", []),
      runSweep<RenameSweep>("rename-run-sweep.ts", FIXTURES),
      runSweep<Inverse>("reference-inverse-sweep.ts", FIXTURES),
      ...SERVER_STATES.map(state => runSweep<Inverse>("reference-inverse-sweep.ts", ["--state", state])),
    ]);
    renames = { corpus, fixtures };
    inverse = { corpus: inverseCorpus, fixtures: inverseFixtures };
    usedNames = await used;
  }, SWEEP_TIMEOUT_MS);

  const expectKnown = (file: string, failures: Record<string, Failures>): void => {
    const known = readKnownFailures(join(TOOLS, "known-failures", file));
    for (const [list, found] of Object.entries(failures)) {
      expect({ list, ...compareFailures(found, known[list]) }).toEqual({ list, unlisted: {}, passing: [] });
    }
  };

  test("corpus renames that change a program, or are refused, are the known ones", () => {
    const { corpus } = renames;
    // Zero programs run would find zero failures.
    expect(corpus.programs).toBeGreaterThan(40);
    for (const state of SERVER_STATES) expect(corpus.states[state].renames).toBeGreaterThan(800);
    expect(corpus.ran).toBeGreaterThan(450);
    // Files that Pike rejects as they are, on purpose: nothing can judge an edit in them.
    expect(corpus.unjudged.filter(key => !/^(?:err-|inference-failure\.pike)/.test(key))).toEqual([]);
    expect(corpus.unjudged.length).toBeLessThanOrEqual(97);
    // It prints the time. Counting it reported nine sound renames as broken.
    expect(corpus.unstable).toContain("import-nested.pike");
    expectKnown("rename-run.json", corpus.failures);
  });

  test("so are those in the fixtures, where a program runs every edited file", () => {
    const { fixtures } = renames;
    expect(fixtures.programs).toBeGreaterThanOrEqual(40);
    for (const state of SERVER_STATES) expect(fixtures.states[state].renames).toBeGreaterThan(200);
    expect(fixtures.unjudged).toEqual([]);
    expect(fixtures.compiled).toBe(0);
    expectKnown("rename-fixtures.json", fixtures.failures);
  });

  test("a rename to a name in use changes no program, and few are refused without need", () => {
    for (const { asked, refused, unjudged, failures: { broken, needless } } of usedNames) {
      expect(asked).toBeGreaterThanOrEqual(300);
      expect(unjudged).toBeLessThan(asked / 10);
      expect(broken).toEqual({});
      // A sweep that never asks for a refusal proves nothing. Of 3,000 pairs 22% are refused, of these 300 a fifth.
      expect(refused).toBeGreaterThan(asked / 7);
      expect(Object.keys(needless).length).toBeLessThan(asked / 10);
    }
  });

  test("uses that definition resolves and references miss are the known ones", () => {
    const failures = { missing: {}, listsDiffer: {} };
    for (const { sweeps, failures: found } of inverse.corpus) {
      for (const sweep of Object.values(sweeps)) {
        expect(sweep.uses).toBeGreaterThan(700);
        expect(sweep.lists).toBeGreaterThan(400);
      }
      for (const list of ["missing", "listsDiffer"] as const) Object.assign(failures[list], found[list]);
    }
    expectKnown("reference-inverse.json", failures);
  });

  test("so are those in the fixtures", () => {
    for (const state of SERVER_STATES) expect(inverse.fixtures.sweeps[state]?.uses).toBeGreaterThan(300);
    expectKnown("reference-inverse-fixtures.json", inverse.fixtures.failures);
  });
});

describe("the sweeps themselves", () => {
  test("a list reports what is new, what fails in another way, and what passes", () => {
    expect(compareFailures({ a: "same", b: "", d: "timed out" }, { a: "same", c: "", d: "why" }))
      .toEqual({ unlisted: { b: "", d: "timed out" }, passing: ["c"] });
  });

  test("a refusal needs a reason, and each state the same answer", () => {
    const answer = (refusal: string | null, listed: string[] | null = null): Map<string, RenameAnswer> => new Map([["a.pike:1:5:f", {
      key: "a.pike:1:5:f", name: "f", refusal, listed: listed && new Set(listed),
      edits: new Map(refusal === null ? [["a.pike", [{ range: { start: { line: 0, character: 4 }, end: { line: 0, character: 5 } }, newText: "g" }]]] : []),
    }]]);
    const pike = 'Pike itself calls "f" by this name, and would no longer find it.';
    expect(isExplained(pike)).toBe(true);
    expect(refusals({ open: answer(pike), first: answer("timed out"), later: answer(pike) })).toEqual({
      refused: { "a.pike:1:5:f": pike }, unexplained: { "a.pike:1:5:f first": "timed out" },
    });
    expect(disagreements({ open: answer(null, ["a.pike:1:5", "b.pike:2:1"]), first: answer(null), later: answer(pike) })).toEqual({
      "a.pike:1:5:f": "only in references: b.pike:2:1; only in rename: -",
      "a.pike:1:5:f later": `${pike}; with every file open: edits a.pike:1:5`,
    });
  });

  test("a refusal reads the same wherever Pike is installed", () => {
    // CI has Pike in the runner's home, and the lists are compared word for word.
    const refusal = (home: string): string => `"JSON" is declared outside the workspace, in ${home}/lib/modules/Standards.pmod/JSON.pmod.`;
    expect(withoutPikeHome(refusal("/home/runner/.pike/pike/8.0.1116"))).toBe(withoutPikeHome(refusal("/usr/local/pike/8.0.1116")));
    expect(withoutPikeHome(refusal("/usr/local/pike/8.0.1116"))).toBe(refusal("<pike>"));
    expect(withoutPikeHome('"compile_string" is declared outside the workspace, in /opt/pike/lib/master.pike.')).toContain(" in <pike>/lib/master.pike.");
    // A file of the workspace keeps its place.
    const own = '"f" is declared outside the workspace, in /home/me/project/lib/helper.pike.';
    expect(withoutPikeHome(own)).toBe(own);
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
    const rename = (key: string, edits: Rename["edits"]): Rename => ({ key, name: "count", edits, states: ["open"] });
    const sweep = await judgeRenames(readWorkspace(root), [
      rename("partial", new Map([["lib.pike", [edit("lib.pike")]]])),
      rename("whole", new Map([...texts.keys()].map(file => [file, [edit(file)]]))),
      rename("elsewhere", new Map([["lib.pike", [edit("lib.pike", "int")]]])),
    ], 2);
    expect(sweep.unstable).toEqual(["clock.pike"]);
    expect(sweep.failures.broken).toEqual({
      partial: "user.pike: exit 1: user.pike:2:Undefined identifier count.",
      elsewhere: 'lib.pike: edit at 1:1 replaces "int c"',
    });
  }, 30_000);

  test.skipIf(!pikeAvailable)("what no program runs is compiled, and what does not compile is not judged", async () => {
    const root = join(mkdtempSync(join(tmpdir(), "rename-compile-")), "w");
    mkdirSync(root);
    writeFileSync(join(root, "lib.pike"), "int count() { return 1; }\nint twice() { return count() * 2; }\n");
    writeFileSync(join(root, "bad.pike"), "int count() { return nope; }\n");
    const edit = (line: number, character: number) =>
      ({ range: { start: { line, character }, end: { line, character: character + 5 } }, newText: "zqRenamed" });
    const sweep = await judgeRenames(readWorkspace(root), [
      { key: "partial", name: "count", edits: new Map([["lib.pike", [edit(0, 4)]]]), states: ["open"] },
      { key: "whole", name: "count", edits: new Map([["lib.pike", [edit(0, 4), edit(1, 21)]]]), states: ["open"] },
      { key: "bad", name: "count", edits: new Map([["bad.pike", [edit(0, 4)]]]), states: ["open"] },
    ], 2);
    expect({ ran: sweep.ran, compiled: sweep.compiled, unjudged: sweep.unjudged }).toEqual({ ran: 0, compiled: 2, unjudged: ["bad"] });
    expect(Object.keys(sweep.failures.broken)).toEqual(["partial"]);
  }, 30_000);
});

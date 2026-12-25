/**
 * The edit fuzzer: a bounded run on the real server, and proof that it sees
 * what it looks for.
 *
 * The run uses fixed seeds, so it does the same every time. A failure prints
 * the seed, the file and the shortest edits that still fail; replay it with
 *   bun tools/edit-fuzz/cli.ts --seed <seed> --runs 1
 * Fix it, or file an issue and list it in tools/edit-fuzz/known-failures.json.
 *
 * The proof is a set of small programs that each break one rule. The other
 * tests cover what a finding depends on: a script comes out the same for the
 * same seed, undoing it gives the original text, and shortening it keeps the
 * step that matters.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { TextDocument } from "vscode-languageserver-textdocument";
import { applyStep, makeScript, type Script } from "../../tools/edit-fuzz/edits";
import { describeFinding, Fuzzer, knownFailureFor, type KnownFailure } from "../../tools/edit-fuzz/fuzzer";
import knownFailures from "../../tools/edit-fuzz/known-failures.json";
import { minimise } from "../../tools/edit-fuzz/run";
import { FROM_SOURCE, type FailureKind } from "../../tools/edit-fuzz/server";
import { pikeAvailable } from "../helpers/pikeAvailable";

const CORPUS = resolve(import.meta.dir, "..", "..", "corpus", "files");
const FIRST_SEED = 1;
const SEEDS = 24;
/** No new seed is started after this, so that a slow machine ends within the minute. */
const RUN_MS_MAX = 35_000;

const scratch = mkdtempSync(join(tmpdir(), "edit-fuzz-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function fuzzer(command: string[], limits: { answerMsMax: number; quietMs: number; staleMsMax: number }, stepCount: number): Fuzzer {
  const { answerMsMax, ...rest } = limits;
  return new Fuzzer({ server: { command, root: CORPUS, scratch, answerMsMax }, limits: rest, stepCount, minimiseRunsMax: 25 });
}

test.skipIf(!pikeAvailable)("the server survives the fixed seeds", async () => {
  const run = fuzzer(FROM_SOURCE, { answerMsMax: 20_000, quietMs: 1_000, staleMsMax: 10_000 }, 25);
  const { runs, findings } = await run.run({ firstSeed: FIRST_SEED, runsMax: SEEDS, msMax: RUN_MS_MAX, jobs: 4 });
  expect(findings.filter(finding => !finding.known).map(describeFinding)).toEqual([]);
  expect(runs).toBeGreaterThan(0);
}, 120_000);

/** A server that answers null to everything, except where `onMessage` breaks a rule. */
function brokenServer(onMessage: string): string[] {
  return ["node", "-e", `
    let text = Buffer.alloc(0), edits = 0;
    const send = message => {
      const body = JSON.stringify({ jsonrpc: "2.0", ...message });
      process.stdout.write("Content-Length: " + Buffer.byteLength(body) + "\\r\\n\\r\\n" + body);
    };
    const answer = ({ id, method }) => {
      let result = method === "initialize" ? { capabilities: {} } : null;
      if (method.endsWith("/didChange")) edits++;
      ${onMessage}
      if (id !== undefined) send({ id, result });
      if (method === "exit") process.exit(0);
    };
    process.stdin.on("data", chunk => {
      text = Buffer.concat([text, chunk]);
      for (let match; (match = /^Content-Length: (\\d+)\\r\\n\\r\\n/.exec(text.toString("latin1")));) {
        const end = match[0].length + Number(match[1]);
        if (text.length < end) return;
        const message = JSON.parse(text.subarray(match[0].length, end));
        text = text.subarray(end);
        answer(message);
      }
    });`];
}

describe("a server that breaks a rule is found out", () => {
  const RULES: [string, string, FailureKind | null][] = [
    ["none", "", null],
    ["it dies", "if (edits === 3) process.exit(1);", "exit"],
    ["an internal error", `if (edits > 0 && method.endsWith("/hover")) return send({ id, error: { code: -32603, message: "oops" } });`, "internal-error"],
    ["an error in the log", `if (edits === 2) send({ method: "pike/log", params: { level: "ERROR", lines: ["[index] x"] } });`, "logged-error"],
    ["an unhandled rejection", `if (edits === 2) console.error("unhandledRejection: oops");`, "logged-error"],
    ["no answer", `if (edits > 0 && method.endsWith("/documentSymbol")) return;`, "timeout"],
    ["an answer that depends on the past", `if (method.endsWith("/foldingRange")) result = edits > 0 ? [1] : [];`, "stale-answer"],
  ];
  test.each(RULES)("%s", async (_, onMessage, kind) => {
    const run = fuzzer(brokenServer(onMessage), { answerMsMax: 500, quietMs: 1, staleMsMax: 50 }, 6);
    // Several, because a seed need not ask the question that shows it.
    for (const seed of [1, 2, 3]) {
      const failure = await run.runSeed(seed);
      if (failure || seed === 3) return expect(failure?.kind ?? null).toBe(kind);
    }
  }, 60_000);

  test("a refusal that the protocol allows is an answer", async () => {
    const refuses = `if (method.endsWith("/hover")) return send({ id, error: { code: -32801, message: "content modified" } });`;
    expect(await fuzzer(brokenServer(refuses), { answerMsMax: 2_000, quietMs: 1, staleMsMax: 50 }, 6).runSeed(1)).toBeNull();
  }, 60_000);
});

describe("scripts", () => {
  const TEXT = "// 漢字 😀\r\nint main() {\n  string s = \"a\\\"b\"; /* c */\n  return 0;\n}\n";

  test("a seed always gives the same script", () => {
    expect(makeScript(7, TEXT, 25)).toEqual(makeScript(7, TEXT, 25));
    expect(makeScript(7, TEXT, 25)).not.toEqual(makeScript(8, TEXT, 25));
  });

  test("the inverse edits give the original text back", () => {
    for (let seed = 1; seed <= 200; seed++) {
      // Without CRLF: a position cannot name the middle of one, so cutting it in two cannot be undone by edits.
      const original = TEXT.replaceAll("\r", "");
      const document = TextDocument.create("fuzz:", "pike", 1, original);
      const undo = makeScript(seed, original, 12).steps.filter(step => !step.edits.some(edit => edit.insert.includes("\r")))
        .flatMap(step => applyStep(document, step, 2).inverse.reverse()).reverse();
      for (const edit of undo) applyStep(document, { edits: [edit], asks: [] }, 3);
      expect(document.getText()).toBe(original);
    }
  });

  test("shortening keeps the step that matters", async () => {
    const steps = Array.from({ length: 20 }, (_, at) => ({ edits: [{ at, remove: 0, insert: "x" }], asks: [{ method: "textDocument/hover", at }] }));
    const failsStill = async ({ steps }: Script) => [4, 13].every(at => steps.some(step => step.edits[0].at === at));
    const short = await minimise({ steps, undo: "full" }, failsStill, 100);
    expect(short.steps.map(step => [step.edits[0].at, step.asks.length])).toEqual([[4, 0], [13, 0]]);
  });
});

describe("known failures", () => {
  const LISTED = knownFailures as KnownFailure[];

  test("each names an open question and how to see it", () => {
    for (const { issue, seed, file } of LISTED) {
      expect(issue).toMatch(/^https:\/\/github\.com\/TheSmuks\/pike-language-server\/issues\/\d+$/);
      expect(seed).toBeGreaterThan(0);
      if (!file.startsWith("roxen: ")) expect(existsSync(join(CORPUS, file))).toBe(true);
    }
  });

  test("match on the kind, the place and the text", () => {
    const list: KnownFailure[] = [{ issue: "i", kind: "logged-error", where: "worker", detail: "SIGSEGV", seed: 1, file: "a.pike" }];
    const failure = { kind: "logged-error" as const, where: "[worker] stderr", detail: "signal=SIGSEGV" };
    expect(knownFailureFor(failure, list)).toBe(list[0]);
    expect(knownFailureFor({ ...failure, detail: "signal=SIGABRT" }, list)).toBeUndefined();
    expect(knownFailureFor({ ...failure, kind: "timeout" }, list)).toBeUndefined();
  });
});

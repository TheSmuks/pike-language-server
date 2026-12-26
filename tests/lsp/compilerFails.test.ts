/**
 * When Pike fails, the file does not look clean, and the same failure is not
 * asked for again (#349, #373).
 *
 * Goal: a crash, a pause, an answer that is too long and a compile that gives
 * up without a word are all said in the file. Method: texts that make the real Pike fail each time, asked of
 * the worker and of a whole server.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DiagnosticManager } from "../../server/src/features/diagnosticManager";
import { PikeWorker, type DiagnoseResult } from "../../server/src/features/pikeWorker";
import { initParser } from "../../server/src/parser";
import { PIKE_BINARY, pikeAvailable } from "../helpers/pikeAvailable";
import { poll, startStdioServer, type StdioServer } from "../helpers/stdioClient";

/** Ends the compiler with SIGSEGV in Pike 8.0.1116 and 8.0.1956 alike. */
const CRASHES = ["class a h", "class b h", "class c h"];
const WORKER = { pikeBinaryPath: PIKE_BINARY, niceValue: 0, requestTimeoutMs: 20_000 };

let directory: string;
beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), "compiler-fails-"));
  await initParser();
});
afterAll(() => { rmSync(directory, { recursive: true, force: true }); });

interface Shown { code: string; message: string }
/** The last list of problems of a file that holds one with this code. */
const shownWith = (server: StdioServer, uri: string, code: string): Promise<Shown> => poll(() => {
  const published = server.notifications.filter(({ method, params }) => method === "textDocument/publishDiagnostics" && params.uri === uri);
  return (published.at(-1)?.params.diagnostics as Shown[] | undefined)?.find(shown => shown.code === code);
});

describe.skipIf(!pikeAvailable)("a text that crashes the compiler", () => {
  test("is not compiled again until it changes", async () => {
    const worker = new PikeWorker(WORKER);
    try {
      expect(await worker.diagnose(CRASHES[0], "/work/a.pike")).toMatchObject({ exit_code: 1, notAsked: expect.stringContaining("crashed on this text") });
      expect(worker.isAlive).toBe(false);
      // No process is started for it.
      expect(await worker.diagnose(CRASHES[0], "/work/a.pike")).toMatchObject({ notAsked: expect.stringContaining("crashed on this text") });
      expect(worker.isAlive).toBe(false);
      // Finished, it is a text like any other.
      expect(await worker.diagnose("class a { }", "/work/a.pike")).toMatchObject({ exit_code: 0, diagnostics: [] });
      // Another compile says nothing about it. A change on disk may.
      expect((await worker.diagnose(CRASHES[0], "/work/a.pike")).notAsked).toBeDefined();
      expect(worker.isAlive).toBe(true);
      worker.forgetAnswers();
      expect((await worker.diagnose(CRASHES[0], "/work/a.pike")).notAsked).toBeDefined();
      expect(worker.isAlive).toBe(false);
    } finally {
      worker.stop();
    }
  }, 60_000);

  test("says so in the file, and so does every file while Pike is paused", async () => {
    const server = await startStdioServer({ initialize: { initializationOptions: { pikeBinaryPath: PIKE_BINARY } } });
    try {
      for (const [index, text] of CRASHES.entries()) {
        const uri = `file:///work/crash${index}.pike`;
        server.open(uri, text);
        expect((await shownWith(server, uri, "file-not-compiled")).message).toContain("crashed on this text");
      }
      // Pike would say `Undefined identifier cuont.` here.
      server.open("file:///work/wrong.pike", "int main() { return cuont; }\n");
      expect((await shownWith(server, "file:///work/wrong.pike", "file-not-compiled")).message).toContain("paused");
    } finally {
      await server.stop();
    }
  }, 60_000);
});

test.skipIf(!pikeAvailable)("thousands of messages fit the answer, and an error is among them", async () => {
  const unused = Array.from({ length: 9_000 }, (_, index) => `  int unused_variable_number_${index};\n`).join("");
  const worker = new PikeWorker(WORKER);
  try {
    const result = await worker.diagnose(`int main() {\n${unused}  return cuont;\n}\n`, "/work/long.pike");
    expect(result).toMatchObject({ truncated: true });
    expect(result.diagnostics[0]).toMatchObject({ line: 9_002, severity: "error" });
    const warned = await worker.diagnose(`int main() {\n${unused}  return 0;\n}\n`, "/work/long.pike");
    expect(warned).toMatchObject({ exit_code: 0, truncated: true });
    expect(warned.diagnostics.length).toBeGreaterThan(1_000);
    expect(warned.diagnostics[0]).toMatchObject({ line: 2, severity: "warning" });
  } finally {
    worker.stop();
  }
}, 60_000);

describe("a compile without an answer", () => {
  const URI = "file:///work/silent.pike";
  /** What the user is shown, one list for each time, when Pike answers with `results` in turn. */
  async function shownFor(results: Array<DiagnoseResult | Error>, count: number): Promise<string[][]> {
    const published: string[][] = [];
    const document = { uri: URI, version: 1, getText: () => "int a;\n" };
    const manager = new DiagnosticManager({
      worker: { diagnose: async () => { const result = results.shift(); if (result instanceof Error) throw result; return result; } },
      documents: { get: () => document, all: () => [document] },
      connection: {
        sendDiagnostics: ({ diagnostics }: { diagnostics: Shown[] }) => { published.push(diagnostics.map(one => one.message)); },
        sendNotification: () => {}, console: { error: () => {}, warn: () => {}, info: () => {}, log: () => {} },
      },
      index: { pikePaths: { modulePaths: [], includePaths: [], programPaths: [] }, getDependents: () => new Set(), getFile: () => null },
      pikeCache: new Map(), cacheSet: () => {}, debounceMs: 5, staleMs: 10_000,
    } as never);
    manager.onDidSave(URI);
    await poll(() => published.length >= count ? true : null);
    manager.dispose();
    return published;
  }
  const FAILED: DiagnoseResult = { diagnostics: [], exit_code: 1, timedOut: false };

  test("is said when Pike gave up without a message", async () => {
    expect(await shownFor([FAILED], 1)).toEqual([[expect.stringContaining("gave up without an error message")]]);
  });

  test("is said when the request failed", async () => {
    expect(await shownFor([new Error("the pipe broke")], 1)).toEqual([[expect.stringContaining("the pipe broke")]]);
  });

  test("is asked for again when the pause is over", async () => {
    expect(await shownFor([{ ...FAILED, notAsked: "paused", askAgainInMs: 5 }, { ...FAILED, exit_code: 0 }], 2)).toEqual([["paused"], []]);
  });
});

test("a Pike process that ignores SIGTERM is killed", async () => {
  const pike = join(directory, "ignores");
  writeFileSync(pike, "#!/bin/sh\ntrap '' TERM\necho ready >&2\nwhile read -r line; do :; done\nwhile :; do sleep 0.1; done\n");
  chmodSync(pike, 0o755);
  const worker = new PikeWorker({ ...WORKER, pikeBinaryPath: pike });
  const waiting = worker.ping().catch(() => {});
  const { proc } = worker as unknown as { proc: import("node:child_process").ChildProcess };
  // Before that line the trap is not set.
  await new Promise(resolve => proc.stderr!.once("data", resolve));
  worker.stop();
  await waiting;
  expect(await poll(() => proc.signalCode)).toBe("SIGKILL");
}, 30_000);

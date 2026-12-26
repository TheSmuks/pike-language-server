/**
 * When Pike fails, the file does not look clean, and the same failure is not
 * asked for again (#349, #342, #373).
 *
 * Goal: a crash, a pause, an answer that is too long and a compile that gives
 * up without a word are all said in the file. Method: each failure is made to
 * happen and asked of the worker, and of a whole server where the user sees it.
 * Where the real Pike fails only in some runs, a stand-in does (standInPike.ts).
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DiagnosticManager } from "../../server/src/features/diagnosticManager";
import { PikeWorker, type DiagnoseResult } from "../../server/src/features/pikeWorker";
import { initParser } from "../../server/src/parser";
import { PIKE_BINARY, pikeAvailable } from "../helpers/pikeAvailable";
import { standInPike, type StandInPike } from "../helpers/standInPike";
import { poll, startStdioServer, type StdioServer } from "../helpers/stdioClient";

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

describe("a text that crashes the compiler", () => {
  const compiled = (pike: StandInPike): number => pike.asked().filter(({ method }) => method === "diagnose").length;

  test("is not compiled again until it or a file on disk changes", async () => {
    const pike = standInPike(mkdtempSync(join(directory, "crash-")));
    const worker = new PikeWorker({ ...WORKER, pikeBinaryPath: pike.path });
    const crashed = { exit_code: 1, notAsked: expect.stringContaining("crashed on this text") };
    try {
      expect(await worker.diagnose("class a CRASH", "/work/a.pike")).toMatchObject(crashed);
      expect(await worker.diagnose("class a CRASH", "/work/a.pike")).toMatchObject(crashed);
      expect(compiled(pike)).toBe(1);
      expect(await worker.diagnose("class a { }", "/work/a.pike")).toMatchObject({ exit_code: 0, diagnostics: [] });
      // Another compile says nothing about it.
      expect(await worker.diagnose("class a CRASH", "/work/a.pike")).toMatchObject(crashed);
      expect(compiled(pike)).toBe(2);
      worker.forgetAnswers();
      expect(await worker.diagnose("class a CRASH", "/work/a.pike")).toMatchObject(crashed);
      expect(compiled(pike)).toBe(3);
    } finally {
      worker.stop();
    }
  }, 30_000);

  test("says so in the file, and so does every file while Pike is paused", async () => {
    const pike = standInPike(mkdtempSync(join(directory, "paused-")));
    const server = await startStdioServer({ initialize: { initializationOptions: { pikeBinaryPath: pike.path } } });
    try {
      for (const name of ["a", "b", "c"]) {
        const uri = `file:///work/${name}.pike`;
        server.open(uri, `class ${name} CRASH`);
        // The third may be paused already: a text is compiled again when the start has found the module paths.
        expect((await shownWith(server, uri, "file-not-compiled")).message).toMatch(/crashed on this text|paused/);
      }
      server.open("file:///work/other.pike", "int a;\n");
      expect((await shownWith(server, "file:///work/other.pike", "file-not-compiled")).message).toContain("paused");
    } finally {
      await server.stop();
    }
  }, 60_000);
});

test.skipIf(!pikeAvailable)("thousands of messages fit the answer, and an error is among them", async () => {
  // One function for each: Pike allows 255 variables in one.
  const unused = Array.from({ length: 9_000 }, (_, index) => `void f${index}() { int unused_variable_number_${index}; }\n`).join("");
  const worker = new PikeWorker(WORKER);
  try {
    const warned = await worker.diagnose(unused, "/work/long.pike");
    expect(warned).toMatchObject({ exit_code: 0, truncated: true });
    expect(warned.diagnostics.length).toBeGreaterThan(1_000);
    expect(warned.diagnostics[0]).toMatchObject({ line: 1, severity: "warning" });
    const failed = await worker.diagnose(`${unused}int main() { return cuont; }\n`, "/work/long.pike");
    expect(failed.diagnostics[0]).toMatchObject({ line: 9_001, severity: "error" });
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

describe("a module that hangs while it loads", () => {
  test("is not asked for again until something changes", async () => {
    const pike = standInPike(mkdtempSync(join(directory, "resolve-")));
    const worker = new PikeWorker({ ...WORKER, pikeBinaryPath: pike.path, requestTimeoutMs: 300 });
    const timesAsked = () => pike.asked().filter(({ method }) => method === "resolve").length;
    try {
      expect(await worker.resolve("Sql.HANG")).toEqual({ resolved: false, error: "Timeout" });
      expect(await worker.resolve("Sql.HANG")).toEqual({ resolved: false, error: "Timeout" });
      expect(timesAsked()).toBe(1);
      worker.forgetAnswers();
      await worker.resolve("Sql.HANG");
      expect(timesAsked()).toBe(2);
    } finally {
      worker.stop();
    }
  });

  test("does not hold a completion", async () => {
    const pike = standInPike(mkdtempSync(join(directory, "completion-")));
    const server = await startStdioServer({ initialize: { initializationOptions: { pikeBinaryPath: pike.path } } });
    try {
      const text = "int main() { Sql.HANG db; db->; }\n";
      server.open("file:///work/c.pike", text);
      const answer = await server.client.sendRequest<{ isIncomplete: boolean }>("textDocument/completion", {
        textDocument: { uri: "file:///work/c.pike" }, position: { line: 0, character: text.indexOf("->") + 2 },
      });
      // The worker still has the question. After its time limit it would have said that there is nothing.
      expect(pike.asked().filter(({ method }) => method === "resolve")).toHaveLength(1);
      expect(answer.isIncomplete).toBe(true);
    } finally {
      await server.stop();
    }
  }, 30_000);
});

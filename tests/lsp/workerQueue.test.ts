/**
 * What waits for the Pike worker can still be overtaken and withdrawn.
 *
 * Goal: a request the user waits for goes before queued background work, and
 * one that nobody waits for any more is never compiled.
 *
 * Method: the first compile takes a moment (`sleep` in a static assertion).
 * What is asked meanwhile must be answered in order of priority. A compile that
 * writes a file shows whether a withdrawn request was run.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CancellationTokenSource } from "vscode-languageserver/node";
import { PikeWorker } from "../../server/src/features/pikeWorker";
import { pikeAvailable } from "../helpers/pikeAvailable";

const SLOW = 'int slow() { _Static_assert((sleep(0.3), 1), ""); }\n';
/** Long enough for what is not held back to be written to the worker; SLOW is still compiling. */
const SOON_MS = 50;
const PLACE = { line: 0, character: 11 };

let root: string;
let worker: PikeWorker;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "worker-queue-"));
  worker = new PikeWorker();
  if (pikeAvailable) await worker.ping();
});
afterAll(() => {
  worker.stop();
  rmSync(root, { recursive: true, force: true });
});

const typeOf = (expression: string, before = "", token = new CancellationTokenSource().token) => worker.typeAt(
  `mixed v0 = ${expression};\n${before}`, PLACE, expression, { file: join(root, "a.pike") }, token);

describe.skipIf(!pikeAvailable)("requests that wait for the worker", () => {
  test("an interactive one goes before the background ones", async () => {
    const answered: string[] = [];
    const running = worker.diagnose(SLOW, join(root, "slow.pike")).then(() => answered.push("running"));
    const queued = [1, 2, 3].map(n =>
      worker.diagnose(`int queued${n};\n`, join(root, `queued${n}.pike`)).then(() => answered.push(`background ${n}`)));
    await Bun.sleep(SOON_MS);
    const asked = typeOf('({ "" })').then(() => answered.push("interactive"));
    await Promise.all([running, ...queued, asked]);
    expect(answered).toEqual(["running", "interactive", "background 1", "background 2", "background 3"]);
  });

  test("a withdrawn one is never compiled", async () => {
    const marker = join(root, "compiled");
    const compiles = `int f() { _Static_assert(Stdio.write_file("${marker}", "x"), ""); }\n`;
    const running = worker.diagnose(SLOW, join(root, "slow.pike"));
    const source = new CancellationTokenSource();
    const withdrawn = typeOf("({ 1 })", compiles, source.token);
    withdrawn.catch(() => {});
    await Bun.sleep(SOON_MS);
    source.cancel();
    await running;
    await expect(withdrawn).rejects.toThrow("cancelled");
    expect((await typeOf("({ 2 })")).status).toBe("typed");
    expect(existsSync(marker)).toBe(false);
    // The same request, not withdrawn, is.
    await typeOf("({ 1 })", compiles);
    expect(existsSync(marker)).toBe(true);
  });

  // Compiles of 100 ms, two of them always waiting: more than the worker can do.
  test("a background one is answered while interactive ones keep coming", async () => {
    const own = new PikeWorker({ requestTimeoutMs: 1_500, backgroundWaitMsMax: 300 });
    const warnings: string[] = [];
    own.setWarningHandler((context) => { warnings.push(context); });
    let isDone = false;
    let hovers = 0;
    const hover = async (): Promise<void> => {
      for (; !isDone && hovers < 60; ) {
        const expression = `({ lambda() { _Static_assert((sleep(0.1), ${++hovers}), ""); return 1; }() })`;
        await own.typeAt(`mixed v0 = ${expression};\n`, PLACE, expression, { file: join(root, "a.pike") });
      }
    };
    try {
      await own.ping();
      const asked = [hover(), hover()];
      const { diagnostics, timedOut } = await own.diagnose("int x = zork;\n", join(root, "waits.pike"));
      const before = hovers;
      isDone = true;
      await Promise.all(asked);
      expect(timedOut).toBeFalsy();
      expect(diagnostics.map(({ message }) => message)).toContain("Undefined identifier zork.");
      expect(before).toBeLessThan(15);
      expect(warnings).toEqual([]);
    } finally {
      own.stop();
    }
  }, 15_000);

  test("a crowd of overdue ones lets the interactive ones in between", async () => {
    const own = new PikeWorker({ backgroundWaitMsMax: 0 });
    try {
      await own.ping();
      const answered: string[] = [];
      const running = own.diagnose(SLOW, join(root, "slow.pike"));
      const queued = [1, 2, 3].map(n =>
        own.diagnose(`int queued${n};\n`, join(root, `queued${n}.pike`)).then(() => answered.push(`background ${n}`)));
      await Bun.sleep(SOON_MS);
      const asked = [1, 2].map(n => own.typeAt(`mixed v0 = ${n};\n`, PLACE, `${n}`, { file: join(root, "a.pike") })
        .then(() => answered.push(`interactive ${n}`)));
      await Promise.all([running, ...queued, ...asked]);
      expect(answered).toEqual(["background 1", "interactive 1", "background 2", "interactive 2", "background 3"]);
    } finally {
      own.stop();
    }
  });

  test("the time limit is for the compile, not for the wait before it", async () => {
    const own = new PikeWorker({ requestTimeoutMs: 700 });
    try {
      await own.ping();
      // Three compiles of 0.3 s: the last is done after 0.9 s.
      const results = await Promise.all([1, 2, 3].map(n => own.diagnose(SLOW, join(root, `slow${n}.pike`))));
      expect(results.map(({ timedOut }) => timedOut ?? false)).toEqual([false, false, false]);
    } finally {
      own.stop();
    }
  });
  test("the worker goes on after a request that timed out", async () => {
    const impatient = new PikeWorker({ requestTimeoutMs: 400 });
    try {
      await impatient.ping();
      const hanging = impatient.diagnose('int f() { _Static_assert((sleep(3), 1), ""); }\n', join(root, "hang.pike"));
      const queued = impatient.diagnose("int x = zork;\n", join(root, "queued.pike"));
      expect((await hanging).timedOut).toBe(true);
      // Queued behind it, and answered by the next process.
      expect((await queued).diagnostics.map(({ message }) => message)).toContain("Undefined identifier zork.");
      expect((await impatient.ping()).status).toBe("ok");
    } finally {
      impatient.stop();
    }
  });

  test("a question that hung is not asked again", async () => {
    const impatient = new PikeWorker({ requestTimeoutMs: 400 });
    const expression = '({ lambda() { _Static_assert((sleep(3), 1), ""); return 1; }() })';
    const ask = () => impatient.typeAt(`mixed v0 = ${expression};\n`, PLACE, expression, { file: join(root, "a.pike") });
    try {
      await impatient.ping();
      expect(await ask()).toEqual({ status: "timedOut" });
      const start = performance.now();
      expect(await ask()).toEqual({ status: "timedOut" });
      expect(performance.now() - start).toBeLessThan(100);
    } finally {
      impatient.stop();
    }
  });

  test("a question asked twice is compiled once", async () => {
    const running = worker.diagnose(SLOW, join(root, "slow.pike"));
    await Bun.sleep(SOON_MS);
    const before = worker.currentRequestCount;
    const answers = await Promise.all([typeOf("({ 3 })"), typeOf("({ 3 })"), running]);
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[0].status).toBe("typed");
    expect(worker.currentRequestCount).toBe(before + 1);
  });

  test("of those nobody waits for any more only the last is compiled", async () => {
    const compiled = (n: number): string => join(root, `late${n}`);
    const running = worker.diagnose(SLOW, join(root, "slow.pike"));
    for (const n of [1, 2, 3]) {
      const question = new CancellationTokenSource();
      typeOf(`({ "late${n}" })`, `int f() { _Static_assert(Stdio.write_file("${compiled(n)}", "x"), ""); }\n`, question.token).catch(() => {});
      worker.keepLate(question);
    }
    await running;
    await worker.ping();
    expect([1, 2, 3].map(n => existsSync(compiled(n)))).toEqual([false, false, true]);
  });

  // Killed, as by the kernel when memory runs out.
  test("one is not lost when the process dies before it was sent", async () => {
    const own = new PikeWorker();
    try {
      await own.ping();
      const running = own.diagnose(SLOW, join(root, "slow.pike"));
      const queued = own.diagnose("int x = zork;\n", join(root, "queued.pike"));
      await Bun.sleep(SOON_MS);
      (own as unknown as { proc: { kill(signal: string): void } }).proc.kill("SIGKILL");
      await expect(running).rejects.toThrow("exited");
      expect((await queued).diagnostics.map(({ message }) => message)).toContain("Undefined identifier zork.");
    } finally {
      own.stop();
    }
  });

  test("nor when the process is gone and nobody has noticed yet", async () => {
    const own = new PikeWorker();
    try {
      await own.ping();
      const { pid } = (own as unknown as { proc: { pid: number } }).proc;
      process.kill(pid, "SIGKILL");
      Bun.sleepSync(SOON_MS); // No event is delivered meanwhile.
      const lost = own.diagnose("int x = zork;\n", join(root, "lost.pike"));
      const queued = own.diagnose("int x = zork;\n", join(root, "queued.pike"));
      await expect(lost).rejects.toThrow();
      expect((await queued).diagnostics.map(({ message }) => message)).toContain("Undefined identifier zork.");
    } finally {
      own.stop();
    }
  });

  test("the process that replaced another ends when it is idle, too", async () => {
    const own = new PikeWorker({ maxRequestsBeforeRestart: 1, idleTimeoutMs: 400 });
    try {
      await own.ping();
      await own.ping(); // Answered by the second process.
      expect(own.isAlive).toBe(true);
      await Bun.sleep(800);
      expect(own.isAlive).toBe(false);
    } finally {
      own.stop();
    }
  });

  test("every one gets an answer when the worker is stopped", async () => {
    const own = new PikeWorker();
    await own.ping();
    const asked = [1, 2, 3].map(n => own.diagnose(SLOW, join(root, `slow${n}.pike`)));
    own.stop();
    const outcomes = await Promise.allSettled(asked);
    expect(outcomes.map(outcome => outcome.status === "rejected" && String(outcome.reason)))
      .toEqual(["Error: Pike worker stopped", "Error: Pike worker stopped", "Error: Pike worker stopped"]);
  });
});

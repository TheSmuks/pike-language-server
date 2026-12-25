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

  test("the worker goes on after a request that timed out", async () => {
    const impatient = new PikeWorker({ requestTimeoutMs: 400 });
    try {
      await impatient.ping();
      const hanging = impatient.diagnose('int f() { _Static_assert((sleep(3), 1), ""); }\n', join(root, "hang.pike"));
      expect((await hanging).timedOut).toBe(true);
      expect((await impatient.ping()).status).toBe("ok");
    } finally {
      impatient.stop();
    }
  });
});

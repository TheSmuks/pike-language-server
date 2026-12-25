/**
 * A Pike worker that dies with a request still in the pipe (#381).
 *
 * The write to its stdin then fails after `write()` has returned, as an `error`
 * event of the stream. Without a listener that is an uncaughtException, which
 * serverLifecycle turns into process.exit(1): the whole server was gone.
 *
 * Bun does not emit the event, and the server runs under Node. So each program
 * is bundled and run by `node`; what it prints is what the test looks at.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../..");
const FEATURES = join(ROOT, "server/src/features");

let directory: string;
beforeAll(() => { directory = mkdtempSync(join(tmpdir(), "worker-dies-")); });
afterAll(() => { rmSync(directory, { recursive: true, force: true }); });

function runInNode(program: string): string {
  const source = join(directory, "program.ts");
  const bundle = join(directory, "program.mjs");
  writeFileSync(source, `
    import { setPikeTrust } from ${JSON.stringify(join(FEATURES, "pikeTrust"))};
    setPikeTrust("full");
    process.on("uncaughtException", (error) => { console.log("UNCAUGHT", error.message); process.exit(1); });
    ${program}
  `);
  execFileSync(join(ROOT, "node_modules/.bin/esbuild"), [
    source, "--bundle", "--platform=node", "--format=esm", `--outfile=${bundle}`, "--log-level=error",
    "--banner:js=import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  ]);
  const { stdout, stderr } = spawnSync("node", [bundle], { encoding: "utf8", env: process.env, timeout: 20_000 });
  return (stdout + stderr).trim();
}

describe("a worker that dies with a request in the pipe", () => {
  test("does not take the server with it", () => {
    // `sleep` never reads, as a worker that is busy compiling.
    expect(runInNode(`
      import { trySpawnWorker, writeToWorkerStdin } from ${JSON.stringify(join(FEATURES, "pikeWorkerSpawn"))};
      const { proc } = trySpawnWorker("sleep", ["60"], "/", process.env);
      for (let i = 0; i < 32; i++) await writeToWorkerStdin(proc, "x".repeat(5000));
      const exited = new Promise((resolve) => proc.once("close", resolve));
      proc.kill("SIGKILL");
      await exited;
      console.log("alive");
    `)).toBe("alive");
  }, 30_000);

  test("rejects the request that waits, and answers the next one", () => {
    // Answers one request, stops reading, and is gone half a second later. The
    // second request is written in between: its error is that of the write or
    // that of the exit, whichever Node sees first. The third gets a fresh process.
    const pike = join(directory, "one-answer");
    writeFileSync(pike, `#!/bin/sh
read -r request
id=$(printf '%s' "$request" | sed 's/.*"id":\\([0-9]*\\).*/\\1/')
exec 0<&-
echo "{\\"id\\":$id,\\"result\\":{\\"status\\":\\"ok\\",\\"pike_version\\":\\"$id\\"}}"
sleep 0.5
exit 1
`);
    chmodSync(pike, 0o755);
    // The bundle looks for the Pike runtime beside itself.
    mkdirSync(join(directory, "pike"), { recursive: true });
    writeFileSync(join(directory, "pike", "worker.pike"), "");

    expect(runInNode(`
      import { PikeWorker } from ${JSON.stringify(join(FEATURES, "pikeWorker"))};
      const worker = new PikeWorker({ pikeBinaryPath: ${JSON.stringify(pike)}, niceValue: 0, requestTimeoutMs: 15000 });
      const outcome = () => worker.ping().then(({ status }) => status, ({ message }) => message);
      const outcomes = [await outcome(), await outcome()];
      while (worker.isAlive) await new Promise((resolve) => setTimeout(resolve, 20));
      console.log([...outcomes, await outcome()].join(" | "));
      process.exit(0);
    `)).toMatch(/^ok \| (write EPIPE|Pike worker exited \(code=1, signal=null\)) \| ok$/);
  }, 30_000);
});

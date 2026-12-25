#!/usr/bin/env bun
/**
 * How long do diagnostics, hover and completion wait for the Pike worker?
 *
 * The worker compiles one text at a time, so whoever goes first makes the other
 * wait (tools/perf/library-requests.mjs measures what the requests cost). Every
 * compile here takes a set time: a `sleep` in a static assertion, which uses no
 * CPU, so the numbers are those of the order and hardly depend on the machine.
 *
 * - worker:  a diagnose behind two interactive compiles that are always waiting.
 * - pointer: an error typed into one document while the pointer moves over
 *            others. Time from the edit to the published error, with the 500 ms
 *            of debounce, and the hovers that were not cancelled.
 * - busy:    hover and completion, one after the other, while three diagnoses
 *            are always waiting. `typed` counts the answers that came from the
 *            compiler within the server's limit.
 *
 *   bun tools/perf/worker-wait.ts <repo> <compile ms> <scratch>
 *
 * <repo> is the checkout whose sources run; it needs node_modules. Run an old
 * and a new checkout at the same time to compare them. Prints one JSON object.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { CancellationTokenSource } from "vscode-languageserver/node";

const WORKER_SAMPLES = 10;
const POINTER_SAMPLES = 8;
/** The Pike process is replaced after 100 requests: a few of these meet that, fewer than 5 %. */
const BUSY_SAMPLES = 80;
/** An error that takes longer is counted as not shown. */
const SHOWN_MS_MAX = 6_000;
const BUSY_DIAGNOSES = 3;

const repo = resolve(process.argv[2] ?? "");
const compileMs = Number(process.argv[3]);
const scratch = process.argv[4];
if (!scratch || !(compileMs > 0)) {
  console.error("usage: worker-wait.ts <repo> <compile ms> <scratch>");
  process.exit(2);
}
/** The pointer rests on something new a little more often than Pike can answer. */
const pointerEveryMs = Math.max(100, compileMs * 0.4);

const folder = mkdtempSync(join(resolve(scratch), "worker-wait-"));
// The server runs in this process: not with the index cache of the user.
process.env.XDG_CACHE_HOME = join(folder, "cache");

const { PikeWorker } = await import(join(repo, "server/src/features/pikeWorker"));
const { createTestServer } = await import(join(repo, "tests/lsp/helpers"));

let compiles = 0;
/** Never the same twice, so that no cache answers. */
const slowAssertion = (): string => `_Static_assert((sleep(${compileMs / 1000}), ${++compiles}), "");`;
const slowDeclaration = (): string => `int slow() { ${slowAssertion()} }\n`;

function spread(ms: (number | null)[]): Record<string, number | null> {
  const shown = ms.filter(value => value !== null).sort((a, b) => a - b);
  const at = (part: number): number | null =>
    shown.length > 0 ? Math.round(shown[Math.min(shown.length - 1, Math.floor(shown.length * part))]) : null;
  return { n: ms.length, missing: ms.length - shown.length, p50: at(0.5), p95: at(0.95), max: at(1) };
}

async function timed(action: () => Promise<unknown>): Promise<number> {
  const start = performance.now();
  await action();
  return performance.now() - start;
}

async function measureWorker(): Promise<unknown> {
  const worker = new PikeWorker();
  await worker.ping();
  let isDone = false;
  const interactive = async (): Promise<void> => {
    while (!isDone) await worker.enqueue("diagnose", { source: slowDeclaration(), file: "/nowhere/hover.pike" }, undefined, 0);
  };
  const running = [interactive(), interactive()];
  const waits: (number | null)[] = [];
  for (let sample = 0; sample < WORKER_SAMPLES; sample++) {
    // At another moment of the running compile each time.
    await Bun.sleep(compileMs * (sample / WORKER_SAMPLES));
    let hasTimedOut = false;
    const ms = await timed(async () => {
      hasTimedOut = (await worker.diagnose(`int x = zork${sample};\n`, "/nowhere/error.pike")).timedOut ?? false;
    });
    waits.push(hasTimedOut ? null : ms);
  }
  isDone = true;
  await Promise.allSettled(running);
  worker.stop();
  return spread(waits);
}

async function measureServer(folder: string): Promise<{ pointer: unknown; busy: unknown }> {
  const server = await createTestServer({
    rootUri: pathToFileURL(folder).href, initializationOptions: { diagnosticMode: "realtime" },
  });
  const { worker } = server.server.context;
  await worker.ping();
  const uriOf = (name: string): string => pathToFileURL(join(folder, name)).href;
  // The documents under the pointer have been diagnosed long ago.
  const diagnose = worker.diagnose.bind(worker);
  worker.diagnose = (source: string, file: string, ...rest: unknown[]) =>
    file.includes("seen") ? Promise.resolve({ diagnostics: [], exit_code: 0 }) : diagnose(source, file, ...rest);
  try {
    return { pointer: await measurePointer(server, uriOf), busy: await measureBusy(server, uriOf, diagnose) };
  } finally {
    await server.teardown();
  }
}

// The harness has no type here: it comes from the checkout under test.
async function measurePointer(server: any, uriOf: (name: string) => string): Promise<unknown> {
  const uri = uriOf("edited.pike");
  let expected = "";
  let shown: (() => void) | null = null;
  server.client.onNotification("textDocument/publishDiagnostics", (published: any) => {
    if (published.uri === uri && published.diagnostics.some((d: any) => d.message.includes(expected))) shown?.();
  });
  const hovers: number[] = [];
  let cancelled = 0;
  let under: CancellationTokenSource | null = null;
  let places = 0;
  const movePointer = (): void => {
    under?.cancel();
    under = new CancellationTokenSource();
    const { token } = under;
    const place = server.openDoc(uriOf(`seen${++places}.pike`), `mixed v = ({ lambda() { ${slowAssertion()} return 1; }() });\n`);
    const start = performance.now();
    server.client.sendRequest("textDocument/hover", { textDocument: { uri: place }, position: { line: 0, character: 6 } }, token)
      .catch(() => null)
      .then((answer: unknown) => { if (answer) hovers.push(performance.now() - start); else cancelled++; });
  };
  server.openDoc(uri, "int main() { return 0; }\n");
  await Bun.sleep(1_000);
  const pointer = setInterval(movePointer, pointerEveryMs);
  const errors: (number | null)[] = [];
  for (let sample = 0; sample < POINTER_SAMPLES; sample++) {
    await Bun.sleep(pointerEveryMs * (1 + sample / POINTER_SAMPLES));
    expected = `Got: string(${97 + sample}..`;
    const seen = new Promise<boolean>(done => { shown = () => done(true); });
    const ms = await timed(async () => {
      server.client.sendNotification("textDocument/didChange", {
        textDocument: { uri, version: sample + 2 },
        contentChanges: [{ text: `int main() { int x = "${String.fromCharCode(97 + sample)}"; return x; }\n` }],
      });
      await Promise.race([seen, Bun.sleep(SHOWN_MS_MAX)]);
    });
    errors.push(ms < SHOWN_MS_MAX ? ms : null);
  }
  clearInterval(pointer);
  await Bun.sleep(1_000);
  return { everyMs: pointerEveryMs, error: spread(errors), hover: spread(hovers), cancelled };
}

async function measureBusy(
  server: any, uriOf: (name: string) => string, diagnose: (source: string, file: string) => Promise<unknown>,
): Promise<unknown> {
  let isDone = false;
  const diagnoses = Array.from({ length: BUSY_DIAGNOSES }, async (_, n) => {
    while (!isDone) await diagnose(slowDeclaration(), `/nowhere/busy${n}.pike`);
  });
  const waits = { hover: [] as number[], completion: [] as number[] };
  const typed = { hover: 0, completion: 0 };
  for (let sample = 0; sample < BUSY_SAMPLES; sample++) {
    const method = sample % 2 === 0 ? "hover" : "completion";
    await Bun.sleep(50 + (compileMs * (sample % 7)) / 7);
    const [text, character] = method === "hover"
      ? [`mixed v = ({ ${sample} })[0];\n`, 6]
      : [`class C { int age; } array(C) a = ({}); void f${sample}() { (a + a)[0]->; }\n`, 0];
    const uri = server.openDoc(uriOf(`seenBusy${sample}.pike`), text);
    let answer: any;
    waits[method].push(await timed(async () => {
      answer = await server.client.sendRequest(`textDocument/${method}`, {
        textDocument: { uri }, position: { line: 0, character: character || String(text).indexOf("->") + 2 },
      });
    }));
    const isTyped = method === "hover"
      ? JSON.stringify(answer).includes("Inferred")
      : (answer?.items ?? []).some((item: any) => item.label === "age");
    if (isTyped) typed[method]++;
  }
  isDone = true;
  await Promise.allSettled(diagnoses);
  return {
    hover: { ...spread(waits.hover), typed: typed.hover },
    completion: { ...spread(waits.completion), typed: typed.completion },
  };
}

try {
  const [worker, server] = [await measureWorker(), await measureServer(folder)];
  console.log(JSON.stringify({ compileMs, worker, ...server }));
} finally {
  rmSync(folder, { recursive: true, force: true });
}
process.exit(0);

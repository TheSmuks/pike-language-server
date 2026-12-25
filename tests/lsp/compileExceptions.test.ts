/**
 * An exception that the compiled text causes is a mistake in that text, not in
 * the server: nothing about it goes to the log (#348).
 *
 * Pike's master prints a backtrace for it when the compile handler does not
 * take it, and the server logs what the worker prints as its own error. The
 * messages about the text must stay as they are. A separate `pike` says what
 * they are, each on its line, for both ways into the compiler.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PikeWorker } from "../../server/src/features/pikeWorker";
import { setPikeTrust } from "../../server/src/features/pikeTrust";
import { PIKE_BINARY, pikeAvailable } from "../helpers/pikeAvailable";

const TEXTS: [string, string][] = [
  ["an inherit of a program that does not exist", 'inherit "no_such_file";\nint main() { return 0; }\n'],
  ["a type of a program that does not exist", 'object("no_such_file") value;\n'],
  ["an #if that cannot be computed", '#if ("a" - 1) > 0\nint x;\n#endif\n'],
  ["a constant that cannot be computed", 'constant c = (program)"no_such_file";\n'],
  ["an index of a type", "constant t = typeof(1);\nint x = t.s;\n"],
  // An error of compile() has no backtrace, and its own message must be reported.
  ["an inherit of a program that does not compile", 'inherit "broken.pike";\n'],
];

let folder: string;
let file: string;
beforeAll(() => {
  setPikeTrust("full");
  folder = mkdtempSync(join(tmpdir(), "compile-exceptions-"));
  file = join(folder, "asked.pike");
  writeFileSync(join(folder, "broken.pike"), "int x = nope;\n");
});
afterAll(() => { rmSync(folder, { recursive: true, force: true }); });

/** What the worker did with `ask`, and everything it printed until it ended. */
async function printedBy<T>(ask: (worker: PikeWorker) => Promise<T>): Promise<{ answer: T; printed: string[] }> {
  const worker = new PikeWorker({ pikeBinaryPath: PIKE_BINARY });
  const printed: string[] = [];
  worker.setErrorHandler((context, error) => { printed.push(`${context}: ${error}`); });
  const answer = await ask(worker);
  const { proc } = worker as unknown as { proc: ChildProcess };
  const closed = once(proc, "close");
  worker.stop();
  await closed;
  return { answer, printed };
}

/** The messages of a separate `pike`, as "line:text". Those about other files are left out. */
function pikeSays(text: string): string[] {
  writeFileSync(file, text);
  const { stderr } = spawnSync(PIKE_BINARY, [file], { cwd: folder, encoding: "utf8" });
  // Below its working directory Pike prints the path as a relative one.
  return [...stderr.matchAll(/^(?:.*\/)?asked\.pike:(\d+:\S.*)$/gm)].map(([, message]) => message);
}

describe.skipIf(!pikeAvailable)("an exception while compiling", () => {
  test.each(TEXTS)("%s: its messages, and nothing printed", async (_name, text) => {
    const expected = pikeSays(text);
    expect(expected.length).toBeGreaterThan(0);
    const { answer, printed } = await printedBy((worker) => worker.diagnose(text, file));
    const reported = answer.diagnostics.flatMap(({ line, message, related }) =>
      [`${line}:${message}`, ...(related ?? []).filter((one) => one.file === undefined).map((one) => `${one.line}:${one.message}`)]);
    expect(reported.sort()).toEqual(expected.sort());
    expect(printed).toEqual([]);
  });

  // Without a handler Pike words this one differently, so it is not compared.
  test("a comparison with an empty macro: nothing printed", async () => {
    const text = "#define LEVEL\n#if LEVEL>1\n#elif LEVEL>0\n#endif#if LEVEL>LEVEL\n";
    const { answer, printed } = await printedBy((worker) => worker.diagnose(text, file));
    expect(new Set(answer.diagnostics.map(({ line }) => line))).toEqual(new Set([2, 3, 4]));
    expect(printed).toEqual([]);
  });

  test("the type of an expression in such a text: nothing printed", async () => {
    const text = 'inherit "no_such_file";\nint main() { return sizeof(({ 1 })); }\n';
    const { printed } = await printedBy((worker) => worker.typeAt(text, { line: 1, character: 20 }, "sizeof(({ 1 }))", { file }));
    expect(printed).toEqual([]);
  });
});

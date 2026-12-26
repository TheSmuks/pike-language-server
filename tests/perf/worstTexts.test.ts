/**
 * No text that a user can have in an editor stops the server from answering.
 *
 * Goal: whatever one file holds, each kind of request about it is answered or
 * refused, and a request about another file does not wait for it. Method: each
 * worst text is opened, changed and asked about in a server of its own process,
 * and a hover in a file of one line is sent behind each. What that hover waits
 * for is counted in CPU time of the server, so a busy machine changes nothing.
 * The limit is what the slowest text may cost before it is refused, and some
 * work that every text costs; the server on main needed up to 26 s for them.
 *
 * Each text has one size in the test gate, the first. WORST_REPORT=1 asks about
 * all sizes and prints every wait: the largest take minutes and come close to
 * the limit on a slow machine. WORST_SERVER=<built checkout> asks another
 * server, and WORST_STUCK_MS gives a server up earlier: this is how main was
 * measured.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { startStdioServer, type StdioServer } from "../helpers/stdioClient";

/** What a request about another file may wait for. */
const WAIT_CPU_MS_MAX = 2_500;
/** One that has no answer after this long counts as never answered, and its server is replaced. */
const STUCK_MS = Number(process.env.WORST_STUCK_MS ?? 20_000);
/** Linux counts the CPU time of a process in hundredths of a second. */
const TICK_MS = 10;
const OTHER = "file:///worst/other.pike";

const many = (part: string, chars: number): string => part.repeat(Math.ceil(chars / part.length));
const CLASS = "class Dog { int bark() { return 1; } }\n";

/** `§` is where completion, hover, definition and references are asked. The sizes are characters. */
const TEXTS: Record<string, { sizes: number[]; text: (chars: number) => string }> = {
  "comments without an end": { sizes: [60_000, 20_000], text: chars => `int a§ge = 1;\n${many("/* a ", chars)}` },
  "comments without an end after quotes": { sizes: [60_000, 20_000], text: chars => `int a§ge = 1;\n${many('"/*', chars)}` },
  "includes without an end": { sizes: [60_000, 20_000], text: chars => `int a§ge = 1;\n${many("#include <\n", chars)}` },
  "an unclosed comment above lines that open one": { sizes: [100_000, 400_000], text: chars => `int a§ge = 1;\n/*\n${many('  dir("a/*"); // all\n', chars)}` },
  "many macros below a declaration": { sizes: [120_000, 30_000], text: chars => `Zoo.Lab fi§rst;\n${many("#define A b\n", chars)}` },
  "calls that are open": { sizes: [120_000, 20_000], text: chars => `int a§ge = 1;\n${many("write(", chars)}` },
  "open brackets": { sizes: [120_000, 20_000], text: chars => `int a§ge = 1;\n${many("(", chars)}` },
  "a chain of calls": { sizes: [40_000, 80_000], text: chars => `${CLASS}void f(object x) {\n  x = Dog();\n  x${many('\n    ->then(m, "i")', chars)}\n    ->then(x->§\n}\n` },
  "a table of numbers": { sizes: [60_000, 400_000], text: chars => `int a§ge = 1;\narray t = ({ ${many("1,", chars)} });\n` },
  "else and if": { sizes: [40_000, 120_000], text: chars => `int a§ge = 1;\nvoid f() { ${many("if (a) b(); else ", chars)} c(); }\n` },
  "imports": { sizes: [40_000, 10_000], text: chars => `${many("import Stdio;\n", chars)}int main() { return ba§rk(); }\n` },
  "imports of different modules": { sizes: [40_000, 10_000], text: chars => `${Array.from({ length: chars / 14 }, (_, index) => `import Z${index}.A;\n`).join("")}int main() { return ba§rk(); }\n` },
  "classes that inherit each other": { sizes: [100], text: () => "class A { inherit B; }\nclass B { inherit A; }\nint main() { return A()->ba§rk(); }\n" },
};

const at = (uri: string, before: string): object => {
  const lines = before.split("\n");
  return { textDocument: { uri }, position: { line: lines.length - 1, character: lines[lines.length - 1].length } };
};
const ASKED: Record<string, (server: StdioServer, uri: string, before: string) => Promise<unknown>> = {
  change: async () => null,
  ...Object.fromEntries(["completion", "hover", "definition", "references"].map(method => [method, (server: StdioServer, uri: string, before: string) =>
    server.client.sendRequest(`textDocument/${method}`, { ...at(uri, before), context: method === "references" ? { includeDeclaration: true } : { triggerKind: 1 } })])),
  "document symbols": (server, uri) => server.client.sendRequest("textDocument/documentSymbol", { textDocument: { uri } }),
  "semantic tokens": (server, uri) => server.client.sendRequest("textDocument/semanticTokens/full", { textDocument: { uri } }),
  "code actions": (server, uri, before) => server.client.sendRequest("textDocument/codeAction", { ...at(uri, before), range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, context: { diagnostics: [] } }),
};

/** User and system time so far. */
function cpuMs(pid: number): number {
  const fields = readFileSync(`/proc/${pid}/stat`, "utf8").replace(/^.*\) /, "").split(" ");
  return (Number(fields[11]) + Number(fields[12])) * TICK_MS;
}

let current: StdioServer | null = null;
let documents = 0;
async function runningServer(): Promise<StdioServer> {
  if (current) return current;
  const other = process.env.WORST_SERVER;
  current = await startStdioServer({
    initialize: { initializationOptions: { trust: "syntaxOnly" } },
    ...(other ? { command: ["node", `${other}/server/dist/server.mjs`, "--stdio"] } : {}),
  });
  current.open(OTHER, "int legs = 4;\n");
  return current;
}
afterAll(() => current?.stop());

class Stuck extends Error {}
/** The answer to a hover in the other file, and the CPU time it waited for. */
async function askOther(server: StdioServer): Promise<number> {
  const from = cpuMs(server.pid);
  const stuck = new Promise<never>((_, reject) => { setTimeout(() => reject(new Stuck(`no answer in ${STUCK_MS} ms`)), STUCK_MS).unref(); });
  const answer = await Promise.race([server.client.sendRequest("textDocument/hover", at(OTHER, "int l")), stuck]);
  if (!JSON.stringify(answer)?.includes("legs")) throw new Error(`The other file is not read any more: ${JSON.stringify(answer)}`);
  return cpuMs(server.pid) - from;
}

/** The longest that the other file waited while `asked` was on its way. */
async function longestWait(server: StdioServer, asked: Promise<unknown>): Promise<number> {
  let isAnswered = false;
  // Refused is an answer too.
  asked.then(() => { isAnswered = true; }, () => { isAnswered = true; });
  let wait = 0;
  const deadline = Date.now() + STUCK_MS;
  // More than one, because an edit is read a little after it arrived.
  for (let round = 0; round < 3 || !isAnswered; round++) {
    if (Date.now() > deadline) throw new Stuck(`the request itself has no answer in ${STUCK_MS} ms`);
    wait = Math.max(wait, await askOther(server));
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  return wait;
}

/** For each kind of request, the wait in ms of CPU time, or what went wrong. */
async function waitsWith(marked: string): Promise<Record<string, number | string>> {
  const [before, after] = marked.split("§");
  const waits: Record<string, number | string> = {};
  const uri = `file:///worst/${documents++}.pike`;
  let openedIn: StdioServer | null = null;
  for (const [version, kind] of ["open", ...Object.keys(ASKED)].entries()) {
    const server = await runningServer();
    // Each time a text that the server has not read yet.
    const text = `${before}${after}${"\n".repeat(version)}`;
    try {
      if (openedIn !== server) server.open(uri, text, version + 1);
      else void server.client.sendNotification("textDocument/didChange", { textDocument: { uri, version: version + 1 }, contentChanges: [{ text }] });
      openedIn = server;
      waits[kind] = await longestWait(server, kind === "open" ? Promise.resolve() : ASKED[kind](server, uri, before));
    } catch (error) {
      waits[kind] = error instanceof Error ? error.message : String(error);
      current = null;
      await server.kill();
    }
  }
  const server = await runningServer();
  void server.client.sendNotification("textDocument/didClose", { textDocument: { uri } });
  return waits;
}

describe("another file is answered while the server reads", () => {
  const cases = Object.entries(TEXTS).flatMap(([what, { sizes }]) =>
    (process.env.WORST_REPORT ? sizes : sizes.slice(0, 1)).map((chars): [string, number] => [what, chars]));
  test.each(cases)("%s, %i characters", async (what, chars) => {
    const waits = await waitsWith(TEXTS[what].text(chars));
    if (process.env.WORST_REPORT) console.log(`${what}, ${chars}: ${JSON.stringify(waits)}`);
    const late = Object.entries(waits).filter(([, wait]) => typeof wait === "string" || wait > WAIT_CPU_MS_MAX);
    expect(late).toEqual([]);
  }, 200_000);
});

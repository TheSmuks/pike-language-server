/**
 * What completion, hover and Go to Definition cost in the longest code.
 *
 * Goal: none of them reads the text of a file again for each part of it. Three
 * such places blocked the server for seconds on 40 KB of hex in one string, or
 * on 800 arms of `else if` (reviews of #403 and #406), and every other request
 * waited as long. Method: twice the input may cost less than three times the CPU
 * time; quadratic work costs four times. It is asked over two doublings, half
 * the size and twice the size, so less than nine times where work in proportion
 * costs four and quadratic work sixteen: noise does not reach that far.
 * CPU time of the process, not wall time, and the least of a few tries, so that
 * a busy machine does not fail it. A second request is sent right behind the
 * first, and what it has to wait for grows no faster either.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createTestServer, waitForIndexed, type TestServer } from "../lsp/helpers";

/** Three for each of two doublings. */
const GROWTH_MAX = 3 ** 2;
/** Below this the work that does not depend on the input counts for too much. */
const CPU_MS_MIN = 20;
const TRIES_MAX = 4;
const METHODS = ["completion", "hover", "definition"] as const;

const CLASS = "class Dog { int bark() { return 1; } }\n";
const times = (count: number, part: (index: number) => string): string => Array.from({ length: count }, (_, index) => part(index)).join("");
const within = (body: string): string => `${CLASS}void f(object x, string s, mapping args) {\n  x = Dog();\n${body}\n}\n`;

/**
 * Each has `x->§bark` or `args->§title`. Completion is asked without the name
 * and the `;`, as while it is typed. A word is no longer than 12,000: Bun gives
 * a pattern up after some 2 s, and then twice the word costs no more.
 */
const SHAPES: Record<string, { size: number; code: (size: number) => string }> = {
  "one long word before the caret": { size: 6_000, code: size => within(`  g("${"d1".repeat(size / 2)}", x->§bark);`) },
  "one long word, unquoted": { size: 6_000, code: size => within(`  ${"d1".repeat(size / 2)}; x->§bark();`) },
  "one long line": { size: 4_000, code: size => within(`  ${times(size, () => "g(x, s); ")} x->§bark();`) },
  "a long chain of names": { size: 4_000, code: size => within(`  ${"s->".repeat(size)}s; x->§bark();`) },
  "long white space": { size: 2_000, code: size => within(`  args->title = 1;${" ".repeat(size)}\n${" ".repeat(size)}args${" ".repeat(size)}->§title;`) },
  "many blank lines and comments": { size: 5_000, code: size => within(`  if (x->§bark()${"\n\n  // why\n  /* how */".repeat(size)}\n  );`) },
  "a chain of else if": { size: 400, code: size => within(`  ${times(size, index => `if (s == "a${index}") {\n    g(x); // because\n  } else `)}x->§bark();`) },
  "below a chain of else if": { size: 400, code: size => within(`  ${times(size, index => `if (s == "a${index}") {\n    g(x); // because\n  } else `)}g(1);\n  x->§bark();`) },
  "a chain of calls": { size: 400, code: size => within(`  x\n${times(size, index => `    ->then(a${index})\n`)}    ->then(x->§bark()\n  );`) },
  "a long sum": { size: 700, code: size => within(`  s = ${times(size, () => `("a" + s) +\n    `)}x->§bark();`) },
  "nested blocks": { size: 150, code: size => within(`${times(size, () => "if (s) {\n")}x->§bark();\n${"}".repeat(size)}`) },
  "functions in functions": { size: 60, code: size => within(`${times(size, () => "function g = lambda() {\n")}x->§bark();\n${"};\n".repeat(size)}`) },
  "nested brackets": { size: 300, code: size => within(`  ${"g(".repeat(size)}x->§bark()${")".repeat(size)};`) },
  "brackets that nothing opens": { size: 3_000, code: size => within(`  ${")".repeat(size)}\n  x->§bark();`) },
  "many mapping keys": { size: 6_000, code: size => within(`${times(size / 500, () => `  args = ([\n${times(500, index => `    "k${index}": 1,\n`)}  ]);\n`)}  args->§title;`) },
  "many mentions of many variables": { size: 5_000, code: size => within(`  object y = x, z = y;\n${"  g(x, y, z);\n".repeat(size)}  y = x || z; z = y || x; x = z || y; y = z || x;\n  y->§bark();`) },
  "nested #if": { size: 2_000, code: size => within(`${"#if A\n".repeat(size)}${"  g(x);\n".repeat(200)}  x->§bark();\n${"#endif\n".repeat(size)}`) },
  "macros that use each other": { size: 1_000, code: size => `${times(size, index => `#define M${index} M${index + 1} = 1\n`)}${within(`${times(size, index => `  M${index};\n`)}  x->§bark();`)}` },
};

let server: TestServer;
let documents = 0;
beforeAll(async () => { server = await createTestServer({ initializationOptions: { trust: "syntaxOnly" } }); });
afterAll(async () => { await server.teardown(); });

const cpuMs = (): number => { const { user, system } = process.cpuUsage(); return (user + system) / 1000; };

/** Nothing is left of the work that opening a document starts. Bounded by the test timeout. */
async function settle(): Promise<void> {
  for (let before = -Infinity; cpuMs() - before > 5;) {
    before = cpuMs();
    await new Promise(resolve => setTimeout(resolve, 30));
  }
}

async function open(marked: string): Promise<{ textDocument: { uri: string }; position: { line: number; character: number } }> {
  const before = marked.slice(0, marked.indexOf("§")).split("\n");
  const uri = server.openDoc(`file:///request-growth/${documents++}.pike`, marked.replace("§", ""));
  await waitForIndexed(server, [uri]);
  return { textDocument: { uri }, position: { line: before.length - 1, character: before[before.length - 1].length } };
}

interface Cost { answer: number; secondAnswer: number }

async function costOf(method: string, code: string): Promise<Cost> {
  const place = await open(method === "completion" ? code.replace(/§\w+(?:\(\))?;?/, "§") : code);
  const other = await open(`int v§alue = ${documents};\n`);
  await settle();
  const from = cpuMs();
  const cost: Cost = { answer: 0, secondAnswer: 0 };
  await Promise.all([
    server.client.sendRequest(`textDocument/${method}`, place).then(() => { cost.answer = cpuMs() - from; }),
    server.client.sendRequest("textDocument/hover", other).then(() => { cost.secondAnswer = cpuMs() - from; }),
  ]);
  for (const { textDocument } of [place, other]) server.client.sendNotification("textDocument/didClose", { textDocument });
  return cost;
}

const least = (one: Cost, other: Cost): Cost => (
  { answer: Math.min(one.answer, other.answer), secondAnswer: Math.min(one.secondAnswer, other.secondAnswer) });
const growth = (small: number, large: number): number => large / Math.max(small, CPU_MS_MIN);

describe("twice the input costs less than three times the CPU", () => {
  const cases = Object.keys(SHAPES).flatMap(shape => METHODS.map((method): [string, string] => [method, shape]));
  test.each(cases)("%s, %s", async (method, shape) => {
    const { size, code } = SHAPES[shape];
    let [small, large]: Cost[] = [{ answer: Infinity, secondAnswer: Infinity }, { answer: Infinity, secondAnswer: Infinity }];
    const grown = (): number => Math.max(growth(small.answer, large.answer), growth(small.secondAnswer, large.secondAnswer));
    for (let round = 0; round === 0 || (round < TRIES_MAX && grown() >= GROWTH_MAX); round++) {
      small = least(small, await costOf(method, code(size / 2)));
      large = least(large, await costOf(method, code(size * 2)));
    }
    if (process.env.GROWTH_REPORT) console.log(`${method}, ${shape}: ${small.answer.toFixed(0)} -> ${large.answer.toFixed(0)} ms, second ${small.secondAnswer.toFixed(0)} -> ${large.secondAnswer.toFixed(0)} ms`);
    expect(grown()).toBeLessThan(GROWTH_MAX);
  }, 60_000);
});

test("a second request is answered while a long one runs", async () => {
  // Each variable is given one of two others, and flow looks at every mention of each.
  const names = Array.from({ length: 63 }, (_, index) => `v${index + 1}`);
  const declared = names.map((name, index) => `  object ${name} = ${index < 31 ? `v${2 * index + 2} || v${2 * index + 3}` : "x"};\n`).reverse().join("");
  const place = await open(within(`${declared}${`  g(${names.join(", ")});\n`.repeat(300)}  v1->§bark();`));
  const other = await open("int v§alue = 1;\n");
  await settle();
  const answered: string[] = [];
  await Promise.all([
    server.client.sendRequest("textDocument/definition", place).then(() => answered.push("long")),
    server.client.sendRequest("textDocument/hover", other).then(() => answered.push("second")),
  ]);
  expect(answered).toEqual(["second", "long"]);
});

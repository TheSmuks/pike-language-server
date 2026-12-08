/**
 * Performance regression benchmarks (US-027).
 *
 * Measures latency for key LSP operations against a 350-line file and fails
 * when a request exceeds SLACK × its baseline. Warm requests report the median
 * of SAMPLES runs, so one GC pause or a busy neighbour process can't fail the
 * suite; the cold request is single-shot by definition. Every request must
 * also return a real answer — timing a request that returns null measures
 * nothing (the definition benchmark used to time the keyword `int`).
 *
 * Run: bun test tests/perf/benchmarks.test.ts
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { createTestServer, type TestServer } from "../lsp/helpers";

let server: TestServer;

const LARGE_SRC = generateLargeSource();
const uri = `file:///test/bench-large.pike`;

beforeAll(async () => {
  server = await createTestServer();
});

afterAll(async () => {
  await server.teardown();
});

function generateLargeSource(): string {
  const lines: string[] = [];
  for (let i = 0; i < 50; i++) {
    lines.push(`class Class${i} {`);
    lines.push(`  int field${i} = ${i};`);
    for (let j = 0; j < 5; j++) {
      lines.push(`  int method${j}(int x) { return x + ${j}; }`);
    }
    lines.push("}");
  }
  lines.push("int main() {");
  lines.push("  return 0;");
  lines.push("}");
  return lines.join("\n");
}

// Baselines (ms) — update when intentional changes improve performance. The
// cold baseline is generous: the first request pays for parser init, symbol
// table construction and dependency resolution.
const BASELINES: Record<string, number> = {
  completion_cold: 200,
  completion_warm: 40,
  hover: 30,
  definition: 30,
  semanticTokens: 60,
  documentSymbol: 40,
  workspaceSymbol: 30,
  foldingRange: 30,
  documentHighlight: 30,
};

// 3x slack for shared-server / CI variability.
const SLACK = 3;
const SAMPLES = 5;

/** Line 2 is `  int method0(int x) { return x + 0; }`; this is the `x` in `return x`. */
const USE_OF_X = { line: 2, character: "  int method0(int x) { return ".length };
const DECL_OF_X = "  int method0(int ".length;
const CLASS_BODY = { line: 252, character: 2 };
const FIELD0 = { line: 1, character: 6 };

async function timeOnce(method: string, params: object): Promise<{ ms: number; result: unknown }> {
  const start = process.hrtime.bigint();
  const result = await server.client.sendRequest(method, params);
  return { ms: Number(process.hrtime.bigint() - start) / 1_000_000, result };
}

async function medianOf(method: string, params: object): Promise<{ ms: number; result: unknown }> {
  const runs: { ms: number; result: unknown }[] = [];
  for (let i = 0; i < SAMPLES; i++) runs.push(await timeOnce(method, params));
  runs.sort((a, b) => a.ms - b.ms);
  return runs[Math.floor(SAMPLES / 2)];
}

const nonEmptyArray = (r: unknown) => Array.isArray(r) && r.length > 0;
const hasItems = (r: unknown) => ((r as { items?: unknown[] } | null)?.items?.length ?? 0) > 0;

describe("US-027: Performance benchmarks", () => {
  test("completion (cold) < baseline", async () => {
    server.openDoc(uri, LARGE_SRC);
    const { ms, result } = await timeOnce("textDocument/completion", {
      textDocument: { uri }, position: CLASS_BODY, context: { triggerKind: 1 },
    });
    expect(hasItems(result)).toBe(true);
    expect(ms).toBeLessThan(BASELINES.completion_cold * SLACK);
  });

  const warm: [string, string, () => object, (r: unknown) => boolean][] = [
    ["completion_warm", "textDocument/completion",
      () => ({ textDocument: { uri }, position: CLASS_BODY, context: { triggerKind: 1 } }), hasItems],
    ["hover", "textDocument/hover",
      () => ({ textDocument: { uri }, position: FIELD0 }), (r) => r !== null],
    ["definition", "textDocument/definition",
      () => ({ textDocument: { uri }, position: USE_OF_X }),
      (r) => {
        const loc = (Array.isArray(r) ? r[0] : r) as { range?: { start: { line: number; character: number } } } | null;
        return loc?.range?.start.line === 2 && loc.range.start.character === DECL_OF_X;
      }],
    ["semanticTokens", "textDocument/semanticTokens/full",
      () => ({ textDocument: { uri } }), (r) => nonEmptyArray((r as { data?: unknown[] } | null)?.data)],
    ["documentSymbol", "textDocument/documentSymbol", () => ({ textDocument: { uri } }), nonEmptyArray],
    ["workspaceSymbol", "workspace/symbol", () => ({ query: "Class" }), nonEmptyArray],
    ["foldingRange", "textDocument/foldingRange", () => ({ textDocument: { uri } }), nonEmptyArray],
    ["documentHighlight", "textDocument/documentHighlight",
      () => ({ textDocument: { uri }, position: FIELD0 }), nonEmptyArray],
  ];

  for (const [name, method, params, isRealAnswer] of warm) {
    test(`${name} < baseline (median of ${SAMPLES})`, async () => {
      const { ms, result } = await medianOf(method, params());
      expect(isRealAnswer(result), `${method} returned ${JSON.stringify(result)?.slice(0, 200)}`).toBe(true);
      expect(ms).toBeLessThan(BASELINES[name] * SLACK);
    });
  }
});

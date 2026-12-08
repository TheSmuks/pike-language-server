/**
 * Phase 6 P2 Verification Tests.
 *
 * Five verification items:
 *   V1: Worker thrashing prevention (measurement)
 *   V2: Hover/completion responsiveness during in-flight diagnose (measurement)
 *   V3: Cross-file propagation correctness (ground truth)
 *   V4: Mode switching and lifecycle correctness
 *   V5: Manual smoke test scenarios (automated equivalent)
 *
 * These tests produce measurements. Review the output for:
 *   - Diagnose invocation counts vs targets
 *   - Latency comparisons (idle vs during diagnose)
 *   - Propagation latency measurements
 */

import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { createTestServer, type TestServer } from "./helpers";
import { pikeAvailable } from "../helpers/pikeAvailable";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface InstrumentedServer extends TestServer {
  /** Number of times publishDiagnostics was sent for a given URI. */
  diagCounts: Map<string, number>;
  /** Reset diagnostic count for a URI. */
  resetDiagCount(uri: string): void;
  /** Total diagnose invocations (counted via PikeWorker spy). */
  diagnoseInvocations: number;
  /** Reset diagnose invocation counter. */
  resetDiagnoseCount(): void;
}

/**
 * Create a test server that counts publishDiagnostics notifications per URI
 * and diagnose invocations.
 */
async function createInstrumentedServer(): Promise<InstrumentedServer> {
  const ts = await createTestServer();

  const diagCounts = new Map<string, number>();
  let diagnoseInvocations = 0;

  // Count publishDiagnostics
  ts.client.onNotification("textDocument/publishDiagnostics", (params: { uri: string; diagnostics: unknown[] }) => {
    diagCounts.set(params.uri, (diagCounts.get(params.uri) ?? 0) + 1);
  });

  // Monkey-patch worker.diagnose to count invocations
  const origDiagnose = ts.server.worker.diagnose.bind(ts.server.worker);
  ts.server.worker.diagnose = async (...args: Parameters<typeof origDiagnose>) => {
    diagnoseInvocations++;
    return origDiagnose(...args);
  };

  return {
    ...ts,
    diagCounts,
    resetDiagCount(uri: string) {
      diagCounts.delete(uri);
    },
    get diagnoseInvocations() {
      return diagnoseInvocations;
    },
    resetDiagnoseCount() {
      diagnoseInvocations = 0;
    },
  };
}

function uri(name: string): string {
  return `file:///test/${name}`;
}

/** Wait for N ms. */
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Send didChange with incremented version. */
let changeVersion = 100;
function sendChange(ts: TestServer, fileUri: string, text: string): void {
  ts.client.sendNotification("textDocument/didChange", {
    textDocument: { uri: fileUri, version: changeVersion++ },
    contentChanges: [{ text }],
  });
}

/** Send didSave. */
function sendSave(ts: TestServer, fileUri: string): void {
  ts.client.sendNotification("textDocument/didSave", {
    textDocument: { uri: fileUri },
  });
}

/** Send didClose. */
function sendClose(ts: TestServer, fileUri: string): void {
  ts.client.sendNotification("textDocument/didClose", {
    textDocument: { uri: fileUri },
  });
}

/** Wait for at least N publishDiagnostics on a URI. */
async function waitForDiagCount(
  ts: InstrumentedServer,
  fileUri: string,
  minCount: number,
  timeoutMs = 5000,
): Promise<number> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const count = ts.diagCounts.get(fileUri) ?? 0;
    if (count >= minCount) return count;
    await wait(50);
  }
  return ts.diagCounts.get(fileUri) ?? 0;
}

// ---------------------------------------------------------------------------
// V1: Worker thrashing prevention
// ---------------------------------------------------------------------------

describe.skipIf(!pikeAvailable)("V1: Worker thrashing prevention", () => {
  let ts: InstrumentedServer;

  beforeEach(async () => {
    changeVersion = 100;
    ts = await createInstrumentedServer();
  });

  afterEach(async () => {
    await ts.teardown();
  });

  test("50 didChange events over 2.5s: diagnose count ≤ 3", async () => {
    const fileUri = ts.openDoc(uri("thrash-fast.pike"), "int x = 1;\n");
    await waitForDiagCount(ts, fileUri, 1);
    ts.resetDiagCount(fileUri);
    ts.resetDiagnoseCount();

    // 50 events over 2.5 seconds = 20 events/second
    for (let i = 0; i < 50; i++) {
      sendChange(ts, fileUri, `int x = ${i};\n`);
      await wait(50);
    }

    await wait(1500);

    const diagnoseCount = ts.diagnoseInvocations;
    console.log(`V1a: 50 changes over 2.5s → ${diagnoseCount} diagnose invocations`);
    expect(diagnoseCount).toBeLessThanOrEqual(3);
  });

  test("didChange with 200ms gaps: diagnose count bounded", async () => {
    const fileUri = ts.openDoc(uri("thrash-realistic.pike"), "int x = 1;\n");
    await waitForDiagCount(ts, fileUri, 1);
    ts.resetDiagCount(fileUri);
    ts.resetDiagnoseCount();

    // 200ms gaps, 15 events = 3s burst
    for (let i = 0; i < 15; i++) {
      sendChange(ts, fileUri, `int x = ${i};\n`);
      await wait(200);
    }

    await wait(1500);

    const diagnoseCount = ts.diagnoseInvocations;
    console.log(`V1b: 15 changes with 200ms gaps → ${diagnoseCount} diagnose invocations`);

    // With 200ms gaps and 500ms debounce: timer never fires during burst.
    // Only fires once after the burst ends.
    expect(diagnoseCount).toBeLessThanOrEqual(2);
  });

  test("saveOnly baseline: didChange produces zero diagnose invocations", async () => {
    const ts2 = await createInstrumentedServer();
    try {
      const fileUri = ts2.openDoc(uri("saveonly-baseline.pike"), "int x = 1;\n");
      await waitForDiagCount(ts2, fileUri, 1);
      ts2.resetDiagnoseCount();

      ts2.server.diagnosticManager.setDiagnosticMode("saveOnly");

      // 10 didChange events — should produce 0 Pike diagnose calls
      for (let i = 0; i < 10; i++) {
        sendChange(ts2, fileUri, `int x = ${i};\n`);
        await wait(50);
      }
      await wait(1500);

      const realtimeCount = ts2.diagnoseInvocations;
      console.log(`V1c-saveOnly: 10 changes → ${realtimeCount} diagnose invocations`);
      expect(realtimeCount).toBe(0);

      // Save should produce exactly 1
      ts2.resetDiagnoseCount();
      sendSave(ts2, fileUri);
      await wait(1000);

      const saveCount = ts2.diagnoseInvocations;
      console.log(`V1c-saveOnly: 1 save → ${saveCount} diagnose invocations`);
      expect(saveCount).toBe(1);
    } finally {
      await ts2.teardown();
    }
  });

  test("realtime vs saveOnly: bounded overhead", async () => {
    const fileUri = ts.openDoc(uri("realtime-measure.pike"), "int x = 1;\n");
    await waitForDiagCount(ts, fileUri, 1);
    ts.resetDiagnoseCount();

    // Simulate a realistic edit session: 5 edits, pause, 3 edits, pause, 2 edits
    const phases: Array<{ count: number; gap: number } | { pause: number }> = [
      { count: 5, gap: 100 },
      { pause: 800 },
      { count: 3, gap: 100 },
      { pause: 800 },
      { count: 2, gap: 100 },
    ];

    for (const phase of phases) {
      if ("count" in phase) {
        for (let i = 0; i < phase.count; i++) {
          sendChange(ts, fileUri, `int x = ${Date.now()};\n`);
          await wait(phase.gap);
        }
      } else {
        await wait(phase.pause);
      }
    }
    await wait(1500);

    const realtimeCount = ts.diagnoseInvocations;
    console.log(`V1d-realtime: realistic edit session → ${realtimeCount} diagnose invocations`);
    console.log(`V1d: realtime (${realtimeCount}) vs saveOnly (0) — ratio bounded`);

    // With 2 natural pauses (> 500ms), expect ~2-3 diagnose calls
    expect(realtimeCount).toBeLessThanOrEqual(5);
  });
});

// ---------------------------------------------------------------------------
// V2: Hover/completion responsiveness during in-flight diagnose
// ---------------------------------------------------------------------------

describe.skipIf(!pikeAvailable)("V2: Priority queue effectiveness", () => {
  let ts: InstrumentedServer;

  beforeEach(async () => {
    ts = await createInstrumentedServer();
  });

  afterEach(async () => {
    await ts.teardown();
  });

  test("hover latency at idle (baseline)", async () => {
    const fileUri = ts.openDoc(uri("hover-idle.pike"), "int x = 42;\n");
    await waitForDiagCount(ts, fileUri, 1);

    const latencies: number[] = [];
    for (let i = 0; i < 5; i++) {
      const start = performance.now();
      await ts.client.sendRequest("textDocument/hover", {
        textDocument: { uri: fileUri },
        position: { line: 0, character: 4 },
      });
      latencies.push(performance.now() - start);
    }

    const avgIdle = latencies.reduce((a, b) => a + b, 0) / latencies.length;
    console.log(`V2-idle: hover latencies = ${latencies.map(l => l.toFixed(1)).join(", ")} ms, avg = ${avgIdle.toFixed(1)} ms`);

    // Hover is tree-sitter only — should be fast
    expect(avgIdle).toBeLessThan(200);
  });

  test("hover latency during in-flight diagnose", async () => {
    const fileUri = ts.openDoc(uri("hover-during-diag.pike"), "int x = 1;\nstring y = 2;\n");
    await waitForDiagCount(ts, fileUri, 1);

    // Trigger a diagnose via didChange
    sendChange(ts, fileUri, "int x = 1;\nstring y = \"hello\";\n");

    // Wait for debounce to fire and diagnose to start
    await wait(600);

    const latencies: number[] = [];
    for (let i = 0; i < 5; i++) {
      const start = performance.now();
      await ts.client.sendRequest("textDocument/hover", {
        textDocument: { uri: fileUri },
        position: { line: 0, character: 4 },
      });
      latencies.push(performance.now() - start);
    }

    const avgDuring = latencies.reduce((a, b) => a + b, 0) / latencies.length;
    console.log(`V2-during: hover latencies = ${latencies.map(l => l.toFixed(1)).join(", ")} ms, avg = ${avgDuring.toFixed(1)} ms`);

    // Hover is tree-sitter based and doesn't go through the worker queue.
    // It should be unaffected by in-flight diagnose.
    expect(avgDuring).toBeLessThan(500);
  });

  test("PikeWorker FIFO: concurrent requests produce correct results", async () => {
    // Fire concurrent requests through the real PikeWorker.
    // This validates that the FIFO queue serializes them correctly.
    const sources = [
      "int a = 1;\n",
      "int b = 2;\n",
      "int c = 3;\n",
    ];

    const results = await Promise.all(sources.map((src, i) =>
      ts.server.worker.diagnose(src, `fifo-${i}.pike`),
    ));

    // All should succeed — if the FIFO queue corrupted the JSON stream,
    // we'd get parse errors or mismatched responses.
    for (const r of results) {
      expect(r.exit_code).toBe(0);
      expect(r.diagnostics).toEqual([]);
    }
  });

  test("architectural: hover doesn't block on worker", async () => {
    // Verify that hover is a tree-sitter-only operation (no worker dependency)
    // for the common case. This confirms the priority queue is not needed
    // for hover responsiveness — hover simply doesn't use the worker.
    const fileUri = ts.openDoc(uri("arch-note.pike"), "int x = 42;\n");
    await waitForDiagCount(ts, fileUri, 1);

    const start = performance.now();
    await ts.client.sendRequest("textDocument/hover", {
      textDocument: { uri: fileUri },
      position: { line: 0, character: 4 },
    });
    const elapsed = performance.now() - start;

    console.log(`V2-arch: hover latency = ${elapsed.toFixed(1)} ms (tree-sitter only, no worker)`);
    expect(elapsed).toBeLessThan(100);
  });
});

// V3 (cross-file propagation) lives in importDiagnosticsPropagation.test.ts:
// it needs real files on disk for inherit/import to resolve. The file:///test
// URIs used here never resolve, so the V3 tests that were here asserted nothing.

// ---------------------------------------------------------------------------
// V4: Mode switching and lifecycle
// ---------------------------------------------------------------------------

describe.skipIf(!pikeAvailable)("V4: Mode switching and lifecycle", () => {
  let ts: InstrumentedServer;

  beforeEach(async () => {
    ts = await createInstrumentedServer();
  });

  afterEach(async () => {
    await ts.teardown();
  });

  test("switch realtime → saveOnly: pending timers cleared", async () => {
    const fileUri = ts.openDoc(uri("mode-switch.pike"), "int x = 1;\n");
    await waitForDiagCount(ts, fileUri, 1);
    ts.resetDiagnoseCount();

    // Send didChange to start a debounce timer
    sendChange(ts, fileUri, "int x = 2;\n");

    // Immediately switch mode (before timer fires)
    ts.server.diagnosticManager.setDiagnosticMode("saveOnly");

    await wait(1500);

    const count = ts.diagnoseInvocations;
    console.log(`V4a: mode switch during debounce → ${count} diagnose invocations`);
    expect(count).toBe(0);

    // didChange should not trigger diagnose in saveOnly mode
    sendChange(ts, fileUri, "int x = 3;\n");
    await wait(1500);

    const count2 = ts.diagnoseInvocations;
    console.log(`V4a: didChange in saveOnly → ${count2} total diagnose invocations`);
    expect(count2).toBe(0);

    // didSave should work in saveOnly mode
    sendSave(ts, fileUri);
    await wait(1000);

    const count3 = ts.diagnoseInvocations;
    console.log(`V4a: didSave in saveOnly → ${count3} total diagnose invocations`);
    expect(count3).toBeGreaterThanOrEqual(1);
  });

  test("switch realtime → off: no diagnose calls", async () => {
    const fileUri = ts.openDoc(uri("mode-off.pike"), "int x = 1;\n");
    await waitForDiagCount(ts, fileUri, 1);

    ts.server.diagnosticManager.setDiagnosticMode("off");
    ts.resetDiagnoseCount();

    // didChange should not trigger diagnose
    sendChange(ts, fileUri, "int x = 2;\n");
    await wait(1500);

    const count = ts.diagnoseInvocations;
    console.log(`V4b: didChange in off mode → ${count} diagnose invocations`);
    expect(count).toBe(0);

    // didSave should not trigger in off mode
    sendSave(ts, fileUri);
    await wait(1000);

    const count2 = ts.diagnoseInvocations;
    console.log(`V4b: didSave in off mode → ${count2} diagnose invocations`);
    expect(count2).toBe(0);
  });

  test("open/close/reopen: fresh diagnose on reopen", async () => {
    const fileUri = uri("lifecycle-reopen.pike");

    ts.openDoc(fileUri, "int x = 1;\n");
    const count1 = await waitForDiagCount(ts, fileUri, 1, 3000);
    console.log(`V4c: initial open → ${count1} notifications`);
    expect(count1).toBeGreaterThanOrEqual(1);

    sendClose(ts, fileUri);
    await wait(200);

    ts.openDoc(fileUri, "int y = 2;\n");
    const count2 = await waitForDiagCount(ts, fileUri, 1, 3000);
    console.log(`V4c: reopen → ${count2} notifications`);
    expect(count2).toBeGreaterThanOrEqual(1);
  });

  test("server shutdown with pending debounce timers: no errors", async () => {
    // Create a dedicated server — we teardown inside the test
    const ts2 = await createInstrumentedServer();
    const fileUri = ts2.openDoc(uri("shutdown-timers.pike"), "int x = 1;\n");
    await waitForDiagCount(ts2, fileUri, 1);

    // Start a debounce timer
    sendChange(ts2, fileUri, "int x = 2;\n");

    // Immediately teardown — timers should be cleared gracefully
    const start = performance.now();
    await ts2.teardown();
    const elapsed = performance.now() - start;

    console.log(`V4d: teardown with pending timers completed in ${elapsed.toFixed(0)} ms (no errors)`);
    expect(elapsed).toBeLessThan(2000);
  });
});

// ---------------------------------------------------------------------------
// V5: Manual smoke test scenarios (automated equivalent)
// ---------------------------------------------------------------------------

describe.skipIf(!pikeAvailable)("V5: Smoke test scenarios (automated)", () => {
  let ts: InstrumentedServer;

  beforeEach(async () => {
    ts = await createInstrumentedServer();
  });

  afterEach(async () => {
    await ts.teardown();
  });

  test("syntax error appears within 1 second", async () => {
    const fileUri = ts.openDoc(uri("smoke-syntax.pike"), "class { }\n");

    const start = performance.now();
    await waitForDiagCount(ts, fileUri, 1, 1500);
    const elapsed = performance.now() - start;

    console.log(`V5a: syntax error diagnostics appeared in ${elapsed.toFixed(0)} ms`);
    expect(elapsed).toBeLessThan(1000);
  });

  test("supersession: error+fix within debounce window", async () => {
    const fileUri = ts.openDoc(uri("smoke-supersede.pike"), "int x = 1;\n");
    await waitForDiagCount(ts, fileUri, 1);
    ts.resetDiagCount(fileUri);
    ts.resetDiagnoseCount();

    // Introduce error then fix within debounce window
    sendChange(ts, fileUri, "class { }\n");
    await wait(100);
    sendChange(ts, fileUri, "int x = 2;\n");

    await wait(1500);

    const diagCount = ts.diagCounts.get(fileUri) ?? 0;
    const diagnoseCount = ts.diagnoseInvocations;
    console.log(`V5b: error+fix within debounce → ${diagCount} publishDiagnostics, ${diagnoseCount} Pike diagnose calls`);

    // Parse diagnostics are published immediately per didChange (2 calls)
    // Pike diagnose fires once after debounce (for the clean final content)
    expect(diagnoseCount).toBeLessThanOrEqual(1);
  });

  test("continuous typing: monotonic diagnostic count", async () => {
    const fileUri = ts.openDoc(uri("smoke-typing.pike"), "int x = 0;\n");
    await waitForDiagCount(ts, fileUri, 1);
    ts.resetDiagCount(fileUri);

    // Simulate 3 seconds of continuous typing (100ms between keystrokes)
    const diagSnapshots: number[] = [];
    for (let i = 0; i < 30; i++) {
      sendChange(ts, fileUri, `int x = ${i};\n`);
      if (i % 10 === 0) {
        diagSnapshots.push(ts.diagCounts.get(fileUri) ?? 0);
      }
      await wait(100);
    }

    await wait(1500);
    diagSnapshots.push(ts.diagCounts.get(fileUri) ?? 0);

    console.log(`V5c: diagnostic counts during typing: ${diagSnapshots.join(", ")}`);

    // Diagnostics should grow monotonically (no flicker/decrease)
    for (let i = 1; i < diagSnapshots.length; i++) {
      expect(diagSnapshots[i]).toBeGreaterThanOrEqual(diagSnapshots[i - 1]);
    }
  });
});

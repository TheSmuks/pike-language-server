/**
 * Resource-resilience startup tests (Phase 3, T027).
 *
 * Tests that the server can start against a bloated cache directory without
 * crashing or OOMing, and that the bounded-batch loading path handles
 * large caches gracefully.
 */

import { describe, test, expect, beforeEach, afterEach, spyOn } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadCache, getCachePath, FORMAT_VERSION } from "../../server/src/features/persistentCache";

describe("US1: Bloated-cache startup (Phase 3)", () => {
  let bloatedDir: string;
  let origCacheHome: string | undefined;

  beforeEach(() => {
    bloatedDir = mkdtempSync(join(tmpdir(), "pike-lsp-bloated-"));
    // Isolate the global cache under bloatedDir so it is cleaned with it.
    origCacheHome = process.env.XDG_CACHE_HOME;
    process.env.XDG_CACHE_HOME = bloatedDir;
  });

  afterEach(() => {
    if (origCacheHome === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = origCacheHome;
    rmSync(bloatedDir, { recursive: true, force: true });
  });

  test("T027: loads cache with many entries without crashing", async () => {
    const wasmHash = "bloated-hash";
    const cacheDir = join(getCachePath(bloatedDir), "cache");
    mkdirSync(cacheDir, { recursive: true });

    // Write 200 cache entries — exercises bounded-batch loading.
    for (let i = 0; i < 200; i++) {
      const entry = {
        uri: `file:///test/file${i}.pike`,
        version: 1,
        contentHash: `hash-${i}`,
        dependencies: [],
        symbolTable: {
          uri: `file:///test/file${i}.pike`,
          version: 1,
          declarations: [],
          references: [],
          scopes: [],
        },
      };
      writeFileSync(join(cacheDir, `hash-${i}.json`), JSON.stringify(entry));
    }

    writeFileSync(
      join(getCachePath(bloatedDir), "cacheIndex.json"),
      JSON.stringify({ formatVersion: FORMAT_VERSION, wasmHash, entryCount: 200 }),
    );

    const loaded = await loadCache(bloatedDir, wasmHash);
    expect(loaded).not.toBeNull();
    expect(loaded!.length).toBe(200);
  });

  test("T027: cache with temp files from interrupted saves does not break load", async () => {
    const wasmHash = "temp-hash";
    const cacheDir = join(getCachePath(bloatedDir), "cache");
    mkdirSync(cacheDir, { recursive: true });

    // Write valid entries alongside temp files (from interrupted atomic writes).
    writeFileSync(join(cacheDir, "valid-hash.json"), JSON.stringify({
      uri: "file:///test/valid.pike",
      version: 1,
      contentHash: "valid-hash",
      dependencies: [],
      symbolTable: {
        uri: "file:///test/valid.pike",
        version: 1,
        declarations: [],
        references: [],
        scopes: [],
      },
    }));

    // Temp files should be ignored.
    writeFileSync(join(cacheDir, "valid-hash.json.tmp.1234.5678"), "partial write");

    writeFileSync(
      join(getCachePath(bloatedDir), "cacheIndex.json"),
      JSON.stringify({ formatVersion: FORMAT_VERSION, wasmHash, entryCount: 1 }),
    );

    const loaded = await loadCache(bloatedDir, wasmHash);
    expect(loaded).not.toBeNull();
    expect(loaded!.length).toBe(1);
    expect(loaded![0].uri).toBe("file:///test/valid.pike");
  });
});

// ---------------------------------------------------------------------------
// US3: Heap-pressure monitor (Phase 5, T065)
//
// Goal: the governor enters and leaves degraded mode with hysteresis and runs
// its relief on every check while over the threshold. Global features under
// demotion are covered by tests/lsp/referencesUnopenedFiles.test.ts: they
// rebuild what demotion emptied instead of refusing (#205).
//
// Methodology: Test the HeapPressureMonitor hysteresis (enter/exit degraded)
// directly.
// ---------------------------------------------------------------------------

import { HeapPressureMonitor } from "../../server/src/features/resourceState";
import type { MemoryBudget } from "../../server/src/features/resourceTypes";

const TEST_BUDGET: MemoryBudget = {
  budgetMb: 100,
  demotionThresholdFraction: 0.8,
  recoveryThresholdFraction: 0.5,
};

describe("US3: Heap-pressure monitor hysteresis (Phase 5, T065)", () => {
  test("T065: enters degraded above demotion threshold", () => {
    let pressureCalls = 0;
    const monitor = new HeapPressureMonitor(
      TEST_BUDGET,
      () => { pressureCalls++; },
      () => {},
      { getHeapUsedMb: () => 85 }, // 85% of 100 MB budget > 80% threshold
    );

    monitor.check();
    expect(monitor.isDegraded()).toBe(true);
    expect(pressureCalls).toBe(1);
  });

  test("T065: does not re-enter degraded when already degraded", () => {
    let pressureCalls = 0;
    const monitor = new HeapPressureMonitor(
      TEST_BUDGET,
      () => { pressureCalls++; },
      () => {},
      { getHeapUsedMb: () => 90 },
    );

    monitor.check();
    monitor.check();
    monitor.check();
    expect(pressureCalls).toBe(1); // Only fires once on the transition.
  });

  test("T065: exits degraded below recovery threshold (hysteresis)", () => {
    let recoveryCalls = 0;
    const letHeap = { mb: 90 };
    const monitor = new HeapPressureMonitor(
      TEST_BUDGET,
      () => {},
      () => { recoveryCalls++; },
      { getHeapUsedMb: () => letHeap.mb },
    );

    // Enter degraded.
    monitor.check();
    expect(monitor.isDegraded()).toBe(true);

    // Still above recovery threshold (55 MB > 50 MB) — no recovery.
    letHeap.mb = 55;
    monitor.check();
    expect(monitor.isDegraded()).toBe(true);

    // Below recovery threshold (40 MB < 50 MB) — recover.
    letHeap.mb = 40;
    monitor.check();
    expect(monitor.isDegraded()).toBe(false);
    expect(recoveryCalls).toBe(1);
  });

  test("T065: does not re-exit when already recovered", () => {
    let recoveryCalls = 0;
    const letHeap = { mb: 90 };
    const monitor = new HeapPressureMonitor(
      TEST_BUDGET,
      () => {},
      () => { recoveryCalls++; },
      { getHeapUsedMb: () => letHeap.mb },
    );

    monitor.check(); // enter degraded
    letHeap.mb = 30;
    monitor.check(); // exit
    monitor.check(); // already recovered — no re-fire
    expect(recoveryCalls).toBe(1);
  });

  test("sustained relief fires on every check while above threshold (onPressure stays edge-triggered)", () => {
    // Regression: the relief action must be level-triggered. When it was
    // latched to the rising edge, the governor demoted once and then went
    // silent while RSS stayed pinned high — so files opened afterward grew the
    // heap unbounded toward the hard cap and crashed the server.
    let pressureCalls = 0;
    let reliefCalls = 0;
    const monitor = new HeapPressureMonitor(
      TEST_BUDGET,
      () => { pressureCalls++; },
      () => {},
      { getHeapUsedMb: () => 90 }, // stays above the 80 MB demotion threshold
      () => { reliefCalls++; },
    );

    monitor.check();
    monitor.check();
    monitor.check();

    expect(pressureCalls).toBe(1); // degraded notification: edge-triggered
    expect(reliefCalls).toBe(3);   // relief: runs every check while over budget
  });

  // ADR 0040 (#205): the default source is the V8 heap in use, not process
  // RSS. RSS also counts tree-sitter WASM and native buffers that demotion
  // cannot release, so an RSS trigger demoted every tick with no effect.
  // Method: stub process.memoryUsage with a heap below the threshold and an RSS
  // above it. The runner's real values are unusable: after a collection RSS can
  // sit below heapUsed, which failed this test in CI.
  test("the default source measures the V8 heap, not process RSS", () => {
    const bytesPerMb = 1024 * 1024;
    const memoryUsage = spyOn(process, "memoryUsage").mockReturnValue({
      rss: 400 * bytesPerMb,
      heapTotal: 120 * bytesPerMb,
      heapUsed: 100 * bytesPerMb,
      external: 0,
      arrayBuffers: 0,
    });
    try {
      const monitor = new HeapPressureMonitor(
        { budgetMb: 200, demotionThresholdFraction: 1, recoveryThresholdFraction: 0.5 },
        () => {},
        () => {},
      );
      monitor.check();
      expect(memoryUsage).toHaveBeenCalled();
      expect(monitor.isDegraded()).toBe(false);
    } finally {
      memoryUsage.mockRestore();
    }
  });

  test("sustained relief stops once usage recovers", () => {
    let reliefCalls = 0;
    const letHeap = { mb: 90 };
    const monitor = new HeapPressureMonitor(
      TEST_BUDGET,
      () => {},
      () => {},
      { getHeapUsedMb: () => letHeap.mb },
      () => { reliefCalls++; },
    );

    monitor.check();       // over threshold → relief
    monitor.check();       // still over → relief
    letHeap.mb = 30;       // below recovery threshold
    monitor.check();       // recovered → no relief
    monitor.check();       // still recovered → no relief

    expect(reliefCalls).toBe(2);
  });
});

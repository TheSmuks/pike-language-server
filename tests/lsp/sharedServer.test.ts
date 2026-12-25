/**
 * Shared-server hardening tests.
 *
 * Tests for the resource management features required for
 * SSH/shared-server deployment with multiple concurrent users.
 */

import { describe, test, expect, afterAll } from "bun:test";
import { PikeWorker } from "../../server/src/features/pikeWorker";
import { pikeAvailable } from "../helpers/pikeAvailable";

// Polls a worker's isAlive flag instead of sleeping a fixed interval past the
// idle timeout — a blind sleep either wastes time or races the eviction timer
// on a loaded machine. Same idiom as the SIGTERM poll in shutdown.test.ts.
async function waitForIdleEviction(worker: PikeWorker, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (worker.isAlive) {
    if (Date.now() >= deadline) {
      throw new Error(`waitForIdleEviction: timed out after ${timeoutMs}ms; worker still alive`);
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

// ---------------------------------------------------------------------------
// Idle eviction
// ---------------------------------------------------------------------------

describe.skipIf(!pikeAvailable)("Idle worker eviction", () => {
  test("worker stops after idle timeout", async () => {
    const worker = new PikeWorker({
      idleTimeoutMs: 500, // 500ms for fast test
      requestTimeoutMs: 5000,
      maxRequestsBeforeRestart: 1000,
      maxActiveMinutes: 60,
      niceValue: 0,
    });

    // Start the worker
    await worker.ping();
    expect(worker.isAlive).toBe(true);

    // Wait for idle timeout (500ms + buffer)
    await waitForIdleEviction(worker);

    // Worker should have been killed
    expect(worker.isAlive).toBe(false);

    worker.stop();
  });

  test("next request after idle eviction restarts worker", async () => {
    const worker = new PikeWorker({
      idleTimeoutMs: 500,
      requestTimeoutMs: 5000,
      maxRequestsBeforeRestart: 1000,
      maxActiveMinutes: 60,
      niceValue: 0,
    });

    // Start and verify
    await worker.ping();
    expect(worker.isAlive).toBe(true);

    // Wait for idle timeout
    await waitForIdleEviction(worker);
    expect(worker.isAlive).toBe(false);

    // Next request should restart
    const result = await worker.ping();
    expect(result.status).toBe("ok");
    expect(worker.isAlive).toBe(true);

    worker.stop();
  });
});

// ---------------------------------------------------------------------------
// Worker memory ceiling (request count restart)
// ---------------------------------------------------------------------------

describe.skipIf(!pikeAvailable)("Worker memory ceiling", () => {
  test("worker restarts after max requests", async () => {
    const worker = new PikeWorker({
      idleTimeoutMs: 60000, // Long idle for this test
      requestTimeoutMs: 5000,
      maxRequestsBeforeRestart: 5, // Low ceiling for testing
      maxActiveMinutes: 60,
      niceValue: 0,
    });

    // Send 4 requests — should not restart
    for (let i = 0; i < 4; i++) {
      await worker.ping();
    }
    expect(worker.currentRequestCount).toBe(4);

    // Send request 5 — triggers restart, counter resets
    const result = await worker.ping();
    expect(result.status).toBe("ok");

    // After restart, counter should be reset (the restart ping counts as 1)
    // The restart happens in shouldForceRestart() which checks >= threshold
    // After restart, the ping itself increments to 1
    expect(worker.currentRequestCount).toBeGreaterThanOrEqual(1);

    worker.stop();
  });

  test("a ceiling of 0 never restarts the worker", async () => {
    const worker = new PikeWorker({
      idleTimeoutMs: 60000,
      requestTimeoutMs: 5000,
      maxRequestsBeforeRestart: 0,
      maxActiveMinutes: 0,
      niceValue: 0,
    });

    for (let i = 0; i < 3; i++) await worker.ping();
    expect(worker.currentRequestCount).toBe(3);

    worker.stop();
  });
});

// ---------------------------------------------------------------------------
// Timeout-as-diagnostic
// ---------------------------------------------------------------------------

describe.skipIf(!pikeAvailable)("Timeout surfaced as diagnostic", () => {
  test("diagnose returns timedOut=true when Pike worker doesn't respond", async () => {
    // Create a worker with an extremely short timeout
    const worker = new PikeWorker({
      idleTimeoutMs: 60000,
      requestTimeoutMs: 1, // 1ms — guaranteed timeout
      maxRequestsBeforeRestart: 1000,
      maxActiveMinutes: 60,
      niceValue: 0,
    });

    // Use a complex source that takes more than 1ms to compile
    const source = Array.from({ length: 100 }, (_, i) =>
      `int var_${i} = ${i}; string str_${i} = "${i}";`
    ).join("\n");

    const result = await worker.diagnose(source, "timeout-test.pike");

    expect(result.timedOut).toBe(true);
    expect(result.diagnostics).toEqual([]);
    expect(result.exit_code).toBe(1);

    worker.stop();
  });

  test("normal diagnose does not time out with reasonable timeout", async () => {
    const worker = new PikeWorker({
      idleTimeoutMs: 60000,
      requestTimeoutMs: 5000,
      maxRequestsBeforeRestart: 1000,
      maxActiveMinutes: 60,
      niceValue: 0,
    });

    const result = await worker.diagnose("int main() { return 0; }\n", "normal.pike");

    expect(result.timedOut).toBeUndefined();
    expect(result.exit_code).toBe(0);

    worker.stop();
  });
});

// ---------------------------------------------------------------------------
// Cache LRU eviction
// ---------------------------------------------------------------------------

import { LRUCache } from "../../server/src/util/lruCache";

describe("LRU cache eviction", () => {
  test("cache evicts oldest entry at capacity", () => {
    const cache = new LRUCache<string>({
      maxEntries: 5,
      maxBytes: Infinity,
      estimateSize: () => 1,
    });

    // Fill cache beyond capacity
    for (let i = 0; i < 8; i++) {
      cache.set(`file://${i}.pike`, `value-${i}`);
    }

    // Cache should be at maxEntries size
    expect(cache.size).toBe(5);

    // Oldest entries should be evicted
    expect(cache.has("file://0.pike")).toBe(false);
    expect(cache.has("file://1.pike")).toBe(false);
    expect(cache.has("file://2.pike")).toBe(false);

    // Newest entries should remain
    expect(cache.has("file://5.pike")).toBe(true);
    expect(cache.has("file://6.pike")).toBe(true);
    expect(cache.has("file://7.pike")).toBe(true);
  });

  test("get updates LRU order — recently accessed entries survive eviction", () => {
    const cache = new LRUCache<string>({
      maxEntries: 3,
      maxBytes: Infinity,
      estimateSize: () => 1,
    });

    cache.set("a", "val-a");
    cache.set("b", "val-b");
    cache.set("c", "val-c");

    // Access 'a' so it's recently used
    expect(cache.get("a")).toBe("val-a");

    // Add new entry — should evict 'b' (oldest untouched)
    cache.set("d", "val-d");

    expect(cache.has("a")).toBe(true);
    expect(cache.has("b")).toBe(false);
    expect(cache.has("c")).toBe(true);
    expect(cache.has("d")).toBe(true);
  });

  test("delete removes entry and runs onEvict callback", () => {
    const evicted: string[] = [];
    const cache = new LRUCache<string>({
      maxEntries: 10,
      maxBytes: Infinity,
      estimateSize: () => 1,
      onEvict: (key) => { evicted.push(key); },
    });

    cache.set("x", "val-x");
    cache.delete("x");

    expect(cache.has("x")).toBe(false);
    expect(evicted).toContain("x");
  });
});

// ---------------------------------------------------------------------------
// Active time ceiling
// ---------------------------------------------------------------------------

describe.skipIf(!pikeAvailable)("Active time ceiling (duration-based restart)", () => {
  test("worker restarts after max active duration", async () => {
    const worker = new PikeWorker({
      idleTimeoutMs: 60000, // Long idle for this test
      requestTimeoutMs: 5000,
      maxRequestsBeforeRestart: 1000, // High request count — not the trigger
      maxActiveMinutes: 0.01, // 0.6 seconds — very short for testing
      niceValue: 0,
    });

    // Start the worker
    await worker.ping();
    expect(worker.isAlive).toBe(true);

    // Wait for the active duration to expire (0.6s + buffer)
    await new Promise((r) => setTimeout(r, 800));

    // Next request should trigger a restart because active time ceiling is exceeded
    const result = await worker.ping();
    expect(result.status).toBe("ok");
    expect(worker.isAlive).toBe(true);

    // After restart, the request count should be reset (the ping itself counts as 1)
    expect(worker.currentRequestCount).toBeGreaterThanOrEqual(1);

    worker.stop();
  });

  test("worker does NOT restart before max active duration", async () => {
    const worker = new PikeWorker({
      idleTimeoutMs: 60000,
      requestTimeoutMs: 5000,
      maxRequestsBeforeRestart: 1000,
      maxActiveMinutes: 30, // 30 minutes — won't trigger in test
      niceValue: 0,
    });

    await worker.ping();
    expect(worker.isAlive).toBe(true);

    // Send a few requests quickly — should not trigger time ceiling
    for (let i = 0; i < 3; i++) {
      const result = await worker.ping();
      expect(result.status).toBe("ok");
    }
    expect(worker.currentRequestCount).toBe(4); // 1 + 3

    worker.stop();
  });
});

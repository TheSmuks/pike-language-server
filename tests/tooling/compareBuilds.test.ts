/**
 * tools/perf/compare-builds.mjs fails on a real regression and not on noise.
 *
 * CI runs the comparison itself; here only its verdict is tested, on numbers
 * one build gave when CI compared it with itself.
 */

import { describe, test, expect } from "bun:test";
import { compare, LIMITS, median } from "../../tools/perf/compare-builds.mjs";

const run = (cpuMs: number, heapPeakMb: number, heapRetainedMb: number, rssPeakMb: number) =>
  ({ cpuMs, heapPeakMb, heapRetainedMb, rssPeakMb });
const BASE = [run(2120, 48.5, 28.6, 152), run(1920, 49.3, 29.2, 151), run(1930, 48.8, 28.6, 154), run(1940, 48.8, 28.5, 151), run(1930, 48.9, 28.5, 155)];
const NOISE = [run(2030, 48.7, 28.5, 154), run(1960, 48.6, 28.6, 153), run(1900, 48.7, 28.6, 153), run(1920, 48.8, 28.6, 154), run(1920, 48.9, 28.5, 155)];

const regressions = (head: typeof BASE) => compare(BASE, head).filter(row => row.isRegression).map(row => row.key);

describe("compare-builds", () => {
  test("accepts two sessions of one build", () => {
    expect(regressions(NOISE)).toEqual([]);
    expect(compare(NOISE, BASE).filter(row => row.isRegression)).toEqual([]);
  });

  test("names the number that got worse", () => {
    expect(regressions(NOISE.map(one => ({ ...one, cpuMs: one.cpuMs * 1.15 })))).toEqual(["cpuMs"]);
    expect(regressions(NOISE.map(one => ({ ...one, heapRetainedMb: one.heapRetainedMb + 2 })))).toEqual(["heapRetainedMb"]);
    expect(regressions(NOISE.map(one => ({ ...one, rssPeakMb: one.rssPeakMb * 1.1 })))).toEqual(["rssPeakMb"]);
  });

  test("one slow run out of five is not a regression", () => {
    expect(regressions([run(9000, 90, 60, 400), ...NOISE.slice(1)])).toEqual([]);
  });

  test("a build that got better passes", () => {
    expect(regressions(NOISE.map(one => ({ ...one, cpuMs: one.cpuMs / 2 })))).toEqual([]);
  });

  test("numbers that were not measured are an error, not a pass", () => {
    expect(() => compare(BASE, NOISE.map(one => ({ ...one, heapPeakMb: 0 })))).toThrow("heapPeakMb was not measured");
    expect(() => median([])).toThrow("no values");
  });

  test("limits the four numbers", () => {
    expect(LIMITS.map(limit => limit.key)).toEqual(["cpuMs", "heapPeakMb", "heapRetainedMb", "rssPeakMb"]);
  });
});

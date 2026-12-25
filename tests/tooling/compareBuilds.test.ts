/**
 * tools/perf/compare-builds.mjs fails on a real regression and not on noise.
 *
 * CI runs the comparison itself; here only its verdict is tested, on numbers
 * of the size the corpus session gives. The runs marked as noise were measured
 * on one build.
 */

import { describe, test, expect } from "bun:test";
import { compare, LIMITS, median } from "../../tools/perf/compare-builds.mjs";

const run = (cpuMs: number, heapPeakMb = 49, heapRetainedMb = 28.6, rssPeakMb = 151) =>
  ({ cpuMs, heapPeakMb, heapRetainedMb, rssPeakMb });
const BASE = [run(1850, 48.9), run(1970, 49.7, 29.2), run(1830, 48.9), run(2340, 47.8), run(2380, 49.4, 29.2)];
const NOISE = [run(1910, 48.7), run(2060, 48.8), run(1840, 48.7), run(2340, 49.4, 29.3), run(2270, 49.2, 29.2)];

const regressions = (head: typeof BASE) => compare(BASE, head).filter(row => row.isRegression).map(row => row.key);

describe("compare-builds", () => {
  test("accepts two sessions of one build", () => {
    expect(regressions(NOISE)).toEqual([]);
    expect(compare(NOISE, BASE).filter(row => row.isRegression)).toEqual([]);
  });

  test("names the number that got worse", () => {
    expect(regressions(NOISE.map(one => ({ ...one, cpuMs: one.cpuMs * 1.3 })))).toEqual(["cpuMs"]);
    expect(regressions(NOISE.map(one => ({ ...one, heapRetainedMb: one.heapRetainedMb + 5 })))).toEqual(["heapRetainedMb"]);
    expect(regressions(NOISE.map(one => ({ ...one, rssPeakMb: one.rssPeakMb * 1.4 })))).toEqual(["rssPeakMb"]);
  });

  test("one slow run out of five is not a regression", () => {
    expect(regressions([run(9000), ...NOISE.slice(1)])).toEqual([]);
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

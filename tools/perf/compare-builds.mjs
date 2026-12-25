#!/usr/bin/env node
/**
 * Fail when one build of the server needs more CPU or memory than another.
 *
 *   node tools/perf/compare-builds.mjs <base repo> <head repo> <workspace> <scratch> [--pairs N]
 *
 * Runs session-probe.mjs on the two builds in turn, N times each, and compares
 * the medians. In turn, because a shared machine gets slower and faster over
 * minutes, and that must hit both builds alike. CPU time, not wall time, for
 * the same reason. CI runs it on every pull request, against its base.
 *
 * LIMITS says how much worse each number may be, and why that much.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PROBE = join(dirname(fileURLToPath(import.meta.url)), "session-probe.mjs");
const PAIRS_DEFAULT = 5;

/**
 * How much of the base's median the head may use. Measured on GitHub's runners,
 * ten comparisons of one build with itself (2026-12-25): the medians of five
 * were at most 2.4% apart for CPU, 0.4% for both heaps and 1.3% for RSS. Each
 * limit is at least four times that, so an unchanged build does not fail.
 * A single run can be 12% off, which is why it is a median of five. The peak
 * of the heap gets more: it depends on when garbage is collected, and single
 * runs were either near 49 MB or near 42 MB. The retained heap shows a leak.
 */
export const LIMITS = [
  { key: "cpuMs", unit: "ms", ratioMax: 1.1 },
  { key: "heapPeakMb", unit: "MB", ratioMax: 1.2 },
  { key: "heapRetainedMb", unit: "MB", ratioMax: 1.05 },
  { key: "rssPeakMb", unit: "MB", ratioMax: 1.08 },
];

export function median(values) {
  if (values.length === 0) throw new Error("no values");
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** One row per number: both medians, their ratio, and whether it is a regression. */
export function compare(baseRuns, headRuns) {
  return LIMITS.map(({ key, unit, ratioMax }) => {
    const [base, head] = [baseRuns, headRuns].map((runs) => median(runs.map((run) => run[key])));
    if (!(base > 0 && head > 0)) throw new Error(`${key} was not measured`);
    const ratio = head / base;
    return { key, unit, base, head, ratio, ratioMax, isRegression: ratio > ratioMax };
  });
}

function measure(repo, workspace, scratch) {
  const probe = spawnSync(process.execPath, [PROBE, repo, workspace, scratch, "--no-idle", "--all-files"], {
    encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], timeout: 300_000,
  });
  if (probe.status !== 0) throw new Error(`session-probe failed on ${repo} (${probe.error?.message ?? `exit ${probe.status}`})`);
  const { afterOpen, demotions } = JSON.parse(probe.stdout);
  if (demotions > 0) throw new Error("the memory governor demoted files, which makes the numbers incomparable");
  const { cpuMsTotal: cpuMs, heapPeakMb, heapRetainedMb, rssPeakMb } = afterOpen;
  return { cpuMs, heapPeakMb, heapRetainedMb, rssPeakMb };
}

function main() {
  const [base, head, workspace, scratch] = process.argv.slice(2, 6).map((path) => resolve(path));
  const pairsAt = process.argv.indexOf("--pairs");
  const pairs = pairsAt < 0 ? PAIRS_DEFAULT : Number(process.argv[pairsAt + 1]);
  if (!scratch || !(pairs >= 3)) {
    console.error("usage: compare-builds.mjs <base repo> <head repo> <workspace> <scratch> [--pairs 3 or more]");
    process.exit(2);
  }
  for (const repo of [base, head]) {
    if (!existsSync(join(repo, "server/dist/server.mjs"))) throw new Error(`${repo} is not built: run bun run build there`);
  }
  measure(head, workspace, scratch); // The first start reads everything from disk. Not counted.
  const runs = { base: [], head: [] };
  for (let pair = 0; pair < pairs; pair++) {
    // Base first, then head first: neither always follows the other.
    for (const build of pair % 2 === 0 ? ["base", "head"] : ["head", "base"]) {
      const run = measure(build === "base" ? base : head, workspace, scratch);
      runs[build].push(run);
      console.log(`${build}  ${LIMITS.map(({ key, unit }) => `${key} ${run[key]} ${unit}`).join("  ")}`);
    }
  }
  const rows = compare(runs.base, runs.head);
  console.log("\nmedians");
  for (const { key, unit, base: before, head: after, ratio, ratioMax, isRegression } of rows) {
    console.log(`${isRegression ? "FAIL" : "ok  "}  ${key}: ${before} -> ${after} ${unit}, ${ratio.toFixed(3)} of the base (at most ${ratioMax})`);
  }
  if (rows.some((row) => row.isRegression)) {
    console.error("\nThis build needs more than its base. To see where the CPU time goes:\n" +
      "  node tools/perf/session-probe.mjs . corpus/files <scratch> --no-idle --all-files --cpu-prof <dir>\n" +
      "When the cost is worth it, say so in the pull request: the next one is compared with this build.");
    process.exit(1);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();

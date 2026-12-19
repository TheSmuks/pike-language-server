#!/usr/bin/env bun
/**
 * Compare two cold-click sweeps by file, line and column.
 *
 * Lists every click that had an answer and lost it, every answer that moved,
 * and the new answers grouped by where they lead, so each group can be checked
 * against the source once.
 *
 * Usage: bun tools/lsp-audit/cold-click-diff.ts <before.tsv> <after.tsv>
 */

import { readFileSync } from "node:fs";

const ANSWERED = new Set(["ok", "whole-file", "self-reference", "alias", "quoted-target"]);

function load(path: string): Map<string, string[]> {
  const rows = readFileSync(path, "utf8").split("\n").filter(line => line !== "").map(line => line.split("\t"));
  if (rows.length === 0) throw new Error(`${path} holds no rows`);
  return new Map(rows.map(row => [row.slice(0, 3).join(":"), row]));
}

function count(counts: Map<string, number>, key: string): void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

function print(title: string, counts: Map<string, number>): void {
  const total = [...counts.values()].reduce((sum, n) => sum + n, 0);
  console.log(`\n## ${title}: ${total}`);
  for (const [key, n] of [...counts].sort((a, b) => b[1] - a[1])) console.log(`${String(n).padStart(6)}  ${key}`);
}

const [before, after] = process.argv.slice(2).map(load);
if (!before || !after) throw new Error("usage: cold-click-diff.ts <before.tsv> <after.tsv>");

const transitions = new Map<string, number>();
const lost = new Map<string, number>();
const moved = new Map<string, number>();
const gained = new Map<string, number>();
let unmatched = 0;
for (const [key, now] of after) {
  const was = before.get(key);
  if (!was) { unmatched++; continue; }
  const [, , , name, , verdict, target, , source] = now;
  count(transitions, `${was[5]} -> ${verdict}`);
  if (ANSWERED.has(was[5]) && !ANSWERED.has(verdict)) count(lost, `${key} ${name}: ${was[6]} -> ${verdict} | ${source}`);
  else if (ANSWERED.has(was[5]) && was[6] !== target) count(moved, `${name}: ${was[6]} -> ${target} | ${key}`);
  if (was[5] === "empty" && ANSWERED.has(verdict)) count(gained, `${name} -> ${target}`);
}
print("transitions", transitions);
print("lost", lost);
print("moved", moved);
print("gained", gained);
console.log(`\nclicks in only the second sweep: ${unmatched}`);

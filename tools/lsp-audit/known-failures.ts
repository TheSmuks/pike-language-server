/**
 * Lists of failures a sweep is known to have. A list may only get shorter: a
 * new failure and a listed one that no longer happens are both errors.
 */

import { readFileSync, writeFileSync } from "node:fs";

/** What fails, by a key that names the place, and how. */
export type Failures = Record<string, string>;

export interface Comparison {
  /** Failures nobody has listed, or that fail in another way than listed: something broke. */
  unlisted: Failures;
  /** Listed failures that pass now: delete them from the list. */
  passing: string[];
}

export function compareFailures(found: Failures, known: Failures): Comparison {
  return {
    unlisted: Object.fromEntries(Object.entries(found).filter(([key, how]) => known[key] !== how)),
    passing: Object.keys(known).filter(key => !(key in found)),
  };
}

/** The lists in one file: `{ "broken": { … }, … }`. */
export function readKnownFailures<Name extends string>(path: string): Record<Name, Failures> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<Name, Failures>;
}

export function writeKnownFailures(path: string, lists: Record<string, Failures>): void {
  const sorted = Object.fromEntries(Object.entries(lists).map(([name, failures]) =>
    [name, Object.fromEntries(Object.entries(failures).sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true })))]));
  writeFileSync(path, `${JSON.stringify(sorted, null, 2)}\n`);
}

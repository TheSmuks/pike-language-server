/**
 * Which names a class can mean that looks its members up with `glob()`.
 *
 * Every pair of pattern and name is asked of `pike` and of the server, and a
 * pattern of many stars must end: a regular expression made of it does not.
 */

import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { canMean } from "../../server/src/features/selfLookup";
import { PIKE_BINARY, pikeAvailable } from "../helpers/pikeAvailable";

const GLOBS = ["tag_*", "a*b", "*", "a?", "[ab]*", "a**", "", "*b*", "*a?b", "?"];
const NAMES = ["tag_a", "tag_", "a", "ab", "axb", "axbc", "abab", "b", "aab"];

test.skipIf(!pikeAvailable)("a glob means the names that pike says", () => {
  const pairs = GLOBS.flatMap(glob => NAMES.map(name => [glob, name] as const));
  const run = spawnSync(PIKE_BINARY, ["-e", `write(sprintf("%{%d%}", ({ ${pairs.map(([glob, name]) => `glob("${glob}", "${name}")`).join(", ")} })));`], { encoding: "utf-8" });
  expect(run.stderr).toBe("");
  expect(pairs.map(([glob, name]) => canMean([{ glob }], name) ? "1" : "0").join("")).toBe(run.stdout);
});

test("a glob of many stars ends", () => {
  expect(canMean([{ glob: `${"*a".repeat(30)}*b` }], "a".repeat(60))).toBe(false);
});

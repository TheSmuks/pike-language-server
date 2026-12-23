/**
 * Regression: module and include paths from the environment keep the stdlib.
 *
 * Goal: with PIKE_MODULE_PATH and PIKE_INCLUDE_PATH set, the detected paths
 * hold every directory Pike itself searches, the installation's own last.
 * Reading only the first line of `pike --show-paths` took the first
 * environment directory for the installation's module path, and no stdlib
 * module resolved: `import Stdio; inherit File;` answered its own line.
 *
 * Method: run the real detection with the variables set, and check it against
 * what Pike reports: `master()->pike_module_path` and `pike_include_path`.
 */

import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { detectPikePaths } from "../../server/src/features/pikeDetection";
import { pikeAvailable, PIKE_BINARY } from "../helpers/pikeAvailable";

let root: string;
const saved = { module: process.env.PIKE_MODULE_PATH, include: process.env.PIKE_INCLUDE_PATH };

function restore(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "pike-env-paths-"));
  for (const dir of ["one", "two", "inc"]) mkdirSync(join(root, dir));
  process.env.PIKE_MODULE_PATH = `${join(root, "one")}:${join(root, "two")}`;
  process.env.PIKE_INCLUDE_PATH = join(root, "inc");
});

afterAll(() => {
  restore("PIKE_MODULE_PATH", saved.module);
  restore("PIKE_INCLUDE_PATH", saved.include);
  rmSync(root, { recursive: true, force: true });
});

/** A path list as Pike's master holds it, in search order. */
function pikeList(name: string): string[] {
  const out = execFileSync(PIKE_BINARY, ["-e", `write(master()->${name} * "\\n");`], { encoding: "utf8", env: process.env });
  return out.split("\n").filter(line => line.length > 0);
}

test.skipIf(!pikeAvailable)("every module and include path Pike searches is detected", async () => {
  const workspace = join(root, "workspace");
  const paths = await detectPikePaths(workspace, PIKE_BINARY);

  const modulePaths = pikeList("pike_module_path");
  expect(modulePaths.slice(0, 2)).toEqual([join(root, "one"), join(root, "two")]);
  expect(paths.modulePaths).toEqual([workspace, ...modulePaths]);
  expect(existsSync(join(paths.modulePaths[paths.modulePaths.length - 1], "Stdio.pmod"))).toBe(true);

  expect(paths.includePaths).toEqual([workspace, ...pikeList("pike_include_path")]);
  expect(paths.pikeHome.length).toBeGreaterThan(0);
});

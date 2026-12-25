/**
 * The builds keep the bundled indexes beside the server, not in it: as source
 * they cost 5 MB of heap and 16 MB while V8 compiled them (ADR 0059).
 *
 * Bundles the module that reads them with the flags of the build, runs that
 * with Node, and compares what it read with the files.
 */

import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");
const DATA = join(ROOT, "server/src/data");

/** What a build script says about JSON files, as command line flags. */
function jsonFlags(script: string): string[] {
  return readFileSync(join(ROOT, "scripts", script), "utf8").match(/--(?:loader:\.json|asset-names)=\S+/g) ?? [];
}

test.each(["build-server.sh", "build-standalone.sh"])("%s puts the indexes beside the bundle", (script) => {
  const directory = mkdtempSync(join(tmpdir(), "bundled-data-"));
  try {
    const bundle = join(directory, "bundle.mjs");
    execFileSync(join(ROOT, "node_modules/.bin/esbuild"), [
      join(ROOT, "server/src/bundledData.ts"), "--bundle", "--platform=node", "--format=esm", `--outfile=${bundle}`, "--log-level=error", ...jsonFlags(script),
    ]);
    expect(statSync(bundle).size).toBeLessThan(10_000);

    const names = readdirSync(DATA).filter((name) => name.endsWith(".json")).sort();
    expect(readdirSync(directory).filter((name) => name.endsWith(".json")).sort()).toEqual(names);
    const read = execFileSync("node", ["--input-type=module", "-e",
      `import * as data from ${JSON.stringify(bundle)};
       // Those that are read when they are needed are functions.
       const indexes = await Promise.all(Object.values(data).map((index) => typeof index === "function" ? index() : index));
       process.stdout.write(JSON.stringify(indexes.map((index) => JSON.stringify(index)).sort()))`,
    ], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    const expected = names.map((name) => JSON.stringify(JSON.parse(readFileSync(join(DATA, name), "utf8")))).sort();
    expect(JSON.parse(read)).toEqual(expected);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

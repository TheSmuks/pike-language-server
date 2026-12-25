/**
 * The start-up warning about an old Pike compares version numbers (#289).
 *
 * The strings have the form Common.pike builds from `version()`: "Pike v8.0
 * release 1116" becomes "8.0.1116". No Pike 7.8, 8.1 or 9.0 was run for this.
 */
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { isOlderThanPike8 } from "../../server/src/version";
import { PIKE_BINARY, pikeAvailable } from "../helpers/pikeAvailable";

const COMMON = resolve(import.meta.dir, "..", "..", "server", "pike", "Common.pike");

describe("isOlderThanPike8", () => {
  test.each(["7.8.866", "7.8", "7.9.5"])("%s is older", (version) => {
    expect(isOlderThanPike8(version)).toBe(true);
  });

  test.each(["8.0.1116", "8.0.1956", "8.1.13", "9.0.16", "10.0.1"])("%s is not older", (version) => {
    expect(isOlderThanPike8(version)).toBe(false);
  });

  test("a version that cannot be read draws no warning", () => {
    expect(isOlderThanPike8("unknown")).toBe(false);
    expect(isOlderThanPike8("")).toBe(false);
  });

  test.skipIf(!pikeAvailable)("Common.pike gives no version when it cannot read the text", () => {
    const code = `object common = compile_file("${COMMON}")();
      foreach (({ "garbage", "", "Pike v8.0", "Pike v8.0 release 1116" }), string text) write("[%s]", common->parse_version(text));`;
    const { stdout, stderr } = spawnSync(PIKE_BINARY, ["-e", code], { encoding: "utf8" });
    expect(stderr).toBe("");
    // It was "0.0", which is older than 8.0 and drew the warning.
    expect(stdout).toBe("[][][][8.0.1116]");
  });

  test.skipIf(!pikeAvailable)("Common.pike reports the installed Pike in the compared form", () => {
    const code = `write("%s %d.%d.%d", compile_file("${COMMON}")()->get_pike_version(), __REAL_MAJOR__, __REAL_MINOR__, __REAL_BUILD__);`;
    const [reported, real] = spawnSync(PIKE_BINARY, ["-e", code], { encoding: "utf8" }).stdout.split(" ");
    expect(reported).toMatch(/^\d+\.\d+\.\d+$/);
    expect(reported).toBe(real);
  });
});

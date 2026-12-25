/** A fresh worktree says that `pmp install` is missing, instead of failing five unrelated tests. */
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { missingPikeModules } from "../helpers/requirePikeModules";

describe("the Pike modules the tests need", () => {
  const root = mkdtempSync(join(tmpdir(), "worktree-"));

  test("a checkout without them names the command", () => {
    expect(missingPikeModules(root, true)).toContain("pmp install");
  });

  test("nothing is asked for without Pike, or once they are there", () => {
    expect(missingPikeModules(root, false)).toBeNull();
    mkdirSync(join(root, "modules"));
    writeFileSync(join(root, "modules", "Introspect.pmod"), "");
    expect(missingPikeModules(root, true)).toBeNull();
  });

  test("the test run loads the check", async () => {
    expect(await Bun.file(join(import.meta.dir, "../../bunfig.toml")).text()).toContain("requirePikeModules.ts");
  });
});

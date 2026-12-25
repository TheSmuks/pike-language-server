/**
 * The sweep over symbols implemented in C (#228): Pike chooses 50 of them, and
 * each has a page with the signature of hover. The links are checked against
 * Pike's sources by the same tool with `--sources`, which CI does not have; the
 * test of `linkProblems` shows that this check fails on a wrong line.
 */

import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { linkProblems, sweepCSymbols } from "../../tools/lsp-audit/c-symbols-sweep";
import { pikeAvailable } from "../helpers/pikeAvailable";

test.skipIf(!pikeAvailable)("each of 50 symbols that Pike has no source for has its page", async () => {
  const { samples, answered } = await sweepCSymbols();
  expect(samples).toHaveLength(50);
  expect(samples.filter(({ problems }) => problems.length > 0).map(({ path, problems }) => ({ path, problems }))).toEqual([]);
  expect(answered).toBe(50);
  expect(new Set(samples.map(({ kind }) => kind))).toEqual(new Set(["module", "class", "function", "constant", "member", "operator"]));
}, 60_000);

test("a link is checked against the sources of its release", () => {
  const sources = mkdtempSync(join(tmpdir(), "pike-sources-"));
  try {
    mkdirSync(join(sources, "src"));
    writeFileSync(join(sources, "src/operators.c"), "/*! @decl int sizeof(string a)\n */\nint n = 1; /* sizeof */\n  ADD_EFUN(\"sizeof\", f_sizeof);\n");
    const git = (...args: string[]) => execFileSync("git", ["-C", sources, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args]);
    git("init", "-q");
    git("add", ".");
    git("commit", "-qm", "sources");
    git("tag", "v8.0.1");
    const check = (link: string, path = "sizeof") => linkProblems(`https://github.com/pikelang/Pike/blob/${link}`, { path, kind: "function" }, sources);
    expect(check("v8.0.1/src/operators.c#L1")).toEqual([]);
    expect(check("v8.0.1/src/operators.c#L4")).toEqual([]);
    expect(check("v8.0.1/src/operators.c")).toEqual([]);
    expect(check("v8.0.1/src/operators.c#L3")).toEqual(["src/operators.c:3 does not declare sizeof: int n = 1; /* sizeof */"]);
    expect(check("v8.0.1/src/operators.c", "size")).toHaveLength(1);
    expect(check("v8.0.1/src/operator.c")).toEqual(["no such file in v8.0.1: src/operator.c"]);
    expect(check("v8.0.2/src/operators.c#L1")).toEqual(["the link is to v8.0.2, the sources are v8.0.1"]);
  } finally {
    rmSync(sources, { recursive: true, force: true });
  }
});

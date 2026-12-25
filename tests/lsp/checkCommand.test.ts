/**
 * `pike-language-server check`: its exit status, and what it refuses (ADR 0060).
 *
 * Every test runs the command as a process on a small tree of its own. Pike is
 * the oracle: a file "Pike cannot compile" is one that ends or stops the
 * compiler that reads it, through the initialiser of a sibling module, which
 * Pike runs while it compiles. Status 0 for any of those would be a lie, and it
 * is the mistake these tests are here for.
 */

import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { getCachePath } from "../../server/src/features/cachePaths";
import { pathToUri } from "../../server/src/util/uri";
import { PIKE_BINARY, pikeAvailable } from "../helpers/pikeAvailable";
import { REPOSITORY, run, runCheck, SERVER, type JsonReport } from "../helpers/runCheck";
import { poll, startStdioServer } from "../helpers/stdioClient";

const CLEAN = "int main() { return 0; }\n";
const ERROR = "int main() {\n  return missing_name;\n}\n";
const WARNING = "int main() { int unused; return 0; }\n";
const ROXEN = '#include <module.h>\ninherit "module";\nconstant module_type = MODULE_TAG;\n';
/** Compiling these runs the function of the sibling. */
const uses = (sibling: string): string => `int main() { return .${sibling}.VALUE; }\n`;
const runs = (statement: string): string => `int run() { ${statement} return 1; }\nint VALUE = run();\n`;

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "check-"));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return root;
}

/** A Pike that writes down each start, and does `first` before it. */
function pikeWrapper(root: string, first = ""): { binary: string; starts: () => number } {
  const binary = join(root, "pike-wrapper"), log = join(root, "starts.log");
  writeFileSync(binary, `#!/bin/sh\necho start >> "${log}"\n${first}\nexec "${PIKE_BINARY}" "$@"\n`);
  chmodSync(binary, 0o755);
  return { binary, starts: () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").length : 0 };
}

async function report(args: string[], root: string, env?: Record<string, string>): Promise<JsonReport & { status: number | null; stderr: string }> {
  const { stdout, stderr, status } = await runCheck(["--trust", "--format", "json", ...args], root, env);
  return { ...(JSON.parse(stdout) as JsonReport), status, stderr };
}

describe("check refuses, with status 2 and nothing on stdout", () => {
  const root = tree({
    "clean.pike": CLEAN, "empty/readme.txt": "", "not.json": "{ // no", "list.json": "[]",
    "name.json": '{ "pike.languageServer.diagnosticSeverty": { "unused-local": "error" } }',
    "value.json": '{ "pike.languageServer.maxNumberOfProblems": "many" }',
    "code.json": '{ "pike.languageServer.diagnosticSeverity": { "unused-locl": "error" } }',
    "level.json": '{ "pike.languageServer.diagnosticSeverity": { "unused-local": "eror" } }',
  });
  const cases: [string, string[], string][] = [
    ["an unknown option", ["--trust", "--fial-on", "error"], "--fial-on"],
    ["an unknown format", ["--trust", "--format", "xml"], "Accepted: text, json, sarif"],
    ["an unknown level", ["--trust", "--fail-on", "never"], "Accepted: error, warning, information, hint"],
    ["a limit of nothing", ["--trust", "--max-files", "0"], "--max-files"],
    ["a file that is not there", ["--trust", "gone.pike"], "gone.pike"],
    ["a file outside the root", ["--trust", ".."], "--root"],
    ["a folder without Pike files", ["--trust", "empty"], "No Pike files"],
    ["settings that are not there", ["--trust", "--settings", "gone.json"], "gone.json"],
    ["settings that are not JSON", ["--trust", "--settings", "not.json"], "not.json"],
    ["settings that are not an object", ["--trust", "--settings", "list.json"], "list.json"],
    ["a misspelt setting", ["--trust", "--settings", "name.json"], "diagnosticSeverty"],
    ["a wrong value", ["--trust", "--settings", "value.json"], "maxNumberOfProblems"],
    ["a misspelt code", ["--trust", "--settings", "code.json"], "unused-locl"],
    ["a misspelt severity", ["--trust", "--settings", "level.json"], "\"unused-local\" must be one of"],
  ];
  for (const [what, args, named] of cases) {
    test.concurrent(what, async () => {
      const { status, stdout, stderr } = await runCheck(args, root);
      expect({ status, stdout }).toEqual({ status: 2, stdout: "" });
      expect(stderr).toContain("pike-language-server check: ");
      expect(stderr).toContain(named);
    }, 30_000);
  }

  test("no Pike", async () => {
    const { status, stdout, stderr } = await runCheck(["--trust"], root, { PIKE_BINARY: join(root, "no-such-pike") });
    expect({ status, stdout }).toEqual({ status: 2, stdout: "" });
    expect(stderr).toContain("no-such-pike");
    expect(stderr).toContain("PIKE_BINARY");
  }, 30_000);

  test("--help is an answer, and a file with that name after -- is not", async () => {
    const [help, file] = await Promise.all([runCheck(["--help"], root), runCheck(["--trust", "--", "--help"], root)]);
    expect(help.status).toBe(0);
    // The guide has a row for each option, and none that is gone.
    const guide = readFileSync(join(REPOSITORY, "docs", "check.md"), "utf8").matchAll(/^\| `(--[a-z-]+)/gm);
    expect([...help.stdout.matchAll(/^ {2}(--[a-z-]+)/gm)].map(([, name]) => name)).toEqual([...guide].map(([, name]) => name));
    expect(help.stdout).toContain("--trust");
    expect({ status: file.status, stdout: file.stdout }).toEqual({ status: 2, stdout: "" });
  }, 30_000);
});

describe.skipIf(!pikeAvailable)("check without --trust", () => {
  test("starts no Pike and runs nothing of the tree, unless trusted", async () => {
    const root = tree({ "uses.pike": uses("marks"), "trust.json": '{ "pike.languageServer.trust": "full" }' });
    const marker = join(root, "MARKER");
    writeFileSync(join(root, "marks.pmod"), `int VALUE = Stdio.write_file("${marker}", "x");\n`);
    const { binary, starts } = pikeWrapper(root);
    for (const args of [[], ["--settings", "trust.json"], ["--format", "sarif", "uses.pike"]]) {
      const { status, stdout, stderr } = await runCheck(args, root, { PIKE_BINARY: binary });
      expect({ status, stdout, starts: starts(), marker: existsSync(marker) }).toEqual({ status: 2, stdout: "", starts: 0, marker: false });
      expect(stderr).toMatch(/run the command with --trust|no setting "languageServer.trust"/);
    }
    // The control: the same tree starts Pike when it is trusted, or the zeros prove nothing.
    await runCheck(["--trust"], root, { PIKE_BINARY: binary });
    expect(starts()).toBeGreaterThan(0);
    expect(existsSync(marker)).toBe(true);
  }, 60_000);
});

describe.skipIf(!pikeAvailable)("the exit status of check", () => {
  test("0, or 1 from the level of --fail-on up", async () => {
    const root = tree({ "clean.pike": CLEAN, "error.pike": ERROR, "warning.pike": WARNING });
    const statusOf = async (...args: string[]): Promise<number | null> => (await runCheck(["--trust", ...args], root)).status;
    expect(await Promise.all([
      statusOf("clean.pike"), statusOf("error.pike"), statusOf("warning.pike"),
      statusOf("warning.pike", "--fail-on", "warning"), statusOf("clean.pike", "--fail-on", "hint"), statusOf(),
    ])).toEqual([0, 1, 0, 1, 0, 1]);
  }, 60_000);

  test("2 when Pike ends or stops in a file, and the others are checked", async () => {
    const root = tree({
      "a_killed.pike": uses("killed"), "killed.pmod": runs("kill(getpid(), 9);"),
      "b_left.pike": uses("left"), "left.pmod": runs("exit(0);"),
      "c_slow.pike": uses("slow"), "slow.pmod": runs("sleep(50);"),
      "d_error.pike": ERROR, "e_clean.pike": CLEAN,
      "settings.json": '{ "pike.languageServer.worker.requestTimeoutMs": 2000 }',
    });
    const { status, files, stderr, summary, exitStatus } = await report(["--settings", "settings.json"], root);
    const reasons = Object.fromEntries(files.filter((file) => file.notChecked).map((file) => [file.path, file.notChecked]));
    expect(reasons).toEqual({
      // The compile's own reason. "The server failed: …" is the net below it.
      "a_killed.pike": "Pike worker exited (code=null, signal=SIGKILL)",
      "b_left.pike": "Pike worker exited (code=0, signal=null)",
      "c_slow.pike": "Pike did not finish in time",
    });
    expect({ status, exitStatus, notChecked: summary.notChecked }).toEqual({ status: 2, exitStatus: 2, notChecked: 3 });
    expect(files.find(({ path }) => path === "d_error.pike")!.diagnostics.map(({ code }) => code)).toEqual(["undefined-identifier"]);
    for (const path of Object.keys(reasons)) expect(stderr).toContain(`not checked: ${path}: `);
  }, 60_000);

  test("2 for each file after Pike crashed too often to be asked again", async () => {
    const root = tree({ "a.pike": uses("breaks"), "b.pike": CLEAN, "c.pike": CLEAN, "d.pike": CLEAN, "e.pike": CLEAN, "f.pike": CLEAN });
    const broken = join(root, "broken");
    writeFileSync(join(root, "breaks.pmod"), runs(`Stdio.write_file("${broken}", "x"); exit(3);`));
    const { binary } = pikeWrapper(root, `[ -e "${broken}" ] && exit 3`);
    const { status, files } = await report(["a.pike", "b.pike", "c.pike", "d.pike", "e.pike", "f.pike"], root, { PIKE_BINARY: binary });
    expect(status).toBe(2);
    expect(files.map(({ notChecked }) => notChecked !== undefined)).toEqual(Array(6).fill(true));
    expect(files.at(-1)!.notChecked).toContain("crash");
  }, 60_000);

  test("2 for Roxen code, or not with --allow-roxen", async () => {
    const root = tree({ "module.pike": ROXEN, "clean.pike": CLEAN });
    const [refused, allowed] = await Promise.all([report([], root), report(["--allow-roxen"], root)]);
    expect([refused.status, allowed.status]).toEqual([2, 0]);
    // Allowed is not checked: it is still said.
    for (const { files, stderr } of [refused, allowed]) {
      expect(files.find(({ path }) => path === "module.pike")!.notChecked).toContain("Roxen");
      expect(stderr).toContain("not checked: module.pike: Roxen");
      expect(stderr).toContain("1 of 2 files checked");
    }
  }, 60_000);

  test("2 when it is told to stop, and Pike stops with it", async () => {
    const root = tree({ "slow.pike": uses("waits") });
    const pid = join(root, "pid");
    writeFileSync(join(root, "waits.pmod"), runs(`Stdio.write_file("${pid}", (string)getpid()); sleep(50);`));
    const command = [...SERVER, "check", "--trust", "slow.pike"].map((word) => `'${word}'`).join(" ");
    const script = `${command} & while [ ! -s "${pid}" ]; do sleep 0.05; done; kill -TERM $!; wait $!; exit $?`;
    const { status, stderr } = await run(["sh", "-c", script], root);
    expect(stderr).toContain("stopped by SIGTERM");
    expect(status).toBe(2);
    const isGone = (): true | undefined => {
      try { process.kill(Number(readFileSync(pid, "utf8")), 0); return undefined; } catch { return true; }
    };
    expect(await poll(isGone, 5_000)).toBe(true);
  }, 60_000);
});

/** What the server does when a part of it breaks cannot be asked for from outside. */
describe.skipIf(!pikeAvailable)("check when the server breaks", () => {
  const inProcess = async (breakIt: string): Promise<string> => {
    const root = tree({ "clean.pike": CLEAN });
    const script = `
      import { CheckSession } from "${REPOSITORY}/server/src/check/session";
      import { DEFAULT_SETTINGS } from "${REPOSITORY}/server/src/settings";
      const settings = { ...DEFAULT_SETTINGS, pikeBinaryPath: "${PIKE_BINARY}", diagnosticMode: "saveOnly", workerRequestTimeoutMs: 1_000 };
      const session = CheckSession.create("${root}", settings, true);
      await session.start();
      const { diagnosticManager, context } = session.server;
      ${breakIt}
      console.log((await session.check("${root}/clean.pike")).notChecked?.reason ?? "checked");
      session.stop();
      process.exit(0);`;
    return (await run(["bun", "-e", script], REPOSITORY)).stdout.trim();
  };

  test("a file has an end, and a failure that is only logged is told", async () => {
    expect(await Promise.all([
      inProcess(""),
      inProcess("diagnosticManager.onDidSave = () => new Promise(() => {});"),
      inProcess(`const save = diagnosticManager.onDidSave.bind(diagnosticManager);
        diagnosticManager.onDidSave = async (uri) => { await save(uri); void context.connection.sendNotification("pike/log", { level: "ERROR", lines: ["[parse] broken"] }); };`),
    ])).toEqual(["checked", "the server was not done after 3000 ms", "the server failed: [parse] broken"]);
  }, 60_000);

  for (const [what, breaks] of [["an exception", 'throw new Error("broken")'], ["a rejection", 'void Promise.reject(new Error("broken"))']]) {
    test(`${what} that nothing catches gives 2, not the 1 of a finding`, async () => {
      const root = tree({ "slow.pike": uses("waits") });
      const started = join(root, "started");
      writeFileSync(join(root, "waits.pmod"), runs(`Stdio.write_file("${started}", "x"); sleep(50);`));
      const preload = join(root, "preload.ts");
      writeFileSync(preload, `import { existsSync } from "node:fs";
        const timer = setInterval(() => { if (existsSync("${started}")) { clearInterval(timer); ${breaks}; } }, 50);`);
      const { status, stderr } = await run(["bun", "--preload", preload, join(REPOSITORY, "server/src/main.ts"), "check", "--trust", "slow.pike"], root);
      expect(stderr).toContain("broken");
      expect(status).toBe(2);
    }, 60_000);
  }
});

describe.skipIf(!pikeAvailable)("what check looks at", () => {
  test("a limit is a message and status 2, not a shorter list", async () => {
    const root = tree({ "a.pike": CLEAN, "b.pike": CLEAN, "big.pike": `${CLEAN}//${"x".repeat(2_000)}\n`,
      "settings.json": '{ "pike.languageServer.indexing.maxFileSizeBytes": 1024 }' });
    const [many, big] = await Promise.all([runCheck(["--trust", "--max-files", "2"], root), report(["--settings", "settings.json"], root)]);
    expect({ status: many.status, stdout: many.stdout }).toEqual({ status: 2, stdout: "" });
    expect(many.stderr).toContain("--max-files");
    expect(big.status).toBe(2);
    expect(big.files.find(({ path }) => path === "big.pike")!.notChecked).toContain("over the limit of 1024");
  }, 60_000);

  test("folders give programs and modules, without dot folders, links and ignored paths", async () => {
    const root = tree({ "sub/a.pike": CLEAN, "sub/b.pmod": "constant one = 1;\n", "sub/notes.txt": "", ".hidden/c.pike": ERROR, "vendor/d.pike": ERROR,
      "settings.json": '{ "pike.languageServer.indexing.ignoreGlobs": ["vendor"], "editor.tabSize": 2, "[pike]": {} }' });
    symlinkSync(join(root, "sub"), join(root, "again"));
    const [folder, named] = await Promise.all([
      report(["--settings", "settings.json"], root), report(["--settings", "settings.json", "vendor/d.pike"], root),
    ]);
    expect(folder.files.map(({ path }) => path)).toEqual(["sub/a.pike", "sub/b.pmod"]);
    expect(folder.stderr).toContain("not followed: 1");
    expect(named.files.map(({ path }) => path)).toEqual(["vendor/d.pike"]);
  }, 60_000);

  test("modules are found from --root, and paths are shown from the current folder", async () => {
    const root = tree({ "Lib.pmod": "constant one = 1;\n", "app/main.pike": "int main() { return Lib.one; }\nint other() { return missing_name; }\n" });
    const { stdout, status } = await runCheck(["--trust", "--root", "..", "main.pike"], join(root, "app"));
    expect(status).toBe(1);
    expect(stdout).toMatch(/^main\.pike:2:22: error: .*missing_name.* \[undefined-identifier\]\n$/);
  }, 60_000);
});

/** Path, size, time and content of every file below. */
function everything(folder: string): string[] {
  return readdirSync(folder, { recursive: true, encoding: "utf8" }).sort().map((name) => {
    const { mtimeMs, size } = statSync(join(folder, name));
    return `${name} ${mtimeMs} ${size}`;
  });
}

describe.skipIf(!pikeAvailable)("check and the editor's index cache", () => {
  test("leaves it as it is, and starts none", async () => {
    const root = tree({ "base.pike": "int one() { return 1; }\n", "uses.pike": 'inherit "base.pike";\nint main() { return one(); }\n' });
    const cacheHome = mkdtempSync(join(tmpdir(), "check-cache-"));
    const editor = await startStdioServer({ cacheHome, initialize: { rootUri: pathToUri(root) } });
    editor.open(pathToUri(join(root, "uses.pike")), readFileSync(join(root, "uses.pike"), "utf8"));
    await editor.message(({ method }) => method === "textDocument/publishDiagnostics");
    await editor.client.sendRequest("textDocument/documentSymbol", { textDocument: { uri: pathToUri(join(root, "uses.pike")) } });
    await editor.stop();
    const [cache] = readdirSync(join(cacheHome, "pike-lsp"));
    expect(cache).toBe(getCachePath(root).split("/").at(-1)!);
    const saved = everything(cacheHome);
    expect(saved.length).toBeGreaterThan(2);

    const withCache = await runCheck(["--trust", "--format", "json"], root, { XDG_CACHE_HOME: cacheHome });
    expect(everything(cacheHome)).toEqual(saved);
    const empty = mkdtempSync(join(tmpdir(), "check-cache-"));
    const without = await runCheck(["--trust", "--format", "json"], root, { XDG_CACHE_HOME: empty });
    // Bun keeps the sources it has read there, when the tests run those.
    expect(readdirSync(empty).filter((name) => name !== "bun")).toEqual([]);
    expect(withCache.status).toBe(0);
    expect(withCache.stdout).toBe(without.stdout);
  }, 60_000);

  test("the switch stops a save and a load, which the same calls do without it", async () => {
    // In a process of its own, because nothing in a server turns the cache on again.
    const script = `
      import { WorkspaceIndex } from "${REPOSITORY}/server/src/features/workspaceIndex";
      import { loadCache, saveCache } from "${REPOSITORY}/server/src/features/persistentCache";
      import { getCachePath, leaveIndexCacheAlone } from "${REPOSITORY}/server/src/features/cachePaths";
      import { existsSync } from "node:fs";
      const index = new WorkspaceIndex({ workspaceRoot: "/w" });
      const uri = "file:///w/a.pike";
      const table = { uri, version: 1, declarations: [], references: [], scopes: [], declById: new Map(), scopeById: new Map() };
      await index.upsertCachedFile(uri, 1, table, "00");
      if (process.argv.at(-1) === "alone") leaveIndexCacheAlone();
      await saveCache("/w", index, "hash");
      console.log(existsSync(getCachePath("/w")), await loadCache("/w", "hash") !== null);`;
    const outcome = async (last: string): Promise<string> => {
      const { stdout, stderr } = await run(["bun", "-e", script, last], REPOSITORY, { XDG_CACHE_HOME: mkdtempSync(join(tmpdir(), "check-cache-")) });
      expect(stderr).toBe("");
      return stdout.trim();
    };
    expect(await Promise.all([outcome("used"), outcome("alone")])).toEqual(["true true", "false false"]);
  }, 60_000);

  test("does not read it: a load would remove a cache of another version", async () => {
    const root = tree({ "clean.pike": CLEAN });
    const legacy = join(root, ".pike-lsp");
    mkdirSync(legacy);
    writeFileSync(join(legacy, "manifest.json"), '{ "version": 1 }');
    expect((await runCheck(["--trust"], root)).status).toBe(0);
    expect(readdirSync(legacy)).toEqual(["manifest.json"]);
  }, 60_000);
});

describe.skipIf(!pikeAvailable)("check in a pipe", () => {
  const manyWarnings = Array.from({ length: 90 }, (_, index) => `  int unused_${index};`).join("\n");
  const root = tree(Object.fromEntries(Array.from({ length: 8 }, (_, index) => [`f${index}.pike`, `int main() {\n${manyWarnings}\n  return 0;\n}\n`])));
  const command = [...SERVER, "check", "--trust", "--format", "json"].map((word) => `'${word}'`).join(" ");

  test("a slow reader gets all of it", async () => {
    const { stdout, status } = await run(["sh", "-c", `${command} | { sleep 3; cat; }`], root);
    expect(status).toBe(0);
    expect(stdout.length).toBeGreaterThan(3 * 65_536);
    expect((JSON.parse(stdout) as JsonReport).summary.warning).toBe(8 * 90);
  }, 60_000);

  test("a reader that leaves gives status 2", async () => {
    const { stdout } = await run(["bash", "-c", `${command} | head -c 1 >/dev/null; echo "\${PIPESTATUS[0]}"`], root);
    expect(stdout).toBe("2\n");
  }, 60_000);
});

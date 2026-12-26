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
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Diagnostic } from "vscode-languageserver-types";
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
    const { status, files, stderr, summary, exitStatus, notChecked } = await report(["--settings", "settings.json"], root);
    const reasons = Object.fromEntries(notChecked.map(({ path, reason }) => [path, reason]));
    expect(reasons).toEqual({
      // The compile's own reason. "The server failed: …" is the net below it.
      "a_killed.pike": expect.stringContaining("(Pike worker exited (code=null, signal=SIGKILL))"),
      "b_left.pike": expect.stringContaining("(Pike worker exited (code=0, signal=null))"),
      "c_slow.pike": "Pike did not finish in time",
    });
    expect({ status, exitStatus, notChecked: summary.notChecked }).toEqual({ status: 2, exitStatus: 2, notChecked: 3 });
    expect(files.find(({ path }) => path === "d_error.pike")!.diagnostics.map(({ code }) => code)).toEqual(["undefined-identifier"]);
    for (const path of Object.keys(reasons)) expect(stderr).toContain(`${path}: not checked: `);
  }, 60_000);

  test("2 for each file after Pike crashed too often to be asked again", async () => {
    const root = tree({ "a.pike": uses("breaks"), "b.pike": CLEAN, "c.pike": CLEAN, "d.pike": CLEAN, "e.pike": CLEAN, "f.pike": CLEAN });
    const broken = join(root, "broken");
    writeFileSync(join(root, "breaks.pmod"), runs(`Stdio.write_file("${broken}", "x"); exit(3);`));
    const { binary } = pikeWrapper(root, `[ -e "${broken}" ] && exit 3`);
    const { status, notChecked } = await report(["a.pike", "b.pike", "c.pike", "d.pike", "e.pike", "f.pike"], root, { PIKE_BINARY: binary });
    expect(status).toBe(2);
    expect(notChecked.length).toBe(6);
    expect(notChecked.at(-1)!.reason).toContain("crash");
  }, 60_000);

  test("2 for Roxen code, or not with --allow-roxen", async () => {
    const root = tree({ "module.pike": ROXEN, "clean.pike": CLEAN });
    const [refused, allowed] = await Promise.all([report([], root), report(["--allow-roxen"], root)]);
    expect([refused.status, allowed.status]).toEqual([2, 0]);
    // Allowed is not checked: it is still said.
    for (const { notChecked, stderr } of [refused, allowed]) {
      expect(notChecked).toEqual([expect.objectContaining({ path: "module.pike", kind: "roxen" })]);
      expect(stderr).toContain("module.pike: not checked: Roxen");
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

/**
 * From the review of #396: programs that `pike` refuses, and that `check` once
 * called clean. Each is compared with what the oracle prints about the file.
 */
describe.skipIf(!pikeAvailable)("what pike refuses is never clean", () => {
  const pikeStatus = (root: string, path: string): number | null => spawnSync(PIKE_BINARY, ["-M", root, path], { cwd: root }).status;
  const messages = ({ files }: JsonReport): string => files.flatMap(({ diagnostics }) => diagnostics).map(({ severity, message }) => `${severity} ${message}`).join("\n");

  test("a byte order mark, and bytes that are not of the declared charset: Pike judges the bytes on disk", async () => {
    const root = tree({ "bad.json": "" });
    writeFileSync(join(root, "mark.pike"), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(CLEAN)]));
    writeFileSync(join(root, "bytes.pike"), Buffer.from('#charset utf-8\nint main() { string s = "\xe9"; return !s; }\n', "latin1"));
    // Two that Pike takes: characters without a charset, and with one.
    writeFileSync(join(root, "plain.pike"), 'int main() { return sizeof("é") - 2; }\n');
    writeFileSync(join(root, "latin.pike"), Buffer.from('#charset iso-8859-1\nint main() { return sizeof("\xe9") - 1; }\n', "latin1"));
    expect(["mark.pike", "bytes.pike", "plain.pike", "latin.pike"].map((path) => pikeStatus(root, path))).toEqual([1, 1, 0, 0]);
    const [mark, bytes, taken] = await Promise.all([report(["mark.pike"], root), report(["bytes.pike"], root), report(["plain.pike", "latin.pike"], root)]);
    expect([mark.status, bytes.status, taken.status]).toEqual([1, 1, 0]);
    expect(messages(mark)).toMatch(/^1 Illegal character .*\(0xbb\)/m);
    expect(messages(bytes)).toMatch(/^1 Error decoding .* using utf8/m);
    expect(taken.summary).toMatchObject({ checked: 2, error: 0 });
  }, 60_000);

  test("the status and the counts are of what was found, not of what the cap leaves", async () => {
    const hints = Array.from({ length: 1_010 }, (_, index) => `int f${index}(int unused) { return 1; }`).join("\n");
    const root = tree({ "a.pike": `${ERROR}int f() { return other_name; }\n`, "hints.pike": `${hints}\n`,
      "one.json": '{ "pike.languageServer.maxNumberOfProblems": 1 }' });
    expect(pikeStatus(root, "a.pike")).toBe(1);
    const [capped, many, text] = await Promise.all([
      report(["--settings", "one.json", "a.pike"], root), report(["hints.pike"], root), runCheck(["--trust", "hints.pike"], root),
    ]);
    expect({ status: capped.status, errors: capped.summary.error, hidden: capped.files[0].hidden }).toEqual({ status: 1, errors: 2, hidden: 2 });
    expect(messages(capped)).toContain("Showing first 0 of 2 problems");
    // The editor cuts hints at 1,000 without a word.
    expect({ hints: many.summary.hint, hidden: many.files[0].hidden }).toEqual({ hints: 1_010, hidden: 10 });
    expect(text.stdout).toContain("hints.pike: 10 more problems are not shown\n");
  }, 60_000);

  test("a line that names Roxen or RXML leaves its file unchecked", async () => {
    const root = tree({ "b.pike": 'int main() {\n  int n = "text"; RXML.bar(); return undefined_name;\n}\n' });
    expect(pikeStatus(root, "b.pike")).toBe(1);
    const [refused, allowed] = await Promise.all([report([], root), report(["--allow-roxen"], root)]);
    expect([refused.status, allowed.status]).toEqual([2, 0]);
    for (const { notChecked, summary, status } of [refused, allowed]) {
      expect(notChecked).toEqual([{ path: "b.pike", kind: "roxen-lines", lines: [2], isFailure: status === 2, reason: expect.stringContaining("Roxen") }]);
      expect(summary).toMatchObject({ files: 1, checked: 0, notChecked: 1 });
    }
  }, 60_000);

  test("so does an ordinary name of Roxen beside a Roxen module, also in an included file", async () => {
    const root = tree({ "m.pike": ROXEN, "sub/h.pike": 'int main() {\n  int n = "text"; query("x"); return capitalize("a");\n}\n',
      "sub/i.pike": '#include "i.h"\nint main() { return f(); }\n', "sub/i.h": "int f() {\n  return query();\n}\n" });
    const { status, notChecked } = await report(["--allow-roxen"], root);
    expect(status).toBe(0);
    expect(notChecked.map(({ path, kind, lines }) => ({ path, kind, lines }))).toEqual([
      { path: "m.pike", kind: "roxen", lines: undefined }, { path: "sub/h.pike", kind: "roxen-lines", lines: [2] }, { path: "sub/i.pike", kind: "roxen-lines", lines: [] },
    ]);
    expect(notChecked.at(-1)!.reason).toContain("i.h:2");
  }, 60_000);

  test("a #require that is not met is said, and fails only with --require-all", async () => {
    const root = tree({ "db.pike": "#require constant(Nope.nope)\nint main() {\n  return undefined_name;\n}\n", "met.pike": `#require constant(Stdio.File)\n${CLEAN}` });
    expect(["db.pike", "met.pike"].map((path) => pikeStatus(root, path))).toEqual([1, 0]);
    const [accepted, refused] = await Promise.all([report([], root), report(["--require-all"], root)]);
    expect([accepted.status, refused.status]).toEqual([0, 2]);
    expect(accepted.notChecked).toEqual([{ path: "db.pike", kind: "require", reason: expect.stringContaining("#require"), isFailure: false }]);
    expect(accepted.summary).toMatchObject({ files: 2, checked: 1, notChecked: 1 });
  }, 60_000);

  test("a pipe is not read: named it is an error, in a folder it is said", async () => {
    const root = tree({ "ok.pike": CLEAN });
    expect(spawnSync("mkfifo", [join(root, "fifo.pike"), join(root, "fifo.json")]).status).toBe(0);
    symlinkSync("nowhere.pike", join(root, "gone.pike"));
    symlinkSync(".", join(root, "circle"));
    symlinkSync("fifo.json", join(root, "other"));
    const [named, settings, folder, all] = await Promise.all([
      runCheck(["--trust", "fifo.pike"], root), runCheck(["--trust", "--settings", "fifo.json", "ok.pike"], root), report([], root), report(["--require-all"], root),
    ]);
    expect(pikeStatus(root, "fifo.pike")).toBe(1);
    for (const { status, stdout, stderr } of [named, settings]) {
      expect({ status, stdout }).toEqual({ status: 2, stdout: "" });
      expect(stderr).toContain("not a regular file");
    }
    expect([folder.status, all.status]).toEqual([0, 2]);
    expect(folder.notChecked.map(({ path, kind }) => `${path} ${kind}`)).toEqual(["circle link", "fifo.pike not-a-file", "gone.pike link"]);
  }, 60_000);

  test("a pipe that takes the place of a file is not waited for", async () => {
    const root = tree({});
    spawnSync("mkfifo", [join(root, "fifo.pike")]);
    const script = `import { readRegularFile } from "${REPOSITORY}/server/src/check/regularFile";
      console.log(await readRegularFile("${root}/fifo.pike", 100).then(() => "read", (error) => error.message)); process.exit(0);`;
    expect((await run(["timeout", "10", "bun", "-e", script], REPOSITORY)).stdout.trim()).toBe("not a regular file");
  }, 30_000);
});

/** What Pike would say with `#pragma strict_types` (ADR 0061), as the setting shows it in the editor. */
describe.skipIf(!pikeAvailable)("the strict types preview in check", () => {
  const INDEXES_MIXED = "mixed box;\nint open() { return box->lid; }\n";
  const START = "With strict_types: ";
  const settings = (level: string, more: Record<string, unknown> = {}): string =>
    JSON.stringify({ "pike.languageServer.strictTypesPreview": level, ...more });
  const previews = ({ files }: JsonReport): Diagnostic[] =>
    files.flatMap(({ diagnostics }) => diagnostics).filter(({ source }) => source === "pike strict_types preview");

  test("is marked in each format, and counts for --fail-on with its severity", async () => {
    const root = tree({ "a.pike": INDEXES_MIXED, "warning.json": settings("warning"), "hint.json": settings("hint") });
    const asked = async (level: string, ...args: string[]): Promise<number | null> =>
      (await runCheck(["--trust", "--settings", `${level}.json`, ...args], root)).status;
    const [off, json, text, sarif, ...statuses] = await Promise.all([
      report(["--fail-on", "hint"], root), report(["--settings", "warning.json"], root),
      runCheck(["--trust", "--settings", "warning.json"], root), runCheck(["--trust", "--settings", "warning.json", "--format", "sarif"], root),
      asked("warning"), asked("warning", "--fail-on", "warning"), asked("hint", "--fail-on", "warning"), asked("hint", "--fail-on", "hint"),
    ]);
    expect({ status: off.status, files: off.files.map(({ diagnostics }) => diagnostics) }).toEqual({ status: 0, files: [[]] });
    expect(statuses).toEqual([0, 1, 0, 1]);

    const found = previews(json);
    expect(found.length).toBeGreaterThan(0);
    expect(found.length).toBe(json.files[0].diagnostics.length);
    expect(json.summary).toMatchObject({ warning: found.length, checked: 1 });
    expect(json.files[0].hidden).toBeUndefined();
    const lines = text.stdout.trimEnd().split("\n").filter((line) => !line.startsWith(" "));
    expect(lines.length).toBe(found.length);
    for (const line of lines) expect(line).toMatch(/^a\.pike:2:\d+: warning: With strict_types: /);
    const results = (JSON.parse(sarif.stdout) as { runs: { results: { level: string; message: { text: string } }[] }[] }).runs[0].results;
    expect(results.map(({ level, message }) => [level, message.text.startsWith(START)])).toEqual(found.map(() => ["warning", true]));
  }, 60_000);

  test("compiles a file a second time only when it is on", async () => {
    const compiles = async (level: string | null): Promise<number> => {
      const root = tree({ "settings.json": level === null ? "{}" : settings(level) });
      const log = join(root, "log");
      writeFileSync(join(root, "a.pike"), `${INDEXES_MIXED}int f() { _Static_assert(Stdio.append_file("${log}", "x"), "x"); return 0; }\n`);
      expect((await runCheck(["--trust", "--settings", "settings.json"], root)).status).toBe(0);
      return readFileSync(log, "utf8").length;
    };
    const [standard, off, on] = await Promise.all([compiles(null), compiles("off"), compiles("warning")]);
    expect(off).toBe(standard);
    expect(on).toBeGreaterThan(off);
  }, 60_000);

  test("is found, counted and said to be hidden like the rest, and takes no room from an error", async () => {
    const opens = (count: number): string => ["mixed box;", ...Array.from({ length: count }, (_, i) => `int open_${i}() { return box->lid; }`), ""].join("\n");
    const root = tree({ "few.pike": opens(10), "many.pike": opens(1_500),
      "two.json": settings("warning", { "pike.languageServer.maxNumberOfProblems": 2 }), "warning.json": settings("warning") });
    const [all, two, many] = await Promise.all([
      report(["--settings", "warning.json", "few.pike"], root), report(["--settings", "two.json", "few.pike"], root), report(["--settings", "warning.json", "many.pike"], root),
    ]);
    const count = all.summary.warning;
    expect(count).toBeGreaterThan(9);
    expect({ warning: two.summary.warning, hidden: two.files[0].hidden }).toEqual({ warning: count, hidden: count - 1 });
    // An answer of Pike holds 900, and a notice for the others: that is a line of the preview too.
    expect({ warning: many.summary.warning, hidden: many.files[0].hidden }).toEqual({ warning: 901, hidden: 901 - 99 });
    expect(previews(many).map(({ message }) => message).filter((message) => /Pike has \d+ more messages than fit here/.test(String(message))).length).toBe(1);
  }, 60_000);

  test("that there was no time for is said, with status 2", async () => {
    const root = tree({ "slow.pike": `${INDEXES_MIXED}int f() { _Static_assert((sleep(1.2), 1), "x"); return 0; }\n`,
      "on.json": settings("warning", { "pike.languageServer.worker.requestTimeoutMs": 2_000 }),
      "off.json": settings("off", { "pike.languageServer.worker.requestTimeoutMs": 2_000 }) });
    const [on, off] = await Promise.all([report(["--settings", "on.json"], root), report(["--settings", "off.json"], root)]);
    expect([on.status, off.status]).toEqual([2, 0]);
    expect(on.notChecked).toEqual([{ path: "slow.pike", kind: "failed", reason: expect.stringContaining("strict types preview"), isFailure: true }]);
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
      const session = CheckSession.create({ folders: ["${root}"], settings, isTrusted: true, shows: {} });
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
    expect(big.notChecked).toEqual([expect.objectContaining({ path: "big.pike", kind: "too-large", reason: expect.stringContaining("over the limit of 1024") })]);
  }, 60_000);

  test("folders give programs and modules, without dot folders, links and ignored paths", async () => {
    const root = tree({ "sub/a.pike": CLEAN, "sub/b.pmod": "constant one = 1;\n", "sub/notes.txt": "", ".hidden/c.pike": ERROR, "vendor/d.pike": ERROR,
      "settings.json": '{ "pike.languageServer.indexing.ignoreGlobs": ["vendor"], "editor.tabSize": 2, "[pike]": {} }' });
    symlinkSync(join(root, "sub"), join(root, "again"));
    const [folder, named] = await Promise.all([
      report(["--settings", "settings.json"], root), report(["--settings", "settings.json", "vendor/d.pike"], root),
    ]);
    expect(folder.files.map(({ path }) => path)).toEqual(["sub/a.pike", "sub/b.pmod"]);
    expect(folder.notChecked).toEqual([{ path: "again", kind: "link", reason: "a symbolic link, which is not followed", isFailure: false }]);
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

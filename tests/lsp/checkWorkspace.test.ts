/**
 * "Check workspace": the problems of files that nobody has open (G9, ADR 0065).
 *
 * What `pike` 8.0.1116 and 8.0.1956 say about BASE and SUB: nothing. With
 * OTHER_BASE in place of BASE, about SUB: `sub.pike:3:Too few arguments to size
 * (got 1).` Method: a real server and its real second process, on small
 * projects; the client lists what it was pushed, as an editor does. The corpus
 * is held against `check`, which is the same engine without the server around
 * it, so nothing may be lost on the way. Limits are tried in-process, where they
 * can be made small.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileChangeType, type ClientCapabilities, type Diagnostic, type DiagnosticSeverity, type DocumentDiagnosticReport } from "vscode-languageserver-protocol";
import { CancellationToken } from "vscode-languageserver/node";
import { DEFAULT_SETTINGS } from "../../server/src/settings";
import { startJob, type JobEnd } from "../../server/src/workspaceCheck/jobProcess";
import { ProblemList, PROBLEMS_MAX } from "../../server/src/workspaceCheck/problemList";
import type { CheckAnswer } from "../../server/src/workspaceCheck/summary";
import { WorkspaceCheck, type WorkspaceCheckLimits } from "../../server/src/workspaceCheck/workspaceCheck";
import { pathToUri } from "../../server/src/util/uri";
import { everyCapability } from "../helpers/clientCapabilities";
import { DEPENDENCY_CASES, type DependencyCase } from "../helpers/dependencyCases";
import { pikeAvailable } from "../helpers/pikeAvailable";
import { REPOSITORY, runCheck, type JsonReport } from "../helpers/runCheck";
import { poll, startStdioServer, type StdioServer } from "../helpers/stdioClient";
import { createTestServer } from "./helpers";

const CORPUS = join(REPOSITORY, "corpus", "files");
const TEST_MS_MAX = 60_000;

const BASE = "int size(string name) { return sizeof(name); }\n";
const OTHER_BASE = "int size(string name, int unit) { return sizeof(name) * unit; }\n";
const SUB = 'inherit "base.pike";\nint twice(string name) {\n  return 2 * size(name);\n}\n';
const PROJECT = { "base.pike": OTHER_BASE, "sub.pike": SUB };
const FOUND = [{ code: "too-few-arguments", line: 2 }];
/**
 * A check of these has the mistake of a.pike, and stays at b.pike for as long
 * as the test wants: Pike runs `create` of z.pmod to compile it. So what is
 * stopped there is never finished before, however fast the machine is.
 */
const ENDLESS = {
  "a.pike": "int main() { return nowhere; }\n",
  "b.pike": "int main() { return .z.value; }\n",
  "z.pmod": "int value; void create() { for (;;) sleep(1); }\n",
};
/** Longer than a check again takes to begin and to end. */
const NOTHING_COMES_MS = 2_500;

const running: StdioServer[] = [];
const folders: string[] = [];
afterEach(async () => {
  await Promise.all(running.splice(0).map((server) => server.stop()));
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function folder(files: Record<string, string>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "check-workspace-")));
  folders.push(root);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(root, name, ".."), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return root;
}

async function start(roots: string[], options: object = {}, capabilities: ClientCapabilities = everyCapability()): Promise<StdioServer> {
  const server = await startStdioServer({
    initialize: {
      workspaceFolders: roots.map((root) => ({ uri: pathToUri(root), name: root })), capabilities,
      initializationOptions: { diagnosticDebounceMs: 20, ...options },
    },
  });
  running.push(server);
  return server;
}

const check = ({ client }: StdioServer): Promise<CheckAnswer> =>
  client.sendRequest("workspace/executeCommand", { command: "pike.checkWorkspace" });
const notify = ({ client }: StdioServer, method: string, params: object): void => { void client.sendNotification(method, params); };
const onDisk = (server: StdioServer, path: string, type: FileChangeType): void =>
  notify(server, "workspace/didChangeWatchedFiles", { changes: [{ uri: pathToUri(path), type }] });

/** What the client has for the file, or undefined when it was sent nothing. */
function pushed(server: StdioServer, path: string): Diagnostic[] | undefined {
  return server.notifications.filter(({ method, params }) =>
    method === "textDocument/publishDiagnostics" && params.uri === pathToUri(path)).at(-1)?.params.diagnostics;
}
const brief = (diagnostics: Diagnostic[] | undefined): object[] | undefined =>
  diagnostics?.map(({ code, range }) => ({ code, line: range.start.line }));
const becomes = (server: StdioServer, path: string, wanted: object[]): Promise<true> =>
  poll(() => Bun.deepEquals(brief(pushed(server, path)), wanted) || null);
const checksAgain = ({ notifications }: Pick<StdioServer, "notifications">): number =>
  notifications.filter(({ method, params }) => method === "pike/log" && /\[check\] \d+ files again/.test(params.lines[0])).length;
const messages = ({ notifications }: StdioServer): string[] =>
  notifications.filter(({ method }) => method === "window/showMessage").map(({ params }) => params.message);

describe.skipIf(!pikeAvailable)("check workspace", () => {
  test("reports a broken subclass that nobody has open, and takes it back when the base is saved right", async () => {
    const root = folder(PROJECT);
    const [base, sub] = [join(root, "base.pike"), join(root, "sub.pike")];
    const server = await start([root]);
    server.open(pathToUri(base), OTHER_BASE);
    await poll(() => pushed(server, base) ?? null);
    await Bun.sleep(500);
    expect(pushed(server, sub)).toBeUndefined();

    const { text, isComplete } = await check(server);
    expect(text).toBe("Checked 2 Pike files: 1 error.");
    expect(isComplete).toBe(true);
    expect(messages(server)).toEqual([text]);
    expect(brief(pushed(server, sub))).toEqual(FOUND);

    writeFileSync(base, BASE);
    notify(server, "textDocument/didChange", { textDocument: { uri: pathToUri(base), version: 2 }, contentChanges: [{ text: BASE }] });
    notify(server, "textDocument/didSave", { textDocument: { uri: pathToUri(base) } });
    await becomes(server, sub, []);
  }, TEST_MS_MAX);

  test("in the other folder of the workspace, and until that folder is closed", async () => {
    const library = folder({ "Sizes.pmod/base.pike": OTHER_BASE });
    // pike -M <library>: sub.pike:3:Too few arguments to size (got 1).
    const project = folder({ "sub.pike": SUB.replace('"base.pike"', "Sizes.base") });
    const sub = join(project, "sub.pike");
    const server = await start([library, project]);
    await check(server);
    expect(brief(pushed(server, sub))).toEqual(FOUND);

    writeFileSync(join(library, "Sizes.pmod/base.pike"), BASE);
    onDisk(server, join(library, "Sizes.pmod/base.pike"), FileChangeType.Changed);
    await becomes(server, sub, []);

    writeFileSync(join(library, "Sizes.pmod/base.pike"), OTHER_BASE);
    await check(server);
    expect(brief(pushed(server, sub))).toEqual(FOUND);
    const before = checksAgain(server);
    notify(server, "workspace/didChangeWorkspaceFolders", { event: { added: [], removed: [{ uri: pathToUri(project), name: "project" }] } });
    await becomes(server, sub, []);
    const [gone] = server.notifications.filter(({ method, params }) => method === "textDocument/publishDiagnostics" && params.uri === pathToUri(sub)).slice(-1);
    expect(checksAgain({ notifications: server.notifications.slice(0, server.notifications.indexOf(gone)) }), "it goes at once, not after a check").toBe(before);
  }, TEST_MS_MAX);

  test("an error that comes from a module used by its name goes when the module is saved right", async () => {
    const root = folder({ "Util.pmod": "int h() { return 1; }\n", "x.pike": "int u() { return Util.g(); }\n", "y.pike": 'inherit "x";\n' });
    const [util, x, y] = ["Util.pmod", "x.pike", "y.pike"].map((name) => join(root, name));
    const server = await start([root]);
    await check(server);
    // pike: x.pike:1:Index 'g' not present in module Util.
    expect([x, y].map((path) => pushed(server, path)?.length)).toEqual([1, 1]);
    const right = "int g() { return 1; }\nint h() { return 1; }\n";
    server.open(pathToUri(util), "int h() { return 1; }\n");
    writeFileSync(util, right);
    notify(server, "textDocument/didChange", { textDocument: { uri: pathToUri(util), version: 2 }, contentChanges: [{ text: right }] });
    notify(server, "textDocument/didSave", { textDocument: { uri: pathToUri(util) } });
    await becomes(server, x, []);
    await becomes(server, y, []);
  }, TEST_MS_MAX);

  test("whatever way a file depends on the one that is fixed", async () => {
    const isStillListed = async ({ files, fix }: DependencyCase): Promise<boolean> => {
      const root = folder({ ...files, "other.pike": "" });
      const [x, other] = [join(root, "x.pike"), join(root, "other.pike")];
      const server = await start([root]);
      await check(server);
      expect(pushed(server, x)?.length).toBeGreaterThan(0);
      for (const [name, text] of Object.entries(fix)) {
        writeFileSync(join(root, name), text);
        if (/\.txt$/.test(name)) onDisk(server, other, FileChangeType.Changed);
        else onDisk(server, join(root, name), name in files ? FileChangeType.Changed : FileChangeType.Created);
      }
      const isGone = await becomes(server, x, []).catch(() => false);
      await running.splice(running.indexOf(server), 1)[0].stop();
      return !isGone;
    };
    const waiting = Object.entries(DEPENDENCY_CASES);
    const stale: string[] = [];
    // Bounded: each turn takes one case off the list.
    const work = async (): Promise<void> => {
      for (let next = waiting.shift(); next; next = waiting.shift()) if (await isStillListed(next[1])) stale.push(next[0]);
    };
    await Promise.all([work(), work(), work(), work()]);
    expect(stale).toEqual([]);
  }, 2 * TEST_MS_MAX);

  test.each(["file://server/share/x.pike", "file:///tmp/a%2Fb.pike"])("is not held up by an open document that is no file here: %s", async (uri) => {
    const root = folder(PROJECT);
    const sub = join(root, "sub.pike");
    const server = await start([root]);
    server.open(uri, "int main() { return nowhere; }\n");
    expect((await check(server)).text).toBe("Checked 2 Pike files: 1 error.");
    expect(brief(pushed(server, sub))).toEqual(FOUND);
    writeFileSync(join(root, "base.pike"), BASE);
    notify(server, "textDocument/didSave", { textDocument: { uri } });
    await becomes(server, sub, []);
    notify(server, "textDocument/didClose", { textDocument: { uri } });
    expect((await check(server)).text).toBe("Checked 2 Pike files: no problems.");
  }, TEST_MS_MAX);

  test("a file through others that it depends on, however far", async () => {
    // Farther than the five files an editor follows by default, and checked first.
    const chain = Object.fromEntries(Array.from({ length: 9 }, (_, at) =>
      [`link${at}.pike`, `inherit "${at === 0 ? "base" : `link${at - 1}`}.pike";\n`]));
    const root = folder({ ...chain, "base.pike": OTHER_BASE, "a.pike": SUB.replace("base", "link8") });
    const server = await start([root]);
    await check(server);
    expect(brief(pushed(server, join(root, "a.pike")))).toEqual(FOUND);
    writeFileSync(join(root, "base.pike"), BASE);
    onDisk(server, join(root, "base.pike"), FileChangeType.Changed);
    await becomes(server, join(root, "a.pike"), []);
  }, TEST_MS_MAX);

  test.each([["pulls", true], ["is only pushed to", false]])("an opened file has its live problems, once, and the others again when it is closed: a client that %s", async (_, pulls) => {
    const root = folder(PROJECT);
    const sub = join(root, "sub.pike");
    const all = everyCapability();
    const server = await start([root], {}, pulls ? all : { ...all, textDocument: { ...all.textDocument, diagnostic: undefined } });
    await check(server);
    expect(brief(pushed(server, sub))).toEqual(FOUND);

    server.open(pathToUri(sub), "int main() { return (; }\n");
    if (pulls) {
      const report = await server.client.sendRequest<DocumentDiagnosticReport>("textDocument/diagnostic", { textDocument: { uri: pathToUri(sub) } });
      expect(report.kind === "full" && brief(report.items)).toEqual([{ code: "syntax-error", line: 0 }]);
      expect(pushed(server, sub)).toEqual([]);
    } else {
      // Who has not announced that it pulls gets the finished answer: nothing is on its way then.
      await server.client.sendRequest("textDocument/diagnostic", { textDocument: { uri: pathToUri(sub) } });
      expect(pushed(server, sub)?.some(({ code }) => code === "syntax-error")).toBe(true);
    }
    const live = pushed(server, sub);
    // A check meanwhile is about the text on disk, and stays out of the way.
    await check(server);
    expect(pushed(server, sub)).toEqual(live);
    notify(server, "textDocument/didClose", { textDocument: { uri: pathToUri(sub) } });
    await becomes(server, sub, FOUND);
  }, TEST_MS_MAX);

  test("nothing is left of a file that is deleted, or that the user's settings leave out", async () => {
    const root = folder({ ...PROJECT, "old/base.pike": OTHER_BASE, "old/sub.pike": SUB });
    const [sub, old] = [join(root, "sub.pike"), join(root, "old", "sub.pike")];
    const server = await start([root]);
    await check(server);
    expect([sub, old].map((path) => brief(pushed(server, path)))).toEqual([FOUND, FOUND]);
    rmSync(sub);
    onDisk(server, sub, FileChangeType.Deleted);
    await becomes(server, sub, []);
    expect(brief(pushed(server, old))).toEqual(FOUND);
    notify(server, "workspace/didChangeConfiguration", { settings: { pike: { languageServer: { indexing: { ignoreGlobs: ["old/**"] } } } } });
    await becomes(server, old, []);
  }, TEST_MS_MAX);

  test("follows a module that appears, and a severity that is switched off", async () => {
    const root = folder({ "uses.pike": "int main() { return .Late.value(); }\n", "sub.pike": SUB, "base.pike": OTHER_BASE });
    const [uses, sub] = [join(root, "uses.pike"), join(root, "sub.pike")];
    const server = await start([root]);
    await check(server);
    // pike: uses.pike:1:Index 'Late' not present in module '.'.
    expect(pushed(server, uses)?.length).toBeGreaterThan(0);
    writeFileSync(join(root, "Late.pmod"), "int value() { return 1; }\n");
    onDisk(server, join(root, "Late.pmod"), FileChangeType.Created);
    await becomes(server, uses, []);
    expect(brief(pushed(server, sub))).toEqual(FOUND);
    notify(server, "workspace/didChangeConfiguration", { settings: { pike: { languageServer: { diagnosticSeverity: { "too-few-arguments": "off" } } } } });
    await becomes(server, sub, []);
  }, TEST_MS_MAX);

  test("does not keep what it can no longer check, and says so", async () => {
    const root = folder(PROJECT);
    // Pike, until the file `gone` is there.
    const program = join(root, "pike.sh");
    writeFileSync(program, `#!/bin/sh\ntest -e "${root}/gone" && exit 1\nexec pike "$@"\n`, { mode: 0o755 });
    const sub = join(root, "sub.pike");
    const server = await start([root], { pikeBinaryPath: program });
    await check(server);
    expect(brief(pushed(server, sub))).toEqual(FOUND);
    writeFileSync(join(root, "gone"), "");
    onDisk(server, join(root, "base.pike"), FileChangeType.Changed);
    await becomes(server, sub, []);
    await poll(() => messages(server).find((text) => text.startsWith("1 Pike file with problems could not be checked again after a change: what Pike had found there is not listed any more.")));
  }, TEST_MS_MAX);

  test("says so too when only what needs no Pike is left of a file's problems", async () => {
    // That `count` is not used is found by the server itself. Dep.pmod then ends each Pike that compiles x.pike.
    const root = folder({ "x.pike": "int u(int count) { return 1; }\nint v() { return Dep.g(); }\n", "Dep.pmod": "int h() { return 1; }\n" });
    const x = join(root, "x.pike");
    const server = await start([root]);
    await check(server);
    expect(pushed(server, x)?.map(({ severity }) => severity).sort()).toEqual([1, 4]);
    writeFileSync(join(root, "Dep.pmod"), "void create() { _exit(1); }\n");
    onDisk(server, join(root, "Dep.pmod"), FileChangeType.Changed);
    await poll(() => messages(server).find((text) => text.startsWith("1 Pike file with problems could not be checked again")));
    expect(pushed(server, x)?.map(({ code }) => code).sort()).toEqual(["file-not-compiled", "unused-parameter"]);
    // Nothing more is lost by the next change, so nothing more is said.
    onDisk(server, join(root, "Dep.pmod"), FileChangeType.Changed);
    await poll(() => checksAgain(server) === 2 || null);
    // All that was sent before this answer has arrived.
    await server.client.sendRequest("workspace/executeCommand", { command: "pike.serverStatus" });
    expect(messages(server).filter((text) => text.includes("could not be checked again")).length).toBe(1);
  }, TEST_MS_MAX);

  test("a file closed with a text that was never saved has the problems of the one that was", async () => {
    const root = folder({ "a.pike": "int main() { return 0; }\n" });
    const path = join(root, "a.pike");
    const server = await start([root]);
    await check(server);
    server.open(pathToUri(path), "int main() { return (; }\n");
    await becomes(server, path, [{ code: "syntax-error", line: 0 }]);
    notify(server, "textDocument/didClose", { textDocument: { uri: pathToUri(path) } });
    await becomes(server, path, []);
    await Bun.sleep(NOTHING_COMES_MS);
    expect(pushed(server, path)).toEqual([]);
  }, TEST_MS_MAX);

  test("finds what `check` finds in the corpus, all of it", async () => {
    const [{ stdout }, server] = await Promise.all([runCheck(["--trust", "--format", "json"], CORPUS), start([CORPUS])]);
    const report = JSON.parse(stdout) as JsonReport;
    const answer = await check(server);
    const { files, checked, ...ofCheck } = report.summary;
    expect(answer).toMatchObject({ files, checked });
    expect(answer.notChecked.length).toBe(ofCheck.notChecked);
    expect(answer.problems as object).toEqual({ error: ofCheck.error, warning: ofCheck.warning, information: ofCheck.information, hint: ofCheck.hint });
    const different = report.files.filter(({ path, diagnostics }) =>
      !Bun.deepEquals(pushed(server, join(CORPUS, path)) ?? [], diagnostics)).map(({ path }) => path);
    expect(different).toEqual([]);
    expect(report.files.filter(({ diagnostics }) => diagnostics.length > 0).length).toBeGreaterThan(40);
  }, TEST_MS_MAX);

  test("shows how far it is, can be cancelled, and then says how far it came", async () => {
    const root = folder(ENDLESS);
    const server = await start([root]);
    const shown: { kind: string; message?: string; cancellable?: boolean; percentage?: number }[] = [];
    let second: Promise<CheckAnswer> | undefined;
    server.client.onUnhandledProgress(({ token, value }) => {
      shown.push(value as never);
      if (shown.length !== 2) return;
      second = check(server);
      void second.then(() => notify(server, "window/workDoneProgress/cancel", { token }));
    });
    const { text, isComplete } = await check(server);
    expect((await second)?.text).toBe("The workspace is being checked already.");
    expect(shown[0]).toMatchObject({ kind: "begin", cancellable: true });
    expect(shown[1]).toMatchObject({ kind: "report", message: "1 of 3 files", percentage: 33 });
    expect(shown[2]).toMatchObject({ kind: "end" });
    expect(isComplete).toBe(false);
    expect(text).toBe("Checked 1 of 3 Pike files: 1 error. Cancelled. 2 Pike files not looked at.");
    // What was found stays.
    expect(pushed(server, join(root, "a.pike"))?.length).toBe(1);
  }, TEST_MS_MAX);

  test("says so when Pike does not start, and reports nothing", async () => {
    const server = await start([folder(PROJECT)], { pikeBinaryPath: "/nowhere/pike" });
    const { text, isComplete } = await check(server);
    expect(text).toStartWith("Checked 0 of 2 Pike files: no problems in what was looked at. It ended early: Pike does not start (/nowhere/pike)");
    expect(isComplete).toBe(false);
  }, TEST_MS_MAX);

  // It finds the process of its own server through /proc.
  test.skipIf(process.platform !== "linux")("does not outlive a server that is killed", async () => {
    const root = folder(ENDLESS);
    const alone = Bun.spawn(["bun", "-e", `
      const { startStdioServer } = await import(${JSON.stringify(join(REPOSITORY, "tests/helpers/stdioClient.ts"))});
      const server = await startStdioServer({ initialize: { rootUri: ${JSON.stringify(pathToUri(root))} } });
      server.client.sendRequest("workspace/executeCommand", { command: "pike.checkWorkspace" }).catch(() => {});
      await server.message(({ method }) => method === "textDocument/publishDiagnostics", ${TEST_MS_MAX});
      console.log("checking");
      await new Promise(() => {});
    `], { cwd: root, env: process.env, stdout: "pipe", stderr: "ignore" });
    // In that folder run only this server, its two Pikes and the process that checks.
    const checking = (): number => Bun.spawnSync(["pgrep", "-f", "main.ts check-workspace"]).stdout.toString().split("\n")
      .filter((pid) => { try { return pid !== "" && readlinkSync(`/proc/${pid}/cwd`) === root; } catch { return false; } }).length;
    await alone.stdout.getReader().read();
    expect(checking()).toBe(1);
    alone.kill("SIGKILL");
    await poll(() => checking() === 0 || null);
  }, TEST_MS_MAX);
});

describe.skipIf(!pikeAvailable)("a limit is said", () => {
  async function checkWithin(files: Record<string, string>, limits: Partial<WorkspaceCheckLimits>, isLateAfterFirst = false): Promise<CheckAnswer> {
    const server = await createTestServer({ rootUri: pathToUri(folder(files)) });
    const { context } = server.server;
    let endTime = (): void => {};
    context.workspaceCheck = new WorkspaceCheck(() => context, { filesMax: 100, timeMs: 60_000, ...limits }, isLateAfterFirst
      ? (end) => { endTime = end; return setTimeout(() => {}, 0); }
      : setTimeout);
    server.client.onNotification("textDocument/publishDiagnostics", () => endTime());
    try {
      return await context.workspaceCheck.check(CancellationToken.None) as CheckAnswer;
    } finally {
      await server.teardown();
    }
  }

  test("too many files: nothing is checked", async () => {
    const { text, isComplete, checked } = await checkWithin(PROJECT, { filesMax: 1 });
    expect(text).toBe("The workspace was not checked: it has more Pike files than one check takes, which is 1. Leave folders out with pike.languageServer.indexing.ignoreGlobs, or open a smaller folder.");
    expect([isComplete, checked]).toEqual([false, 0]);
  }, TEST_MS_MAX);

  test("too late: the rest is counted", async () => {
    const { text, isComplete, checked } = await checkWithin(ENDLESS, {}, true);
    expect(text).toBe("Checked 1 of 3 Pike files: 1 error. Stopped after 1 minutes, the limit. 2 Pike files not looked at.");
    expect([isComplete, checked]).toEqual([false, 1]);
  }, TEST_MS_MAX);

  test("Roxen code, which Pike cannot compile, is not a clean file", async () => {
    const root = folder({ "module.pike": '#include <module.h>\ninherit "module";\n\nconstant module_name = "x";\n' });
    const server = await start([root]);
    const { text, isComplete, notChecked } = await check(server);
    expect(text).toContain("Not looked at in full: Roxen code, which Pike cannot compile outside a running Roxen: 1. The log names them.");
    expect(isComplete).toBe(false);
    expect(notChecked).toMatchObject([{ path: join(root, "module.pike"), kind: "roxen" }]);
    await server.message(({ method, params }) => method === "window/logMessage" && /not looked at in full:\n {2}module\.pike: Roxen/.test(params.message));
  }, TEST_MS_MAX);
});

test("without trust it checks the syntax, and says so", async () => {
  const root = folder({ ...PROJECT, "typo.pike": "int main() { return (; }\n" });
  const server = await start([root], { trust: "syntaxOnly" });
  const { text, isComplete } = await check(server);
  expect(text).toBe("Checked 3 Pike files: 1 error. Only the syntax was looked at: Pike is not started, because the workspace is not trusted.");
  expect(isComplete).toBe(false);
  expect(brief(pushed(server, join(root, "typo.pike")))).toEqual([{ code: "syntax-error", line: 0 }]);
  expect(pushed(server, join(root, "sub.pike"))).toBeUndefined();
}, TEST_MS_MAX);

test("a workspace without Pike files, and none at all", async () => {
  for (const roots of [[folder({ "readme.txt": "" })], []]) {
    expect((await check(await start(roots, { trust: "syntaxOnly" }))).text).toContain("There are no Pike files in the workspace.");
  }
}, TEST_MS_MAX);

describe("the process that checks", () => {
  const end = (script: string, silenceMsMore = TEST_MS_MAX): Promise<JobEnd> => startJob(
    { folders: [], filesMax: 1, settings: { ...DEFAULT_SETTINGS, workerRequestTimeoutMs: 1 }, isTrusted: false, shows: {} },
    () => {}, { program: ["bun", "-e", script], silenceMsMore }).ended;

  test("that breaks says why", async () => {
    expect(await end("console.error('out of paper'); process.exit(3)")).toEqual({ kind: "cannot", reason: "its process ended (3) out of paper" });
    expect(await end("console.log('no answer'); setInterval(() => {}, 1000)")).toEqual({ kind: "cannot", reason: "its process wrote something else than an answer: no answer" });
  }, TEST_MS_MAX);
  // Only root may lower a nice value: an editor started with nice 10 has a server that cannot go back to 5.
  test.skipIf(process.platform === "win32")("starts below a server that is itself behind others", async () => {
    const job = { folders: [folder({ "readme.txt": "" })], filesMax: 1, settings: { ...DEFAULT_SETTINGS, workerNiceValue: 5 }, isTrusted: false, shows: {} };
    const program = ["nice", "-n", "10", process.execPath, join(REPOSITORY, "server", "src", "main.ts")];
    expect(await startJob(job, () => {}, { program }).ended).toEqual({ kind: "done" });
  }, TEST_MS_MAX);
  test("that hangs is ended", async () => {
    expect(await end("process.stdin.on('end', () => {}); setInterval(() => {}, 1000)", 1_000)).toMatchObject({ kind: "cannot", reason: expect.stringContaining("no sign of life for 1.003 s") });
  }, TEST_MS_MAX);
});

test("the list of problems is no longer than its limit, and lets go of what it drops", () => {
  const list = new ProblemList();
  const file = (count: number): Parameters<ProblemList["set"]>[1] => ({
    path: "/a", uri: "file:///a", diagnostics: Array.from({ length: count }, () => ({ message: "", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } } })),
  });
  expect(list.set("/a", file(PROBLEMS_MAX))).toBe(true);
  expect(list.set("/b", file(1))).toBe(false);
  expect(list.set("/a", file(1))).toBe(true);
  expect(list.set("/b", file(PROBLEMS_MAX - 1))).toBe(true);
  list.delete("/b");
  expect(list.set("/b", file(1))).toBe(true);
});

test("files with errors are checked again before those with hints", () => {
  const list = new ProblemList();
  const range = { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } };
  // The numbers of LSP: 1 is an error, 4 a hint. Without one it is an error.
  for (const [path, severities] of Object.entries({ "/hint": [4], "/warning": [4, 2], "/error": [4, 1], "/none": [undefined] })) {
    list.set(path, { path, uri: `file://${path}`, diagnostics: severities.map((severity) => ({ message: "", range, severity: severity as DiagnosticSeverity })) });
  }
  expect(list.worstFirst().map(([path]) => path)).toEqual(["/error", "/none", "/warning", "/hint"]);
});

/**
 * With `trust: "syntaxOnly"` the server never starts Pike.
 *
 * Compiling Pike runs code from the workspace. Pike 8.0.1116 is the oracle:
 * compiling the two files below, without calling anything in them, writes both
 * marker files. The first evaluates a call in a compile-time assertion, the
 * second instantiates a sibling module, whose variable initialiser runs.
 *
 * Method: a real server process opens both files. It is given a wrapper as its
 * Pike binary, which logs every start before running Pike, so detection
 * (`--show-paths`, `--version`) and the worker are counted alike. The first
 * test is the control: with the default trust both markers must appear, or the
 * zeros below it would prove nothing.
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  createMessageConnection, StreamMessageReader, StreamMessageWriter, type MessageConnection,
} from "vscode-jsonrpc/node";
import { PIKE_BINARY, pikeAvailable } from "../helpers/pikeAvailable";

const ROOT = resolve(import.meta.dir, "..", "..");
/** PIKE_LSP_SERVER points the same measurement at a built server/dist/server.mjs. */
const SERVER = process.env.PIKE_LSP_SERVER
  ? ["node", process.env.PIKE_LSP_SERVER]
  : ["bun", join(ROOT, "server", "src", "main.ts")];
const TIMEOUT_MS = 30_000;

const workspace = mkdtempSync(join(tmpdir(), "pike-trust-"));
const pikeStartsLog = join(workspace, "pike-starts.log");
const pikeWrapper = join(workspace, "pike-wrapper");
/** Per session: what a session leaves here is part of the evidence. */
const cacheHome = join(workspace, "cache-home");
const markers = [join(workspace, "MARKER_assertion"), join(workspace, "MARKER_module")];

const ASSERTION_SRC = `int helper(int count) {
  _Static_assert(Stdio.write_file("${markers[0]}", "x"), "x");
  mixed total = count;
  return total;
}
int main() { return helper(1); }
`;
const MODULE_SRC = "int main() { return .sibling.VALUE; }\n";
const SIBLING_SRC = `int marker = Stdio.write_file("${markers[1]}", "x");\nconstant VALUE = 1;\n`;

const assertionPath = join(workspace, "assertion.pike");
const modulePath = join(workspace, "module.pike");
const assertionUri = pathToFileURL(assertionPath).href;
const moduleUri = pathToFileURL(modulePath).href;

beforeAll(() => {
  writeFileSync(assertionPath, ASSERTION_SRC);
  writeFileSync(modulePath, MODULE_SRC);
  writeFileSync(join(workspace, "sibling.pmod"), SIBLING_SRC);
  writeFileSync(pikeWrapper, `#!/bin/sh\necho "$*" >> "${pikeStartsLog}"\nexec "${PIKE_BINARY}" "$@"\n`);
  chmodSync(pikeWrapper, 0o755);
});

afterAll(() => {
  rmSync(workspace, { recursive: true, force: true });
});

function markerCount(): number {
  return markers.filter((marker) => existsSync(marker)).length;
}

function pikeStarts(): string[] {
  if (!existsSync(pikeStartsLog)) return [];
  return readFileSync(pikeStartsLog, "utf8").trim().split("\n");
}

/** Both numbers at once, so a failure prints both. */
function evidence() {
  return { markers: markerCount(), pikeStarts: pikeStarts() };
}
const NOTHING_RAN = { markers: 0, pikeStarts: [] };

function resetEvidence(): void {
  for (const file of [...markers, pikeStartsLog, cacheHome]) rmSync(file, { force: true, recursive: true });
}

async function waitUntil(done: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + TIMEOUT_MS;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((wake) => setTimeout(wake, 25));
  }
}

interface Session {
  connection: MessageConnection;
  /** Diagnostics published per file. */
  published: Map<string, number>;
  log: string[];
  popups: string[];
}

/** Run `use` in a fresh server process that has both files open. */
async function withServer(options: Record<string, unknown>, use: (session: Session) => Promise<void>): Promise<void> {
  resetEvidence();
  const [command, ...args] = SERVER;
  // `env` by name: bun gives children the environment it was launched with (#202).
  const env = { ...process.env, XDG_CACHE_HOME: cacheHome };
  const server: ChildProcess = spawn(command, [...args, "--stdio"], { stdio: ["pipe", "pipe", "ignore"], env });
  const connection = createMessageConnection(
    new StreamMessageReader(server.stdout!), new StreamMessageWriter(server.stdin!),
  );
  const session: Session = { connection, published: new Map(), log: [], popups: [] };
  connection.onNotification("textDocument/publishDiagnostics", (p: { uri: string }) => {
    session.published.set(p.uri, (session.published.get(p.uri) ?? 0) + 1);
  });
  connection.onNotification("pike/log", (p: { lines: string[] }) => { session.log.push(...p.lines); });
  connection.onNotification("window/logMessage", (p: { message: string }) => { session.log.push(p.message); });
  connection.onNotification("window/showMessage", (p: { message: string }) => { session.popups.push(p.message); });
  connection.onRequest("window/showMessageRequest", (p: { message: string }) => { session.popups.push(p.message); return null; });
  connection.listen();
  const exited = new Promise((done) => server.once("exit", done));
  try {
    await connection.sendRequest("initialize", {
      processId: process.pid,
      rootUri: pathToFileURL(workspace).href,
      capabilities: {},
      initializationOptions: { pikeBinaryPath: pikeWrapper, diagnosticDebounceMs: 1, ...options },
    });
    await connection.sendNotification("initialized", {});
    for (const [uri, text] of [[assertionUri, ASSERTION_SRC], [moduleUri, MODULE_SRC]]) {
      await connection.sendNotification("textDocument/didOpen", { textDocument: { uri, languageId: "pike", version: 1, text } });
    }
    // The parse result is published first, then again once compiling is over or
    // was refused. Looking before that would find no marker whatever ran.
    await waitUntil(
      () => [assertionUri, moduleUri].every((uri) => (session.published.get(uri) ?? 0) >= 2),
      "the compile attempt for both files",
    );
    await use(session);
    await connection.sendRequest("shutdown");
    await connection.sendNotification("exit");
    await exited;
  } finally {
    connection.dispose();
    server.kill("SIGKILL");
  }
}

function at(line: number, character: number) {
  return { textDocument: { uri: assertionUri }, position: { line, character } };
}

describe("trust gate", () => {
  test.skipIf(!pikeAvailable)("oracle: compiling the two files writes both markers", () => {
    resetEvidence();
    for (const file of [assertionPath, modulePath]) {
      const run = spawnSync(PIKE_BINARY, ["-e", `compile_file("${file}");`], { encoding: "utf8" });
      expect(run.stderr).toBe("");
    }
    expect(markerCount()).toBe(2);
  });

  test.skipIf(!pikeAvailable)("control: by default, opening the files runs their code", async () => {
    await withServer({}, async () => {
      await waitUntil(() => markerCount() === 2, "both markers");
      expect(pikeStarts().length).toBeGreaterThan(0);
    });
    expect(existsSync(join(cacheHome, "pike-lsp"))).toBe(true);
  }, TIMEOUT_MS * 2);

  test("syntaxOnly: no Pike process, no marker, and tree-sitter still answers", async () => {
    await withServer({ trust: "syntaxOnly" }, async ({ connection, log, popups }) => {
      const symbols = await connection.sendRequest("textDocument/documentSymbol", { textDocument: { uri: assertionUri } }) as Array<{ name: string }>;
      expect(symbols.map((symbol) => symbol.name)).toEqual(["helper", "main"]);

      // `helper(1)` in main, to its declaration on the first line.
      const target = await connection.sendRequest("textDocument/definition", at(5, 22));
      expect([target].flat()).toMatchObject([{ uri: assertionUri, range: { start: { line: 0 } } }]);

      const completion = await connection.sendRequest("textDocument/completion", at(3, 9)) as { items: Array<{ label: string }> };
      expect(completion.items.map((item) => item.label)).toContain("total");

      // These ask the worker for a type, a module and AutoDoc when it is there.
      expect(await connection.sendRequest("textDocument/hover", at(3, 11))).not.toBeNull();
      await connection.sendRequest("textDocument/hover", at(1, 20));
      await connection.sendNotification("textDocument/didSave", { textDocument: { uri: assertionUri } });
      await connection.sendRequest("textDocument/documentSymbol", { textDocument: { uri: assertionUri } });

      expect(evidence()).toEqual(NOTHING_RAN);
      expect(popups).toEqual([]);
      expect(log.filter((line) => line.includes("compiler-backed features are off"))).toHaveLength(1);
      expect(log.filter((line) => /error|failed/i.test(line))).toEqual([]);
    });
    expect(evidence()).toEqual(NOTHING_RAN);
  }, TIMEOUT_MS * 2);

  test("syntaxOnly: renaming a file updates the lines that name it, without Pike", async () => {
    await withServer({ trust: "syntaxOnly" }, async ({ connection, popups }) => {
      const uri = (file: string): string => pathToFileURL(join(workspace, file)).href;
      const edit = await connection.sendRequest("workspace/willRenameFiles", {
        files: [{ oldUri: uri("sibling.pmod"), newUri: uri("brother.pmod") }],
      }) as { changes: Record<string, Array<{ newText: string }>> };
      expect(edit.changes).toEqual({ [moduleUri]: [expect.objectContaining({ newText: "brother" })] });
      expect(evidence()).toEqual(NOTHING_RAN);
      expect(popups).toEqual([]);
    });
    expect(evidence()).toEqual(NOTHING_RAN);
  }, TIMEOUT_MS * 2);

  // Without `pike --show-paths`, and in VS Code without the workspace's module
  // paths, fewer files resolve. A trusted session that restored those
  // dependency edges missed references in files it had not opened.
  test("syntaxOnly leaves no index cache for a trusted session to restore", async () => {
    await withServer({ trust: "syntaxOnly" }, async () => {});
    expect(existsSync(join(cacheHome, "pike-lsp"))).toBe(false);
  }, TIMEOUT_MS * 2);

  // The VS Code extension sends the user's `pike` settings along with its own
  // `trust`. A repository can put any key into `.vscode/settings.json`, so a
  // `pike.trust` in there must not undo what the extension said.
  test("a trust among the settings cannot widen the trust the client gave", async () => {
    await withServer({ trust: "syntaxOnly", pike: { trust: "full" } }, async ({ log }) => {
      expect(log.join("\n")).toContain('"trust" is not a setting');
    });
    expect(evidence()).toEqual(NOTHING_RAN);
  }, TIMEOUT_MS * 2);

  test("a trust among the settings can still restrict, whatever the order", async () => {
    await withServer({ pike: { trust: "syntaxOnly" } }, async () => {});
    expect(evidence()).toEqual(NOTHING_RAN);
    await withServer({ pike: { trust: "syntaxOnly" }, trust: "full" }, async () => {});
    expect(evidence()).toEqual(NOTHING_RAN);
  }, TIMEOUT_MS * 4);

  /** Asks for the diagnostics of an open file, and for a check of all files, in its second process. */
  const askForAll = async ({ connection }: Session): Promise<string> => {
    await connection.sendRequest("textDocument/diagnostic", { textDocument: { uri: assertionUri } });
    return (await connection.sendRequest("workspace/executeCommand", { command: "pike.checkWorkspace" }) as { text: string }).text;
  };

  test("syntaxOnly: neither a pull nor \"Check workspace\" starts Pike", async () => {
    await withServer({ trust: "syntaxOnly" }, async (session) => {
      expect(await askForAll(session)).toContain("Checked 3 Pike files");
      expect(evidence()).toEqual(NOTHING_RAN);
    });
    expect(evidence()).toEqual(NOTHING_RAN);
  }, TIMEOUT_MS * 2);

  test.skipIf(!pikeAvailable)("control: by default \"Check workspace\" runs their code", async () => {
    await withServer({}, async (session) => {
      await waitUntil(() => markerCount() === 2, "both markers");
      resetEvidence();
      await askForAll(session);
      expect(markerCount()).toBe(2);
      expect(pikeStarts().length).toBeGreaterThan(0);
    });
  }, TIMEOUT_MS * 2);

  test.each(["off", "hint", "warning"])("syntaxOnly: the strict types preview does not start Pike either (%s)", async (strictTypesPreview) => {
    await withServer({ trust: "syntaxOnly", strictTypesPreview }, async ({ connection, log }) => {
      const range = { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } };
      const request = { textDocument: { uri: assertionUri }, range, context: { diagnostics: [], only: ["source"] } };
      const actions = await connection.sendRequest("textDocument/codeAction", request) as Array<{ kind?: string }> | null;
      expect((actions ?? []).filter(({ kind }) => kind === "source.insertStrictTypes")).toEqual([]);
      // The setting was understood, and did not start the compiler.
      expect(log.filter((line) => line.includes("strictTypesPreview"))).toEqual([]);
      expect(evidence()).toEqual(NOTHING_RAN);
      await connection.sendNotification("workspace/didChangeConfiguration", { settings: { pike: { languageServer: { strictTypesPreview: "warning" } } } });
      await connection.sendRequest("textDocument/documentSymbol", { textDocument: { uri: assertionUri } });
    });
    expect(evidence()).toEqual(NOTHING_RAN);
  }, TIMEOUT_MS * 2);

  test("a misspelt trust value does not start Pike", async () => {
    await withServer({ trust: "syntaxonly" }, async ({ log }) => {
      expect(log.join("\n")).toContain('"trust" is "syntaxonly". Accepted: "full", "syntaxOnly". "syntaxOnly" is used.');
    });
    expect(evidence()).toEqual(NOTHING_RAN);
  }, TIMEOUT_MS * 2);
});

describe("trust gate cannot be bypassed by a new call site", () => {
  /** The files that may start a process; each asks the gate first. */
  const SPAWNING_FILES = ["features/pikeDetection.ts", "features/pikeWorkerSpawn.ts"];

  /** Starts this server's own program, and tells it what `trust` is. The tests above look at what that one does. */
  const STARTS_ITSELF = "workspaceCheck/jobProcess.ts";

  test("only the two gated files can start a process", () => {
    const src = join(ROOT, "server", "src");
    const files = (readdirSync(src, { recursive: true }) as string[]).filter((file) => file.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(100);
    const spawning = files.filter((file) => {
      const code = readFileSync(join(src, file), "utf8");
      // scanImports leaves out type-only imports.
      const imports = new Bun.Transpiler({ loader: "ts" }).scanImports(code);
      return imports.some((entry) => /^(node:)?child_process$/.test(entry.path)) || /\bBun\.(spawn|\$)/.test(code);
    });
    // To start a process elsewhere, go through one of these, or call
    // assertPikeAllowed() before it and add the file here.
    expect(spawning.sort()).toEqual([...SPAWNING_FILES, STARTS_ITSELF]);
    for (const file of SPAWNING_FILES) {
      expect(readFileSync(join(src, file), "utf8").includes("assertPikeAllowed();"), file).toBe(true);
    }
  });
});

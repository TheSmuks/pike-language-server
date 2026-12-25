/**
 * bin/pike-language-server: --version and --help must exit 0 before any
 * server start.
 *
 * Before this test existed, an unrecognized flag like --version fell through
 * to the normal stdio-server startup path instead of being rejected or
 * handled — `pike-language-server --version` silently launched a full LSP
 * server that then sat waiting on stdin. Both flags must short-circuit
 * before bin/pike-language-server even checks for the standalone bundle, so
 * they work whether or not the project has been built.
 */

import { describe, test, expect } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const BIN = resolve(ROOT, "bin", "pike-language-server");
const TEMPLATE_VERSION = readFileSync(resolve(ROOT, ".template-version"), "utf8").trim();

function runBin(args: string[]) {
  return spawnSync(process.execPath, [BIN, ...args], { encoding: "utf8", timeout: 10000 });
}

describe("bin/pike-language-server: --version and --help", () => {
  test("--version prints the .template-version release and exits 0", () => {
    const result = runBin(["--version"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(TEMPLATE_VERSION);
  });

  test("--help prints usage and exits 0", () => {
    const result = runBin(["--help"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Usage:");
    expect(result.stdout).toContain("pike-language-server");
  });

  test("--version/--help handling precedes the standalone-bundle existence check", () => {
    // Moving standalone/ aside to prove this at runtime would race other
    // build scripts that write there concurrently; a source-order check is
    // just as conclusive since main() never returns.
    const source = readFileSync(BIN, "utf8");
    const versionCheckIndex = source.indexOf("commandLineAnswer(");
    const bundleCheckIndex = source.indexOf("existsSync(serverPath)");
    expect(versionCheckIndex).toBeGreaterThan(-1);
    expect(bundleCheckIndex).toBeGreaterThan(-1);
    expect(versionCheckIndex).toBeLessThan(bundleCheckIndex);
  });
});

/**
 * Run a command while its stdin stays open, as in a terminal or under an editor.
 * With stdin closed a server that ignores the flag also exits 0, which hid #294.
 */
function runWithOpenStdin(args: string[], env: Record<string, string | undefined> = {}) {
  return new Promise<{ code: number | null; stdout: string }>((done) => {
    const child = spawn(process.execPath, args, { stdio: ["pipe", "pipe", "ignore"], env: { ...process.env, ...env } });
    const timer = setTimeout(() => child.kill(), 10_000);
    let stdout = "";
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code, stdout });
    });
  });
}

describe("bin/pike-language-server: check", () => {
  /** The launcher beside a server that is a script of the test. */
  function launch(server: string | null) {
    const folder = mkdtempSync(join(tmpdir(), "launcher-"));
    cpSync(resolve(ROOT, "bin"), join(folder, "bin"), { recursive: true });
    writeFileSync(join(folder, "package.json"), '{ "type": "module" }');
    mkdirSync(join(folder, "standalone"));
    if (server !== null) writeFileSync(join(folder, "standalone", "server.js"), server);
    // Node, as in the npm package: it runs the server in a second process.
    return spawnSync("node", [join(folder, "bin", "pike-language-server"), "check", "--trust"], { encoding: "utf8", timeout: 10_000 });
  }

  test("the server gets the arguments as they are, and its status comes back", () => {
    const { status, stdout } = launch('console.log(process.argv.slice(2).join(" "), process.env.PIKE_LSP_STDIO); process.exit(1);');
    expect({ status, stdout }).toEqual({ status: 1, stdout: "check --trust undefined\n" });
  });

  test("a server that is killed, or is not there, is no success", () => {
    const killed = launch('process.kill(process.pid, "SIGTERM"); setTimeout(() => {}, 5_000);');
    expect(killed.status).toBe(2);
    expect(launch(null).status).toBe(2);
  });
});

describe("the server entry point: --version and --help", () => {
  const MAIN = resolve(ROOT, "server", "src", "main.ts");

  test("--help prints what the launcher prints and exits 0", async () => {
    const result = await runWithOpenStdin([MAIN, "--help"]);
    expect(result).toEqual({ code: 0, stdout: runBin(["--help"]).stdout });
    const ofCheck = await runWithOpenStdin([MAIN, "check", "--help"]);
    expect(ofCheck).toEqual({ code: 0, stdout: runBin(["check", "--help"]).stdout });
    expect(ofCheck.stdout).not.toBe(result.stdout);
  }, 15_000);

  test("the flags win over --stdio and PIKE_LSP_STDIO", async () => {
    const [help, version] = await Promise.all([
      runWithOpenStdin([MAIN, "--stdio", "--help"]),
      runWithOpenStdin([MAIN, "--version"], { PIKE_LSP_STDIO: "1" }),
    ]);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain("Usage:");
    // An unbundled server has no stamped version; check-distributions.sh checks the built ones.
    expect(version).toEqual({ code: 0, stdout: "pike-language-server dev\n" });
  }, 15_000);
});

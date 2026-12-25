/**
 * CI downloads survive a registry that fails for a moment.
 *
 * A pull request went red on "curl: (22) The requested URL returned error:
 * 503". Method: scripts/check-fetch-retries.ts must find no download without a
 * retry in this repository, must find each kind of one in the samples below,
 * and scripts/retry.sh must really run a failing command again.
 */

import { describe, test, expect } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readShellTexts, unretriedFetches } from "../../scripts/check-fetch-retries";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");
const commandsFound = (text: string) => unretriedFetches({ where: "sample", text }).map(found => found.command);

test("no workflow and no script downloads without a retry", () => {
  expect(readShellTexts(REPO_ROOT).flatMap(unretriedFetches)).toEqual([]);
});

describe("check-fetch-retries", () => {
  test.each([
    "curl -LsSf https://example.org/install.sh",
    "curl -sSfL --retry 5 https://example.org/a.tgz", // gives up on a 503 with --fail
    "curl -sSfL --retry 5 --retry-all-errors https://example.org/a.tgz | tar xz",
    "curl --location --retry 5 --retry-all-errors https://example.org/a.tgz", // saves the error page
    "wget https://example.org/a.tgz",
    "git clone https://example.org/a.git",
    "gh release download v1",
    "sudo apt-get update",
    "sudo apt-get install -y make",
    "bun install --frozen-lockfile",
    "cd tests && npm ci",
    "if ! bun install 2>&1; then",
    "FOO=1 npx thing",
    '"$HOME/.pmp/bin/pmp" install',
    'bun build --compile --target="$target" a.ts',
  ])("finds: %s", (command) => {
    expect(commandsFound(`set -e\n${command}\n`)).toEqual([command]);
  });

  test("joins continued lines", () => {
    expect(commandsFound("curl --fail --retry 5 \\\n  --retry-all-errors \\\n  https://example.org/a")).toEqual([]);
  });

  test.each([
    "bash scripts/retry.sh sudo apt-get update",
    'bash "$SCRIPT_DIR/scripts/retry.sh" bun install',
    "npm install --offline -g a.tgz",
    "echo 'run bun install first'",
    "# curl https://example.org",
    "cat > README.md <<EOF\nnpm install -g thing\nEOF",
    "bun run build",
    "git fetch-pack",
  ])("accepts: %s", (text) => {
    expect(commandsFound(text)).toEqual([]);
  });
});

describe("retry.sh", () => {
  /** Runs a command that fails `failures` times and counts its calls. */
  function retry(failures: number): { exitCode: number | null; calls: number } {
    const counter = join(mkdtempSync(join(tmpdir(), "retry-")), "calls");
    writeFileSync(counter, "");
    const child = Bun.spawnSync({
      cmd: ["bash", join(REPO_ROOT, "scripts", "retry.sh"), "bash", "-c",
        `echo x >> "${counter}"; [ "$(wc -l < "${counter}")" -gt ${failures} ] || exit 22`],
      env: { ...process.env, RETRY_FIRST_DELAY_SECONDS: "0" }, stdout: "pipe", stderr: "pipe",
    });
    if (!existsSync(counter)) throw new Error("the command never ran");
    return { exitCode: child.exitCode, calls: readFileSync(counter, "utf8").split("\n").length - 1 };
  }

  test("succeeds when a later attempt does", () => {
    expect(retry(2)).toEqual({ exitCode: 0, calls: 3 });
  });

  test("gives up after five attempts and keeps the exit code", () => {
    expect(retry(99)).toEqual({ exitCode: 22, calls: 5 });
  });
});

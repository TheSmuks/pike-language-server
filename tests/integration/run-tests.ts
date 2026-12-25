/**
 * Integration test entry point.
 *
 * Runs via @vscode/test-electron: downloads VSCode, installs the extension,
 * and runs the test suite inside the extension host.
 *
 * Run: cd tests/integration && bun run test
 */
import * as path from "node:path";
import * as fs from "node:fs";
import * as os from "node:os";

// Extension root is three levels up from tests/integration/dist
const EXTENSION_ROOT = path.resolve(__dirname, "..", "..", "..");

// Clean stale VSCode lockfiles before running tests
// These can be left behind if a previous test run was interrupted
function cleanStaleLocks() {
  const vscodeTestDir = path.join(__dirname, "..", ".vscode-test");
  if (!fs.existsSync(vscodeTestDir)) return;

  function rmdir(dir: string) {
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          rmdir(full);
        } else if (entry.name === "code.lock" || entry.name.endsWith(".lock")) {
          fs.unlinkSync(full);
        }
      }
    } catch {
      // Ignore errors during cleanup
    }
  }

  rmdir(vscodeTestDir);
}

/**
 * A workspace of two folders: the corpus, where every test but the ones about
 * folders works, and one with a module that only the second folder has. In a
 * directory of its own, because VS Code writes the settings of such a workspace
 * and its later folders into the file.
 */
function writeWorkspace(): string {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "pike-two-folders-"));
  const second = path.join(scratch, "second");
  fs.mkdirSync(second);
  fs.writeFileSync(path.join(second, "SecondFolder.pmod"), "string second_greeting() { return \"second\"; }\n");
  const file = path.join(scratch, "two-folders.code-workspace");
  const folders = [path.join(EXTENSION_ROOT, "corpus", "files"), second].map((folder) => ({ path: folder }));
  fs.writeFileSync(file, JSON.stringify({ folders }));
  return file;
}

async function run() {
  // Clean stale locks first
  cleanStaleLocks();

  // Verify extension is built
  const serverMjs = path.join(EXTENSION_ROOT, "server", "dist", "server.mjs");
  const clientJs = path.join(EXTENSION_ROOT, "client", "dist", "extension.cjs");

  if (!fs.existsSync(serverMjs)) {
    console.error("Server not built. Run: bun run build:extension");
    process.exit(1);
  }
  if (!fs.existsSync(clientJs)) {
    console.error("Client not built. Run: bun run build:extension");
    process.exit(1);
  }

  const workspace = writeWorkspace();
  // The tests clear the server's cache: it must not be the one of the person who runs them.
  const cacheHome = fs.mkdtempSync(path.join(os.tmpdir(), "pike-integration-cache-"));
  try {
    const { runTests } = await import("@vscode/test-electron");

    // Absolute path to the compiled CJS test suite
    const testsPath = path.resolve(__dirname, "suite", "index.js");

    await runTests({
      extensionDevelopmentPath: EXTENSION_ROOT,
      extensionTestsPath: testsPath,
      extensionTestsEnv: { XDG_CACHE_HOME: cacheHome },
      launchArgs: [
        "--disable-extensions",
        workspace,
      ],
    });
    console.log("All integration tests passed.");
  } catch (err) {
    console.error("Integration test failure:", err);
    process.exitCode = 1;
  } finally {
    fs.rmSync(path.dirname(workspace), { recursive: true, force: true });
    fs.rmSync(cacheHome, { recursive: true, force: true });
  }
}

run();

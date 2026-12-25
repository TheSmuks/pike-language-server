/**
 * `check` finds what the editor shows, on every file of the corpus (G3).
 *
 * Method: a client with everything VS Code can do opens each corpus file in a
 * real server, over a pipe, with the settings of a new installation. Its last
 * `textDocument/publishDiagnostics` for each file is held against the JSON of
 * the command: the whole diagnostics, in their order. The two share no driver,
 * so a wait that the command leaves out shows here as a difference. The editor's
 * answer is final when nothing more has come for a second. The corpus has no
 * name that is deprecated in another file, which the server marks only when it
 * has read that file: a small tree of its own has one, and settings. The strict
 * types preview is held against the editor's too: there Pike compiles the text
 * that the editor sent, and here the bytes on disk.
 */

import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Diagnostic } from "vscode-languageserver-types";
import { decodeSource } from "../../server/src/util/sourceDecoder";
import { pathToUri } from "../../server/src/util/uri";
import { PREVIEW_SOURCE } from "../../server/src/features/diagnosticFindings";
import { STRICT_PROGRAMS } from "../fixtures/strictTypes";
import { everyCapability } from "../helpers/clientCapabilities";
import { pikeAvailable } from "../helpers/pikeAvailable";
import { programTree } from "../helpers/programFolders";
import { REPOSITORY, runCheck, type JsonReport } from "../helpers/runCheck";
import { startStdioServer } from "../helpers/stdioClient";

const CORPUS = join(REPOSITORY, "corpus", "files");
const QUIET_MS = 1_000;
const EDITOR_MS_MAX = 25_000;

type ByFile = Record<string, Diagnostic[]>;

async function inEditor(root: string, files: string[], settings: object, isDone: (shown: ByFile) => boolean): Promise<ByFile> {
  const shown: ByFile = {};
  let changedAt = Date.now();
  const server = await startStdioServer({
    initialize: {
      rootUri: pathToUri(root), workspaceFolders: [{ uri: pathToUri(root), name: "tree" }],
      capabilities: everyCapability(), initializationOptions: settings,
    },
  });
  try {
    server.client.onNotification("textDocument/publishDiagnostics", ({ uri, diagnostics }) => {
      shown[uri] = diagnostics;
      changedAt = Date.now();
    });
    for (const file of files) server.open(pathToUri(file), decodeSource(readFileSync(file)).text);
    const deadline = Date.now() + EDITOR_MS_MAX;
    // Not done is an answer too: the test then prints the difference.
    while (Date.now() < deadline && !(isDone(shown) && Date.now() - changedAt > QUIET_MS)) await Bun.sleep(50);
    return shown;
  } finally {
    await server.stop();
  }
}

/** The path relative to the tree: a name with a dot in front, a folder's too, is not a source file. */
function pikeFilesIn(root: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(?:pike|pmod)$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => !path.slice(root.length).includes("/.")).sort();
}

function byFile(report: string): ByFile {
  return Object.fromEntries((JSON.parse(report) as JsonReport).files.map(({ uri, diagnostics }) => [uri, diagnostics]));
}

async function differences(root: string, files: string[], settings: object, checked: ByFile): Promise<object[]> {
  const shown = await inEditor(root, files, settings, (now) => Bun.deepEquals(now, checked));
  const differing = files.map(pathToUri).filter((uri) => !Bun.deepEquals(shown[uri], checked[uri]));
  return differing.map((uri) => ({ uri, editor: shown[uri], check: checked[uri] }));
}

describe.skipIf(!pikeAvailable)("check and the editor", () => {
  test("the same diagnostics for every file of the corpus", async () => {
    const files = pikeFilesIn(CORPUS);
    const { stdout, stderr } = await runCheck(["--trust", "--format", "json"], CORPUS);
    expect(stderr).toContain(`${files.length} of ${files.length} files checked`);
    const checked = byFile(stdout);
    expect(Object.keys(checked)).toEqual(files.map(pathToUri));
    // Zero findings on both sides would agree about nothing.
    expect(Object.values(checked).flat().length).toBeGreaterThan(200);

    expect(await differences(CORPUS, files, {}, checked)).toEqual([]);
  }, 120_000);

  test("names that other files deprecate, and the severities of the user", async () => {
    const root = mkdtempSync(join(tmpdir(), "check-parity-"));
    const old = "__deprecated__ int old() { return 1; }\n//! @deprecated\nint documented() { return 1; }\n";
    const uses = 'inherit "above.pike";\nint main(int argc) { int unused; return old() + documented(); }\n';
    const texts = { "base.pike": old, "above.pike": 'inherit "base.pike";\n', "uses.pike": uses };
    for (const [name, text] of Object.entries(texts)) writeFileSync(join(root, name), text);
    const diagnosticSeverity = { "unused-local": "error", "unused-parameter": "off" };
    writeFileSync(join(root, "settings.json"), JSON.stringify({ "pike.languageServer.diagnosticSeverity": diagnosticSeverity }));

    const { stdout, status } = await runCheck(["--trust", "--format", "json", "--settings", "settings.json"], root);
    const checked = byFile(stdout);
    const codes = checked[pathToUri(join(root, "uses.pike"))].map(({ code, severity }) => `${code} ${severity}`);
    expect(codes.filter((code) => code.startsWith("deprecated ")).length).toBe(2);
    expect(codes).toContain("unused-local 1");
    expect(codes.join()).not.toContain("unused-parameter");
    expect(status).toBe(1);
    const files = Object.keys(texts).map((name) => join(root, name));
    expect(await differences(root, files, { diagnosticSeverity }, checked)).toEqual([]);
  }, 90_000);

  test.each([
    ["the corpus", () => CORPUS, /./, 0],
    // Not the files they inherit: with one of those open too, the editor leaves its warnings out of the program.
    ["programs that begin with #charset, #pike or #!, or have CRLF or headers", () => programTree(STRICT_PROGRAMS), /main\.pike$/, 30],
  ] as const)("the strict types preview, on %s", async (_name, rootOf, opened, previewsMin) => {
    const root = rootOf();
    const files = pikeFilesIn(root).filter((path) => opened.test(path));
    const settings = join(mkdtempSync(join(tmpdir(), "check-parity-")), "settings.json");
    writeFileSync(settings, JSON.stringify({ "pike.languageServer.strictTypesPreview": "warning" }));
    const { stdout } = await runCheck(["--trust", "--format", "json", "--settings", settings, ...files], root);
    const checked = byFile(stdout);
    expect(Object.keys(checked)).toEqual(files.map(pathToUri));
    expect(Object.values(checked).flat().filter(({ source }) => source === PREVIEW_SOURCE).length).toBeGreaterThan(previewsMin);

    expect(await differences(root, files, { strictTypesPreview: "warning" }, checked)).toEqual([]);
  }, 120_000);
});

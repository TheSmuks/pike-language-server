/**
 * Ctrl+click on a project the way a user does: files on disk, one of them
 * open, and no wait for indexing before the click.
 */

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createTestServer, type TestServer } from "../lsp/helpers";

interface Location { uri: string; range: { start: { line: number; character: number }; end: { line: number; character: number } } }

/** Write `files` below a fresh directory and return it. */
export function writeProject(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), "pike-clicks-"));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text, "utf8");
  }
  return root;
}

/**
 * Click the `occurrence`-th `name` on the line of `file` that contains
 * `marker`, on a server that has just started. Answers `file: source line`,
 * `file` for a whole-file answer, or null.
 */
export async function coldClick(
  root: string, file: string, marker: string, name: string, occurrence = 0,
): Promise<string | null> {
  const server = await createTestServer({ rootUri: pathToFileURL(root).href });
  try {
    return await click(server, root, file, marker, name, occurrence);
  } finally {
    await server.teardown();
  }
}

/**
 * The different answers the same click gets from a server's start until the
 * indexing behind it has settled: indexing must not change an answer.
 */
export async function clicksWhileIndexing(
  root: string, file: string, marker: string, name: string,
): Promise<(string | null)[]> {
  const server = await createTestServer({ rootUri: pathToFileURL(root).href });
  const answers = new Set<string | null>();
  try {
    for (let i = 0; i < 20; i++) {
      answers.add(await click(server, root, file, marker, name, 0));
      await Bun.sleep(20);
    }
  } finally {
    await server.teardown();
  }
  return [...answers];
}

/** The same click on a server of the caller's. */
export async function click(
  server: TestServer, root: string, file: string, marker: string, name: string, occurrence: number,
): Promise<string | null> {
  const uri = pathToFileURL(join(root, file)).href;
  const text = readFileSync(join(root, file), "latin1");
  const lines = text.split("\n");
  const line = lines.findIndex(l => l.includes(marker));
  const starts = [...(lines[line] ?? "").matchAll(new RegExp(`\\b${name}\\b`, "g"))].map(m => m.index);
  if (starts[occurrence] === undefined) throw new Error(`${file}: no ${name} on a line with ${marker}`);
  server.openDoc(uri, text);
  const result = await server.client.sendRequest("textDocument/definition", {
    textDocument: { uri }, position: { line, character: starts[occurrence] + 1 },
  }) as Location | Location[] | null;
  const [location] = [result ?? []].flat();
  return location ? describe(root, location) : null;
}

function describe(root: string, { uri, range }: Location): string {
  const path = fileURLToPath(uri);
  const file = path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;
  const { start, end } = range;
  if (start.line === 0 && end.line === 0 && start.character === 0 && end.character === 0) return file;
  return `${file}: ${readFileSync(path, "latin1").split("\n")[start.line].trim()}`;
}

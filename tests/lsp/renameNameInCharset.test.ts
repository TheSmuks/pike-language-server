/**
 * A new name with letters outside ASCII is written only where Pike can read it
 * (#386). Every letter of ISO-8859-1 and some beyond it are asked about in each
 * kind of file; Pike compiles the file as an editor would save it, and the
 * server has to refuse the names that Pike does not take, and only those.
 */

import { afterEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createTestServer } from "./helpers";
import { PIKE_BINARY, pikeAvailable } from "../helpers/pikeAvailable";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const clean of cleanups.splice(0).reverse()) await clean(); });

const NAMES = [...Array.from({ length: 0x60 }, (_, index) => `n${String.fromCharCode(0xa0 + index)}`), "größe", "nλ", "n日", "n𐍈"];

/** How an editor saves it, and what the first line says. */
const FILES: Array<[kind: string, head: string, encoding: BufferEncoding]> = [
  ["UTF-8 without #charset", "// ü\n", "utf-8"],
  ["ASCII without #charset", "//\n", "utf-8"],
  ["UTF-8 with #charset utf-8", "#charset utf-8\n", "utf-8"],
  ["UTF-8 with #charset iso-8859-1", "#charset iso-8859-1\n", "utf-8"],
  ["ISO-8859-1 without #charset", "// ü\n", "latin1"],
  ["ISO-8859-1 with #charset iso-8859-1", "#charset iso-8859-1\n// ü\n", "latin1"],
];

/** The indexes of the names in whose file Pike finds nothing wrong. One process compiles them all. */
function compiled(root: string, bytesOf: (name: string) => Buffer): string[] {
  const folder = join(root, "judged");
  mkdirSync(folder);
  NAMES.forEach((name, index) => writeFileSync(join(folder, `n${index}.pike`), bytesOf(name)));
  const judge = join(root, "judge.pike");
  writeFileSync(judge, `int main(int c, array(string) v) {
  object quiet = class { void compile_error() {} void compile_warning() {} int compile_exception() { return 1; } }();
  for (int i = 0; i < (int)v[2]; i++) if (!catch (compile_string(Stdio.read_file(v[1] + "/n" + i + ".pike"), "x", quiet))) write("%d ", i);
  return 0; }\n`);
  const out = execFileSync(PIKE_BINARY, [judge, folder, String(NAMES.length)], { encoding: "utf-8" });
  return out.trim().split(/\s+/).filter(each => each !== "").map(index => NAMES[Number(index)]);
}

for (const [kind, head, encoding] of FILES) {
  test.skipIf(!pikeAvailable)(`a file of ${kind} gets the names that Pike reads there, and no other`, async () => {
    const root = mkdtempSync(join(tmpdir(), "pike-lsp-charset-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const textOf = (name: string): string => `${head}int ${name} = 1;\nint main() { return ${name}; }\n`;
    const file = join(root, "main.pike");
    writeFileSync(file, Buffer.from(textOf("count"), encoding));
    const server = await createTestServer({ rootUri: pathToFileURL(root).href, initializationOptions: { diagnosticMode: "off" } });
    cleanups.push(() => server.teardown());
    const uri = pathToFileURL(file).href;
    server.openDoc(uri, textOf("count"));
    const position = { line: head.split("\n").length - 1, character: 5 };
    // The edit is what an editor in that encoding can write: Latin-1 has no λ.
    const isWritable = (name: string): boolean => encoding !== "latin1" || !/[^\0-\xff]/.test(name);
    const taken = compiled(root, name => Buffer.from(textOf(name), encoding)).filter(isWritable);
    const accepted: string[] = [];
    /** Refused in any file: a no-break space, `©`. The rule for a name of the server is narrower than Pike's. */
    const invalid: string[] = [];
    for (const newName of NAMES) {
      try {
        await server.client.sendRequest("textDocument/rename", { textDocument: { uri }, position, newName });
        accepted.push(newName);
      } catch (error) {
        const { message } = error as Error;
        if (/is not a valid Pike identifier/.test(message)) invalid.push(newName);
        else expect(message).toMatch(/main\.pike:\d+:\d+ has .*Pike cannot read .* there\. Choose another name\.$/);
      }
    }
    expect(accepted).toEqual(taken.filter(name => !invalid.includes(name)));
    expect(accepted.length).toBeGreaterThan(5);
  });
}

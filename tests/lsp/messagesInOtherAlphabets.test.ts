/**
 * A compiler message may quote any character.
 *
 * Pike writes bytes only, and the worker handed it the characters: a message
 * that quotes a name beyond Latin-1 threw, and the file lost all its
 * diagnostics. That takes a `#charset` line, which makes Pike read characters
 * where it otherwise sees bytes. Found by tools/edit-fuzz, seed 100155 on Roxen's
 * languages/russian.pike.
 *
 * The expected messages are what `pike` prints for the same file.
 */

import { afterAll, expect, test } from "bun:test";
import { isUtf8 } from "node:buffer";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PikeWorker } from "../../server/src/features/pikeWorker";
import { PIKE_BINARY, pikeAvailable } from "../helpers/pikeAvailable";

const directory = mkdtempSync(join(tmpdir(), "alphabets-"));
const worker = new PikeWorker();
afterAll(() => {
  worker.stop();
  rmSync(directory, { recursive: true, force: true });
});

/**
 * What `pike` says about the file. It prints characters as Latin-1 and those
 * beyond it as `\u6f22`, or the bytes of the file when that has no `#charset`:
 * then a message may also quote a single byte of a character.
 */
function messagesOfPike(file: string): string {
  const lines = spawnSync(PIKE_BINARY, [file]).stderr.toString("latin1").split("\n");
  return lines.map(line => {
    const bytes = Buffer.from(line, "latin1");
    return isUtf8(bytes) ? bytes.toString("utf8") : line;
  }).join("\n").replaceAll(/\\u([0-9a-f]{4})/g, (_, code) => String.fromCharCode(parseInt(code, 16)));
}

test.skipIf(!pikeAvailable).each([
  ["a name in Chinese, characters", "#charset utf-8\nint main() { return 漢字; }\n"],
  ["a name in Chinese, bytes", "inherit 漢;\nint main() { return 字; }\n"],
  ["a name in French", "#charset utf-8\nint main() { return é; }\n"],
  ["a name in Russian", "#charset utf-8\nint main() { return число; }\n"],
])("%s", async (name, source) => {
  const file = join(directory, `${name.replaceAll(/\W/g, "-")}.pike`);
  writeFileSync(file, source);
  const printed = messagesOfPike(file);
  const { diagnostics } = await worker.diagnose(source, file);
  expect(diagnostics.length).toBeGreaterThan(0);
  for (const { message } of diagnostics) expect(printed).toContain(message);
});

test.skipIf(!pikeAvailable)("an answer longer than the pipe keeps every character", async () => {
  // It comes in pieces, and a piece can end in the middle of a character.
  const text = "漢".repeat(100_000);
  const { xml } = await worker.autodoc(`//! ${text}\nint documented;\n`, join(directory, "long.pike"));
  expect(xml?.includes(text)).toBe(true);
});

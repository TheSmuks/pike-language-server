/** Programs that need other files beside them. */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Put the files in a folder of their own; the test run removes it. The program itself is not written. */
export function inOwnFolder(source: string, files: Readonly<Record<string, string>> = {}): { source: string; file: string } {
  const folder = mkdtempSync(join(tmpdir(), "program-"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
  return { source, file: join(folder, "main.pike") };
}

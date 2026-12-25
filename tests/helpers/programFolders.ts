/** Programs that need other files beside them. */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Put the files in a folder of their own; the test run removes it. The program itself is not written. */
export function inOwnFolder(source: string, files: Readonly<Record<string, string>> = {}): { source: string; file: string } {
  const folder = mkdtempSync(join(tmpdir(), "program-"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
  return { source, file: join(folder, "main.pike") };
}

/** Write each program with its files to a folder of its own, all below the folder that is returned. */
export function programTree(programs: readonly { source: string; files?: Readonly<Record<string, string>> }[]): string {
  const root = mkdtempSync(join(tmpdir(), "programs-"));
  programs.forEach(({ source, files }, i) => {
    const folder = join(root, String(i).padStart(3, "0"));
    mkdirSync(folder);
    for (const [name, text] of Object.entries({ "main.pike": source, ...files })) writeFileSync(join(folder, name), text);
  });
  return root;
}

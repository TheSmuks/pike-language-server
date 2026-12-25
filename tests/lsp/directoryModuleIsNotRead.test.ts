/**
 * A folder `X.pmod` without a `module.pmod` is a module, but not a file.
 *
 * `import X;` leads to it. The server used to read it as source when it looked
 * for the names it brings into completion, and logged the EISDIR as an error of
 * its own. Found by tools/edit-fuzz, seed 20 on Roxen 6.1's AFS.pmod.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createTestServer, type TestServer } from "./helpers";
import { errorLog } from "../../server/src/util/errorLog";

const SOURCE = "import Shapes;\nint main() {\n  \n}\n";

let server: TestServer;
let root: string;
beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "directory-module-")));
  mkdirSync(join(root, "Shapes.pmod"));
  writeFileSync(join(root, "Shapes.pmod", "Circle.pike"), "int radius;\n");
  writeFileSync(join(root, "main.pike"), SOURCE);
  server = await createTestServer({ rootUri: pathToFileURL(root).href });
});
afterAll(async () => {
  await server.teardown();
  rmSync(root, { recursive: true, force: true });
});

describe("import of a directory module without module.pmod", () => {
  test("logs no error when completion looks for the names it brings", async () => {
    // Not a count before and after: the log keeps 200 lines, so an old error can drop out in between.
    errorLog.clear();
    const uri = server.openDoc(pathToFileURL(join(root, "main.pike")).href, SOURCE);
    const answer = await server.client.sendRequest<{ items: { label: string }[] }>(
      "textDocument/completion", { textDocument: { uri }, position: { line: 2, character: 2 } });
    expect(answer.items.map(item => item.label)).toContain("main");
    expect(errorLog.errorCount()).toBe(0);
  });
});

/**
 * A file inside Foo.pmod/ does not see Foo.pmod/module.pmod's names by their
 * bare name.
 *
 * This suite used to assert the opposite ("files inside Foo.pmod/ automatically
 * see symbols from Foo.pmod/module.pmod") without asking Pike. Pike 8.0.1116,
 * on exactly this fixture:
 *
 *     $ pike -M . -e 'TestModule.consumer()->main();'
 *     TestModule.pmod/consumer.pike:3:Undefined identifier helper.
 *     TestModule.pmod/consumer.pike:4:Undefined identifier HelperClass.
 *
 * and with the names written `.helper(…)` / `.HelperClass(…)` it prints
 * `hello world hi test`. Answering the bare names from module.pmod is what
 * gave RXML.pmod/PXml.pike's `Roxen.html_encode_string` a reference to
 * module.pmod's `protected object Roxen` (#200).
 *
 * @goal Definition on a bare name in a sibling file does not answer from the
 * directory's module.pmod, and completion does not offer those names bare
 * (#204): accepting one produced code Pike rejects. After a leading `.` they
 * are what Pike resolves (`.helper("world")` prints `hello world`), so
 * completion offers them there, with the sibling modules (#219).
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { createTestServer, waitForIndexed, type TestServer } from "./helpers";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";

const MODULE_PMOD_SRC = `
string helper(string s) {
  return "hello " + s;
}

class HelperClass {
  string name;
  void create(string n) {
    name = n;
  }
  string greet() {
    return "hi " + name;
  }
}
`;

const CONSUMER_PIKE_SRC = `
int main() {
  string msg = helper("world");
  HelperClass hc = HelperClass("test");
  write("%s %s\\n", msg, hc->greet());
  return 0;
}
`;

// Mid-edit: the user has typed `.he` and asks for completion after it.
const DOTTED_PIKE_SRC = `
int main() {
  string msg = .he
  return 0;
}
`;

describe("directory module.pmod is not implicitly in scope", () => {
  let server: TestServer;
  let tempRoot: string;
  let consumerPikeUri: string;
  let dottedPikeUri: string;

  beforeAll(async () => {
    tempRoot = mkdtempSync(join(tmpdir(), "pike-lsp-modtest-"));
    const moduleDir = join(tempRoot, "TestModule.pmod");
    mkdirSync(moduleDir, { recursive: true });
    writeFileSync(join(moduleDir, "module.pmod"), MODULE_PMOD_SRC);
    writeFileSync(join(moduleDir, "consumer.pike"), CONSUMER_PIKE_SRC);
    const modulePmodUri = pathToFileURL(join(moduleDir, "module.pmod")).href;
    consumerPikeUri = pathToFileURL(join(moduleDir, "consumer.pike")).href;
    writeFileSync(join(moduleDir, "dotted.pike"), DOTTED_PIKE_SRC);
    dottedPikeUri = pathToFileURL(join(moduleDir, "dotted.pike")).href;

    server = await createTestServer({ rootUri: pathToFileURL(tempRoot).href });
    server.openDoc(modulePmodUri, MODULE_PMOD_SRC);
    server.openDoc(consumerPikeUri, CONSUMER_PIKE_SRC);
    server.openDoc(dottedPikeUri, DOTTED_PIKE_SRC);
    await waitForIndexed(server, [modulePmodUri, consumerPikeUri, dottedPikeUri]);
  });

  afterAll(async () => {
    await server.teardown();
    rmSync(tempRoot, { recursive: true, force: true });
  });

  async function definitionAt(line: number, character: number): Promise<unknown> {
    return server.client.sendRequest("textDocument/definition", {
      textDocument: { uri: consumerPikeUri },
      position: { line, character },
    });
  }

  test("go-to-definition on bare helper() answers nothing", async () => {
    expect(await definitionAt(2, 18)).toBeNull();
  });

  test("go-to-definition on bare HelperClass answers nothing", async () => {
    expect(await definitionAt(3, 2)).toBeNull();
  });

  async function completionLabelsAt(line: number, character: number, uri = consumerPikeUri): Promise<string[]> {
    const result = await server.client.sendRequest("textDocument/completion", {
      textDocument: { uri },
      position: { line, character },
    }) as { items: Array<{ label: string }> } | Array<{ label: string }> | null;
    const items = Array.isArray(result) ? result : result?.items ?? [];
    return items.map(item => item.label);
  }

  test("completion at a bare identifier does not offer module.pmod's names", async () => {
    // Line 2 is `  string msg = helper("world");`; complete after `he`.
    const labels = await completionLabelsAt(2, 17);
    expect(labels.length, "completion must answer something").toBeGreaterThan(0);
    expect(labels).not.toContain("helper");
    expect(labels).not.toContain("HelperClass");
  });

  test("completion after a leading dot offers module.pmod's names and the siblings", async () => {
    // Line 2 is `  string msg = .he`; complete at its end.
    const labels = await completionLabelsAt(2, 18, dottedPikeUri);
    expect(labels).toContain("helper");
    expect(labels).toContain("HelperClass");
    expect(labels).toContain("consumer");
    expect(labels).not.toContain("module");
    // Only the directory module: unqualified globals are not visible after `.`.
    expect(labels).not.toContain("write");
  });
});

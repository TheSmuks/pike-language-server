/**
 * Completion after `::` when the inherit names a class from another file.
 *
 * Roxen's user databases write `inherit User; … ::create(p);` where `User` is a
 * class roxenloader makes global, and `inherit "cgi.pike" : normalcgi;` followed
 * by `inherit normalcgi::CGIScript;`. `::` offered nothing for either, because
 * completion only followed inherits that name a file or a class in this file.
 *
 * Method: a small Roxen tree on disk and one request per shape. Go to
 * Definition already follows all of these, so the two must agree.
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { createTestServer, waitForIndexed, type TestServer } from "./helpers";

const CURSOR = "¦";

const TREE: Record<string, string> = {
  "server/etc/include/module.h": "",
  "server/etc/modules/Roxen.pmod": "",
  "server/base_server/roxen.pike": "",
  "server/base_server/module.pike": "",
  "server/base_server/prototypes.pike": `class Named { string real_name() { return ""; } }
class User { inherit Named; void create(mapping database) {} }
`,
  "server/modules/cgi.pike": `class CGIScript { void kill_script() {} }\n`,
};

const CASES: Record<string, { source: string; offers: string[] }> = {
  "a class Roxen makes global, and what that class inherits": {
    source: `class MyUser { inherit User; void create(mapping p) { ::¦create(p); } }\n`,
    offers: ["create", "real_name"],
  },
  "a class found through another inherit": {
    source: `inherit "cgi.pike";\nclass Script { inherit CGIScript; void stop() { ::¦kill_script(); } }\n`,
    offers: ["kill_script"],
  },
  "a class named through its parent": {
    source: `inherit "cgi.pike" : normalcgi;\nclass Script { inherit normalcgi::CGIScript; void stop() { ::¦kill_script(); } }\n`,
    offers: ["kill_script"],
  },
  "the qualifier of an inherit, declared by the enclosing program": {
    source: `inherit "cgi.pike" : normalcgi;\nclass Script { inherit normalcgi::¦CGIScript; }\n`,
    offers: ["CGIScript"],
  },
};

let root: string;
let server: TestServer;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "pike-scope-class-"));
  for (const [path, text] of Object.entries(TREE)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  server = await createTestServer({
    rootUri: pathToFileURL(root).href,
  });
});

afterAll(async () => {
  await server.teardown();
  rmSync(root, { recursive: true, force: true });
});

async function labelsAt(marked: string, file: string): Promise<string[]> {
  const offset = marked.indexOf(CURSOR);
  const before = marked.slice(0, offset).split("\n");
  const uri = pathToFileURL(join(root, "server/modules", file)).href;
  server.openDoc(uri, marked.replace(CURSOR, ""));
  await waitForIndexed(server, [uri]);
  const result = await server.client.sendRequest("textDocument/completion", {
    textDocument: { uri },
    position: { line: before.length - 1, character: before[before.length - 1]!.length },
  }) as { items: { label: string }[] } | null;
  return (result?.items ?? []).map(item => item.label);
}

describe(":: offers the members of an inherited class in another file", () => {
  for (const [index, [name, { source, offers }]] of Object.entries(CASES).entries()) {
    test(name, async () => {
      const labels = await labelsAt(source, `case${index}.pike`);
      for (const label of offers) expect(labels).toContain(label);
    });
  }
});

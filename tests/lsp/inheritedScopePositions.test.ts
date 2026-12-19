/**
 * A class inherited from another file must not capture positions in this one.
 *
 * Wiring an inherit copies the remote class scope into this file's symbol
 * table, with the remote file's line numbers. Position lookups then found that
 * copy when it was the smallest scope around the cursor: in Roxen's ftp.pike,
 * completion answered for `class Queue` of Thread.pmod, and only from the
 * second request on, once the inherit had been wired.
 *
 * Method: the remote class spans one line, the line the cursor is on here.
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createTestServer, waitForIndexed, type TestServer } from "./helpers";

const REMOTE = "\n\n\n\n\n\nclass Remote { int remote_member; string padding_to_cover_the_cursor; }\n";
const LOCAL = `inherit "remote.pike";
class Parent { int from_parent; }
class Mine {
  inherit Parent;
  void create() {
    int here = 1;
    here; ::create();
  }
}
class Other { inherit Remote; }
`;

let root: string;
let server: TestServer;
let uri: string;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "pike-inherited-scope-"));
  writeFileSync(join(root, "remote.pike"), REMOTE);
  writeFileSync(join(root, "local.pike"), LOCAL);
  uri = pathToFileURL(join(root, "local.pike")).href;
  server = await createTestServer({ rootUri: pathToFileURL(root).href });
  const remote = pathToFileURL(join(root, "remote.pike")).href;
  server.openDoc(remote, REMOTE);
  await waitForIndexed(server, [remote]);
  server.openDoc(uri, LOCAL);
  await waitForIndexed(server, [uri]);
});

afterAll(async () => {
  await server.teardown();
  rmSync(root, { recursive: true, force: true });
});

async function labelsAt(marker: string): Promise<string[]> {
  const line = LOCAL.split("\n").findIndex(text => text.includes(marker));
  const character = LOCAL.split("\n")[line]!.indexOf(marker) + marker.length;
  const result = await server.client.sendRequest("textDocument/completion", {
    textDocument: { uri }, position: { line, character },
  }) as { items: { label: string }[] };
  return result.items.map(item => item.label);
}

describe("a position inside the line range of a class inherited from another file", () => {
  test(":: offers the members of this file's parent class, every time", async () => {
    for (let request = 0; request < 3; request++) {
      expect(await labelsAt("here; ::")).toContain("from_parent");
    }
  });

  test("plain completion offers this file's locals", async () => {
    for (let request = 0; request < 3; request++) {
      expect(await labelsAt("    h")).toContain("here");
    }
  });
});

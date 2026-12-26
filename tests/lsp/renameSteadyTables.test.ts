/**
 * Goal: a rename does not depend on what is indexed while it searches.
 *
 * A document that opens is indexed with all that it inherits, in the
 * background, and at its end that empties the tables of who inherits those. A
 * rename that had just prepared the index then searched without them: `twice`
 * was renamed in `Three` alone, and `Three()->own()` was 9 instead of 53.
 *
 * Method: the search begins by asking the index for a resolution context, so
 * the test empties the tables there, as the background does at that moment.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { createTestServer, type TestServer } from "./helpers";

const FOLDER = join(import.meta.dir, "../fixtures/rename/header-in-class");
const uriOf = (file: string): string => pathToFileURL(join(FOLDER, file)).href;
const AT_TWICE = { textDocument: { uri: uriOf("heir.pike") }, position: { line: 2, character: 31 } };

let server: TestServer | undefined;
afterEach(async () => { await server?.teardown(); server = undefined; });

/** A server that emptied the tables of `base.pike` and who inherits it at the first `times` searches after this. */
async function serverThatEmpties(times: number): Promise<TestServer> {
  server = await createTestServer({ rootUri: pathToFileURL(FOLDER).href, initializationOptions: { diagnosticMode: "off" } });
  server.openDoc(uriOf("heir.pike"), readFileSync(join(FOLDER, "heir.pike"), "utf8"));
  // Once undisturbed, so that every file is indexed.
  await server.client.sendRequest("textDocument/rename", { ...AT_TWICE, newName: "other" });
  const { index } = server.server;
  const original = index.resolutionCtx.bind(index);
  let left = times;
  index.resolutionCtx = () => {
    if (left-- > 0) for (const file of ["base.pike", "heir.pike"]) index.invalidate(uriOf(file));
    return original();
  };
  return server;
}

const placesOf = ({ changes }: { changes: Record<string, unknown[]> }): string[] =>
  Object.entries(changes).map(([uri, edits]) => `${basename(uri)} ${edits.length}`).sort();

describe("a rename while the index changes", () => {
  test("starts with every file of the folder in the test", () => {
    expect(readdirSync(FOLDER).sort()).toEqual(["base.pike", "heir.pike", "main.pike", "val.h"]);
  });

  // The contexts asked for before the search take some of the times.
  test.each([1, 2, 3])("edits every place when tables are emptied %i times", async (times) => {
    const { client } = await serverThatEmpties(times);
    const edit = await client.sendRequest("textDocument/rename", { ...AT_TWICE, newName: "renamed" }) as Parameters<typeof placesOf>[0];
    expect(placesOf(edit)).toEqual(["base.pike 1", "heir.pike 2", "main.pike 1", "val.h 1"]);
  });

  test("is refused when they never stay", async () => {
    const { client } = await serverThatEmpties(Number.POSITIVE_INFINITY);
    const answer = client.sendRequest("textDocument/rename", { ...AT_TWICE, newName: "renamed" });
    expect(answer).rejects.toThrow("The files were changing while the server looked for the places that name this. Try again. Nothing was changed.");
    await answer.catch(() => {});
  });

  test.each([1, 2, 3])("references list every place when tables are emptied %i times", async (times) => {
    const { client } = await serverThatEmpties(times);
    const found = await client.sendRequest("textDocument/references", { ...AT_TWICE, context: { includeDeclaration: true } }) as { uri: string }[];
    expect(found.map(({ uri }) => basename(uri)).sort()).toEqual(["base.pike", "heir.pike", "heir.pike", "main.pike", "val.h"]);
  });
});

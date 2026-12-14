/**
 * Cross-file definition from a file whose symbol table was just emptied.
 *
 * Indexing a file rewires its dependents, which drops their symbol tables
 * until something rebuilds them. A definition request that lands in that
 * window read the requesting file's entry, found no table and answered
 * nothing. That is the null that made definitionDuringOpenUpsert.test.ts flaky:
 * oa.pike's didOpen upsert landed mid-request and emptied oe.pike.
 *
 * Method: index oa.pike and oe.pike (oe inherits oa), then re-index oa.pike
 * and rewire its dependents as the document handler does, which empties oe's
 * table. Resolve `A::shared` in oe. The on-demand indexer stands in for the
 * server's: it re-indexes oe's text.
 *
 * Pike 8.0.1116 accepts the construct (`A::shared()` binds to oa's `shared`):
 *
 *     $ pike oe.pike   # with main() { write("%d\n", probe()); }
 *     1
 */

import { test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { initParser, parse } from "../../server/src/parser";
import { WorkspaceIndex } from "../../server/src/features/workspaceIndex";
import { ModificationSource } from "../../server/src/features/workspaceTypes";

const OA = `int other;\nint shared() { return 1; }\n`;
const OE = `inherit "oa" : A;\nint probe() { return A::shared(); }\n`;

let root: string;

beforeAll(async () => {
  await initParser();
  root = mkdtempSync(join(tmpdir(), "pike-def-emptied-"));
  writeFileSync(join(root, "oa.pike"), OA);
  writeFileSync(join(root, "oe.pike"), OE);
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

test("definition rebuilds the requesting file's emptied table", async () => {
  const index = new WorkspaceIndex({ workspaceRoot: root });
  const oaUri = pathToFileURL(join(root, "oa.pike")).href;
  const oeUri = pathToFileURL(join(root, "oe.pike")).href;
  index.setOnDemandIndexFn((uri) => {
    expect(uri).toBe(oeUri);
    return index.upsertFile(uri, 2, parse(OE, uri), OE, ModificationSource.DidChange);
  });

  await index.upsertFile(oaUri, 1, parse(OA, oaUri), OA, ModificationSource.DidOpen);
  await index.upsertFile(oeUri, 1, parse(OE, oeUri), OE, ModificationSource.DidOpen);
  await index.ensureDependenciesResolved(oeUri);
  // What the document handler does after oa.pike's upsert lands.
  await index.upsertFile(oaUri, 2, parse(OA, oaUri), OA, ModificationSource.DidChange);
  index.rewireDependents(oaUri);
  // The rewire this test depends on: oe's entry stays, its table is gone.
  expect(index.getFile(oeUri)).toBeDefined();
  expect(index.getSymbolTable(oeUri)).toBeNull();

  const result = await index.resolveCrossFileDefinition(oeUri, 1, 25);
  expect(result?.uri).toBe(oaUri);
  expect(result?.decl.nameRange.start.line).toBe(1);
});

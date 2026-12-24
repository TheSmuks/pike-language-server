/**
 * Completion offers every member that Go to Definition finds (#280).
 *
 * Runs tools/lsp-audit/completion-parity-sweep.ts over corpus/files: wherever
 * definition resolves the `name` of `expr->name` or `expr.name`, completion at
 * that place must contain it, in the finished file and while it is typed.
 *
 * tools/lsp-audit/completion-parity-known.json lists the misses that are
 * accepted for now. It may only get shorter: a miss that is not listed fails,
 * and so does a listed one that no longer misses.
 */

import { beforeAll, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createTestServer } from "../lsp/helpers";
import { pikeAvailable } from "../helpers/pikeAvailable";
import { initParser } from "../../server/src/parser";
import { allAccesses, chunksOf, missesOf, sweepFile, type Client, type Row } from "../../tools/lsp-audit/completion-parity-sweep";
import known from "../../tools/lsp-audit/completion-parity-known.json";

const CORPUS = resolve(import.meta.dir, "../../corpus/files");
/** Accesses with a definition when the sweep was written; fewer means it checks less. */
const CHECKED_MIN = 109;
const ACCESSES_PER_FILE_MAX = 1_000;

describe.skipIf(!pikeAvailable)("completion parity with definition on the corpus", () => {
  let rows: Row[];

  beforeAll(async () => {
    await initParser();
    const server = await createTestServer({ rootUri: pathToFileURL(CORPUS).href });
    try {
      const client: Client = {
        request: (method, params) => server.client.sendRequest(method, params),
        notify: (method, params) => { void server.client.sendNotification(method, params); },
      };
      rows = [];
      for (const ofFile of chunksOf(allAccesses(CORPUS), ACCESSES_PER_FILE_MAX)) rows.push(...await sweepFile(client, CORPUS, ofFile));
    } finally {
      await server.teardown();
    }
  }, 120_000);

  test("the sweep checks the accesses it should", () => {
    const checked = rows.filter(row => row.target !== null && !row.isHidden);
    expect(checked.length).toBeGreaterThanOrEqual(CHECKED_MIN);
    expect(checked.every(row => row.probes.length === 4)).toBe(true);
  });

  test("completion misses only what is listed as known", () => {
    expect(missesOf(rows).sort()).toEqual([...known].sort());
  });
});

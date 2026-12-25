/**
 * Definition, hover and completion know what a function says about the
 * receiver of a member access (#313, ADR 0067).
 *
 * Runs tools/lsp-audit/flow-typing-sweep.ts over corpus/files. Each of the
 * three shapes must be there: a sweep that finds no access finds no miss.
 */

import { beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createTestServer } from "../lsp/helpers";
import { initParser } from "../../server/src/parser";
import { chunksOf, type Client } from "../../tools/lsp-audit/completion-parity-sweep";
import { allFlowAccesses, sweepFlow, type FlowRow } from "../../tools/lsp-audit/flow-typing-sweep";

const CORPUS = resolve(import.meta.dir, "../../corpus/files");
/** Accesses of each shape when this was written; fewer means it checks less. */
const ACCESSES_MIN: Record<FlowRow["said"], number> = { assignment: 60, check: 1, key: 6 };

const ACCESSES_PER_FILE_MAX = 1_000;

let rows: FlowRow[];
beforeAll(async () => {
  await initParser();
  const server = await createTestServer({ rootUri: pathToFileURL(CORPUS).href });
  try {
    const client: Client = {
      request: (method, params) => server.client.sendRequest(method, params),
      notify: (method, params) => { void server.client.sendNotification(method, params); },
    };
    rows = [];
    for (const ofFile of chunksOf(allFlowAccesses(CORPUS), ACCESSES_PER_FILE_MAX)) rows.push(...await sweepFlow(client, CORPUS, ofFile));
  } finally {
    await server.teardown();
  }
}, 120_000);

test.each(Object.entries(ACCESSES_MIN))("the sweep checks accesses of the shape %s", (shape, count) => {
  expect(rows.filter(({ said }) => said === shape).length).toBeGreaterThanOrEqual(count);
});

test("no answer is missing or wrong", () => {
  expect(rows.filter(({ verdicts }) => verdicts.length > 0).map(({ key, verdicts }) => ({ key, verdicts }))).toEqual([]);
});

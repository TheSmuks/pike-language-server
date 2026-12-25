/**
 * Under `#pragma strict_types` an unused local with a value is a Warning, with
 * an error in the file and without (#369). Pike prints no warnings beside an
 * error, so only the server's own finding is left then, and it was a Hint.
 *
 * Which variables Pike warns about is compared in lint.test.ts.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { DiagnosticSeverity } from "vscode-languageserver/node";
import { LiveDiagnostics } from "../helpers/liveQuickFixes";
import { pikeAvailable } from "../helpers/pikeAvailable";
import { createTestServer, type TestServer } from "./helpers";

describe.skipIf(!pikeAvailable)("an unused local under #pragma strict_types", () => {
  let server: TestServer;
  let live: LiveDiagnostics;
  beforeAll(async () => {
    server = await createTestServer({ initializationOptions: { diagnosticDebounceMs: 1 } });
    live = new LiveDiagnostics(server, () => true);
  });
  afterAll(async () => { await server.teardown(); });

  test.each([["without an error", "0"], ["beside an error", "nope"]])("is one Warning %s", async (name, value) => {
    const found = await live.open(`file:///test/strict-${name.replaceAll(" ", "-")}.pike`,
      `#pragma strict_types\nint main() {\n  int n = 1;\n  int m;\n  return ${value};\n}\n`);
    const unused = found.filter(({ code }) => code === "unused-local");
    expect(unused.map(({ range, severity }) => [range.start.line, severity])).toEqual([
      [2, DiagnosticSeverity.Warning], [3, DiagnosticSeverity.Warning],
    ]);
    expect(found.some(({ code }) => code === "undefined-identifier")).toBe(value === "nope");
  });
});

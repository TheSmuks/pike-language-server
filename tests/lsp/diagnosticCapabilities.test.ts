/**
 * A client gets the fields it announced and no others (LSP 3.17,
 * PublishDiagnosticsClientCapabilities). The program has an unused name, whose
 * tag and link a client may or may not know.
 */
import { describe, expect, test } from "bun:test";
import type { Diagnostic, PublishDiagnosticsClientCapabilities } from "vscode-languageserver-protocol";
import { LiveDiagnostics } from "../helpers/liveQuickFixes";
import { pikeAvailable } from "../helpers/pikeAvailable";
import { createTestServer } from "./helpers";

const SOURCE = "int twice(int spare) { return 2; }\n";

async function published(publishDiagnostics: PublishDiagnosticsClientCapabilities): Promise<Diagnostic> {
  const server = await createTestServer({ publishDiagnostics, initializationOptions: { diagnosticDebounceMs: 1 } });
  const diagnostics = await new LiveDiagnostics(server, () => true).open("file:///capabilities/a.pike", SOURCE);
  await server.teardown();
  expect(diagnostics).toHaveLength(1);
  return diagnostics[0]!;
}

describe.skipIf(!pikeAvailable)("fields of a published diagnostic", () => {
  test("a client that announced nothing gets the plain diagnostic", async () => {
    const { tags, codeDescription, relatedInformation, code } = await published({});
    expect({ tags, codeDescription, relatedInformation }).toEqual({ tags: undefined, codeDescription: undefined, relatedInformation: undefined });
    expect(code).toBe("unused-parameter");
  });

  test("each field comes with its own capability", async () => {
    const linked = await published({ codeDescriptionSupport: true });
    expect(linked.codeDescription?.href).toEndWith("/unused-parameter.md");
    expect(linked.tags).toBeUndefined();
    const tagged = await published({ tagSupport: { valueSet: [1] } });
    expect(tagged.tags).toEqual([1]);
    expect(tagged.codeDescription).toBeUndefined();
  });

  test("a tag the client did not name is left out", async () => {
    expect((await published({ tagSupport: { valueSet: [2] } })).tags).toBeUndefined();
  });
});

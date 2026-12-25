/** docs/other-editors.md lists what the server announces (scripts/capability-table.ts). */

import { describe, expect, test } from "bun:test";
import { buildServerCapabilities } from "../../server/src/serverCapabilities";
import { capabilityTable, stalePage, withTable } from "../../scripts/capability-table";

describe("the capability table of docs/other-editors.md", () => {
  test("is current; if not, run: bun scripts/capability-table.ts", () => {
    expect(stalePage()).toBeNull();
  });

  test("follows the server: a new trigger character makes the page stale, a removed feature leaves it", () => {
    const capabilities: any = structuredClone(buildServerCapabilities().capabilities);
    capabilities.completionProvider.triggerCharacters.push("@");
    delete capabilities.hoverProvider;
    const table = capabilityTable(capabilities);
    expect(table).toContain("after `.` `>` `:` `!` `\"` `@`");
    expect(table).not.toContain("textDocument/hover");
  });

  test("the rows for document updates and file operations follow their values", () => {
    const capabilities: any = structuredClone(buildServerCapabilities().capabilities);
    expect(capabilityTable(capabilities)).toContain("| Document updates | `textDocument/didChange` | changed parts only |");
    expect(capabilityTable(capabilities)).toContain("`workspace/didRenameFiles`");
    capabilities.textDocumentSync.change = 1;
    capabilities.workspace = { fileOperations: {} };
    const table = capabilityTable(capabilities);
    expect(table).toContain("| Document updates | `textDocument/didChange` | whole file |");
    expect(table).not.toContain("workspace/didRenameFiles");

    capabilities.workspace = { fileOperations: { didDelete: {} } };
    expect(() => capabilityTable(capabilities)).toThrow("describe workspace.fileOperations.didDelete");
    capabilities.workspace = { textDocumentContent: {} };
    expect(() => capabilityTable(capabilities)).toThrow("describe workspace.textDocumentContent");
    capabilities.workspace = {};
    capabilities.textDocumentSync.change = 7;
    expect(() => capabilityTable(capabilities)).toThrow("textDocumentSync.change 7");
  });

  test("refuses a capability nobody described, and a page without its markers", () => {
    expect(() => capabilityTable({ colorProvider: true })).toThrow("describe colorProvider");
    expect(() => withTable("# A page", "")).toThrow("lost the markers");
  });
});

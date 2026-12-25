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
    expect(table).toContain("after `.` `>` `:` `!` `@`");
    expect(table).not.toContain("textDocument/hover");
  });

  test("refuses a capability nobody described, and a page without its markers", () => {
    expect(() => capabilityTable({ colorProvider: true })).toThrow("describe colorProvider");
    expect(() => withTable("# A page", "")).toThrow("lost the markers");
  });
});

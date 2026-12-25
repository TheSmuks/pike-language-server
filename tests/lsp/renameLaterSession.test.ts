/**
 * A server that starts from the cache of an earlier session answers a rename
 * like one that starts without.
 *
 * It restores the workspace as stubs, entries without a symbol table. The scan
 * skips a file that has an entry, so a name reached without an `inherit` edge
 * (through a module, a path or `#if constant()`) was renamed in the open file
 * and in the declaration only. Pike 8.0.1116 then fails, or takes the other
 * branch of the `#if` and exits with 0.
 *
 * Each case is a workspace of tests/fixtures/rename, whose programs the rename
 * sweep runs. `at` is where the rename starts, in the only open file.
 */

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { readWorkspace, sessionsIn, type AuditSession } from "../../tools/lsp-audit/audit-session";

const FIXTURES = join(import.meta.dir, "../fixtures/rename");

const CASES: Array<[name: string, fixture: string, file: string, at: [number, number], places: string[]]> = [
  ["Module.member, from the declaration", "module-member", "Lib.pmod", [1, 5], ["Lib.pmod:1:5", "Lib.pmod:2:22", "main.pike:1:35"]],
  ["Module.member, from the use", "module-member", "main.pike", [1, 35], ["Lib.pmod:1:5", "Lib.pmod:2:22", "main.pike:1:35"]],
  [".Module.member", "module-directory", "Kit.pmod/Tools.pmod", [2, 5],
    ["Kit.pmod/Shape.pike:2:35", "Kit.pmod/Tools.pmod:2:5", "Kit.pmod/Tools.pmod:3:21"]],
  ["#if constant(Module.member)", "if-constant-of-module", "Feat.pmod", [1, 10], ["Feat.pmod:1:10", "main.pike:1:19"]],
];

async function rename(session: AuditSession, file: string, [line, column]: [number, number]): Promise<string[] | string> {
  try {
    const { changes } = await session.request("textDocument/rename", file, {
      position: { line: line - 1, character: column - 1 }, newName: "zqRenamed",
    }) as { changes: Record<string, Array<{ range: { start: { line: number; character: number } } }>> };
    return Object.entries(changes).flatMap(([uri, edits]) =>
      edits.map(({ range: { start: at } }) => `${session.fileOf(uri)}:${at.line + 1}:${at.character + 1}`)).sort();
  } catch (error) {
    return (error as Error).message;
  }
}

describe("a rename in a second session", () => {
  const inLaterSession = async <T>(fixture: string, file: string, run: (session: AuditSession) => Promise<T>): Promise<T> => {
    const sessions = await sessionsIn("later", readWorkspace(join(FIXTURES, fixture)));
    try {
      const session = await sessions.open(file);
      try { return await run(session); } finally { await session.close(); }
    } finally {
      await sessions.dispose();
    }
  };

  for (const [name, fixture, file, at, places] of CASES) {
    test(name, async () => {
      expect(await inLaterSession(fixture, file, session => rename(session, file, at))).toEqual(places);
    });
  }

  test("(program)\"file\" with an untyped receiver is refused like in the first one", async () => {
    expect(await inLaterSession("program-by-path", "a.pike", session => rename(session, "a.pike", [1, 5])))
      .toMatch(/^main\.pike:4:59 may name this "base_total" too/);
  });
});

/**
 * A workspace of two folders (#291): names of one resolve from the other, in
 * both directions, and what searches the workspace searches both.
 *
 * Pike is the judge: the first test runs the two programs with both folders on
 * the module, include and program paths, and each works only so. Every case then
 * runs with the folders in either order, on a server that has only the program
 * open, or only the file with the declaration.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { readWorkspace } from "../../tools/lsp-audit/audit-session";
import { namesIn } from "../../tools/lsp-audit/rename-answers";
import { initParser } from "../../server/src/parser";
import { getCachePath } from "../../server/src/features/cachePaths";
import { DIRECTIONS, fileOf, pikeRuns, placeOf, textOf, twoFolders, uriOf } from "../helpers/twoFolders";
import { pikeAvailable } from "../helpers/pikeAvailable";
import { createTestServer, type TestServer } from "./helpers";

interface Location { uri: string; range: { start: { line: number; character: number } } }
interface Diagnostic { message: string; range: Location["range"] }

let root: string;
beforeAll(async () => { root = twoFolders(); await initParser(); });
afterAll(() => { rmSync(root, { recursive: true, force: true }); });

const folders = (...names: readonly string[]): string[] => names.map((name) => join(root, name));

test.skipIf(!pikeAvailable)("Pike runs each program with both folders on its paths, and neither with its own alone", () => {
  for (const { own, other, program } of DIRECTIONS) {
    expect(pikeRuns(folders(own, other), join(root, program))).toMatchObject({ status: 0 });
    expect(pikeRuns(folders(own), join(root, program)).status).not.toBe(0);
  }
});

const ORDERS = [["ws", "ws2"], ["ws2", "ws"]] as const;

for (const order of ORDERS) {
  for (const { own, other, program, prefix } of DIRECTIONS) {
    describe(`folders ${order.join(", ")}: ${program}`, () => {
      const Prefix = prefix[0].toUpperCase() + prefix.slice(1);
      let server: TestServer;
      let text: string;
      let published: Diagnostic[][];
      /** Without what the server before it left in the cache of these folders. */
      const start = async (initializationOptions: object): Promise<void> => {
        rmSync(getCachePath(folders(...order)), { recursive: true, force: true });
        server = await createTestServer({ workspaceFolders: folders(...order), initializationOptions: { ...initializationOptions } });
      };

      const open = (file: string): string => server.openDoc(uriOf(root, file), textOf(root, file));
      const ask = <T>(method: string, file: string, word: string, params: object = {}, nth = 0): Promise<T> =>
        server.client.sendRequest(method, {
          textDocument: { uri: uriOf(root, file) }, position: placeOf(textOf(root, file), word, nth), ...params,
        });
      const labelsAfter = async (written: string): Promise<string[]> => {
        const before = text.slice(0, text.indexOf(written) + written.length).split("\n");
        expect(before.at(-1)).toEndWith(written);
        const answer = await server.client.sendRequest<{ items: { label: string }[] }>("textDocument/completion", {
          textDocument: { uri: uriOf(root, program) }, position: { line: before.length - 1, character: before[before.length - 1].length },
        });
        return answer.items.map(({ label }) => label);
      };

      describe("with the program open", () => {
        beforeAll(async () => {
          await start({ diagnosticDebounceMs: 1 });
          published = [];
          server.client.onNotification("textDocument/publishDiagnostics", (params: { uri: string; diagnostics: Diagnostic[] }) => {
            if (params.uri === uriOf(root, program)) published.push(params.diagnostics);
          });
          text = textOf(root, program);
          open(program);
        });
        afterAll(async () => { await server.teardown(); });

        test("Go to Definition leads into the other folder from every name it declares", async () => {
          const names = namesIn(readWorkspace(root), program).filter(({ name }) => name.toLowerCase().startsWith(prefix));
          expect(names.length).toBeGreaterThan(15);
          const elsewhere: string[] = [];
          for (const { name, at } of names) {
            const target = await server.client.sendRequest<Location | null>("textDocument/definition",
              { textDocument: { uri: uriOf(root, program) }, position: at });
            if (!target || !fileOf(root, target.uri).startsWith(`${other}/`)) elsewhere.push(`${name}:${at.line + 1}`);
          }
          expect(elsewhere).toEqual([]);
        });

        test("the include, the inherited program and the import lead there too", async () => {
          const links = await server.client.sendRequest<{ target: string }[]>("textDocument/documentLink",
            { textDocument: { uri: uriOf(root, program) } });
          expect(links.map(({ target }) => fileOf(root, target))).toContain(`${other}/${prefix}.h`);
          const inherited = await ask<Location>("textDocument/definition", program, `${prefix}_base`);
          expect(fileOf(root, inherited.uri)).toBe(`${other}/${prefix}_base.pike`);
          const imported = await ask<Location>("textDocument/definition", program, `${Prefix}Tools`);
          expect(fileOf(root, imported.uri)).toBe(`${other}/${Prefix}Tools.pmod`);
        });

        test("a name that both folders have means the one in the program's own", async () => {
          const target = await ask<Location>("textDocument/definition", program, "common_version");
          expect(fileOf(root, target.uri)).toBe(`${own}/Common.pmod`);
        });

        test("hover shows the declaration", async () => {
          const shown: string[] = [];
          for (const name of [`${prefix}_name`, `${prefix}_sum`, `${prefix}_greeting`, `${prefix}_grow`]) {
            const hover = await ask<{ contents: { value: string } } | null>("textDocument/hover", program, name);
            if (hover?.contents.value.includes(`${name}(`)) shown.push(name);
          }
          expect(shown).toEqual([`${prefix}_name`, `${prefix}_sum`, `${prefix}_greeting`, `${prefix}_grow`]);
        });

        test("completion offers the members, and the inherited, imported and included names", async () => {
          expect(await labelsAfter(`${Prefix}.`)).toContain(`${prefix}_greeting`);
          expect(await labelsAfter("box->")).toContain(`${prefix}_grow`);
          const bare = await labelsAfter("  return ");
          for (const name of [`${prefix}_sum`, `${prefix}_header`]) expect(bare).toContain(name);
          expect(await labelsAfter("::")).toContain(`${prefix}_name`);
        });

        test("the parts of a module folder that both have are one module", async () => {
          const part = prefix === "beta" ? "Server" : "Client";
          expect(fileOf(root, (await ask<Location>("textDocument/definition", program, part)).uri)).toBe(`${other}/Net.pmod/${part}.pmod`);
          expect(await labelsAfter("Net.")).toEqual(expect.arrayContaining(["Client", "Server"]));
        });

        test.skipIf(!pikeAvailable)("no diagnostics, as Pike has none", async () => {
          const deadline = Date.now() + 15_000;
          // The parse result first, then the compiler's.
          while (published.length < 2 && Date.now() < deadline) await new Promise((next) => setTimeout(next, 20));
          expect(published.length).toBeGreaterThanOrEqual(2);
          expect(published.at(-1)?.map(({ message }) => message)).toEqual([]);
        });
      });

      describe("with only the declaration open", () => {
        const module = `${other}/${Prefix}.pmod`;
        beforeAll(async () => {
          await start({ diagnosticMode: "off" });
          open(module);
        });
        afterAll(async () => { await server.teardown(); });

        test("a workspace symbol of either folder is found", async () => {
          for (const file of [`${prefix}_title`, `${prefix === "beta" ? "alpha" : "beta"}_title`]) {
            const found = await server.client.sendRequest<{ name: string }[]>("workspace/symbol", { query: file });
            expect(found.map(({ name }) => name)).toEqual([file]);
          }
        });

        test("Find References lists the use in the other folder", async () => {
          const found = await ask<Location[]>("textDocument/references", module, `${prefix}_greeting`, { context: { includeDeclaration: true } });
          expect(found.map(({ uri }) => fileOf(root, uri)).sort()).toEqual([module, program].sort());
        });

        test("rename edits both folders", async () => {
          const { changes } = await ask<{ changes: Record<string, unknown[]> }>("textDocument/rename", module, `${prefix}_grow`, { newName: "enlarge" });
          expect(Object.entries(changes).map(([uri, edits]) => [fileOf(root, uri), edits.length]).sort())
            .toEqual([[module, 1], [program, 3]].sort());
        });

        test("the call hierarchy has the caller in the other folder", async () => {
          const [item] = await ask<object[]>("textDocument/prepareCallHierarchy", module, `${prefix}_greeting`);
          const calls = await server.client.sendRequest<{ from: { uri: string; name: string } }[]>("callHierarchy/incomingCalls", { item });
          expect(calls.map(({ from }) => `${fileOf(root, from.uri)} ${from.name}`)).toEqual([`${program} main`]);
        });

        test("the reference lens counts the use in the other folder", async () => {
          const lenses = await server.client.sendRequest<{ range: Location["range"] }[]>("textDocument/codeLens", { textDocument: { uri: uriOf(root, module) } });
          const { line } = placeOf(textOf(root, module), `${prefix}_greeting`);
          const lens = lenses.find(({ range }) => range.start.line === line);
          const resolved = await server.client.sendRequest<{ command: { title: string } }>("codeLens/resolve", lens);
          expect(resolved.command.title).toMatch(/^1 reference/);
        });
      });
    });
  }
}

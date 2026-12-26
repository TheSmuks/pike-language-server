/**
 * Every diagnostic has a stable code, and every code a page (ADR 0052, #284).
 *
 * The code of a compiler diagnostic was its line number. Now it names the
 * family of the message. Three readers check that:
 *
 *  - the pages in docs/diagnostics: `pike` compiles the example of each and
 *    must print the message on the page, and the server must give it that code;
 *  - the goldens of the parser and lint diagnostics;
 *  - tools/lsp-audit/diagnostics-sweep.ts, which opens the corpus on a server
 *    and reads the wording of each message without the server's table. The
 *    pairs it finds are listed in diagnostic-families.json beside it.
 */

import { beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DiagnosticTag } from "vscode-languageserver-types";
import { COMPILER_CODES, DIAGNOSTIC_CODES, SERVER_CODES, compilerCode, diagnosticPage } from "../../server/src/features/diagnosticCodes";
import { indexText, readIndex, readPages } from "../../scripts/diagnostics-index";
import { compileAll, LiveDiagnostics, runPike, type PikeMessage } from "../helpers/liveQuickFixes";
import { inOwnFolder } from "../helpers/programFolders";
import { MISTAKES } from "../fixtures/mistakes";
import { createTestServer } from "../lsp/helpers";
import { pikeAvailable } from "../helpers/pikeAvailable";
import { GOLDEN_DIR, produceDiagnostics, readGolden } from "../../tools/pike-oracle/src/diagnosticsGolden";
import { NUMBERED, families, sweepDiagnostics, type Row } from "../../tools/lsp-audit/diagnostics-sweep";
import knownFamilies from "../../tools/lsp-audit/diagnostic-families.json";

const ROOT = resolve(import.meta.dir, "..", "..");
/** Diagnostics on the corpus when the sweep was written, with room for another Pike. */
const DIAGNOSTICS_MIN = 200;
/** Codes with a page and no program that shows them: notices about the server's own work. */
const WITHOUT_EXAMPLE = ["compile-timeout", "diagnostics-pending", "file-not-compiled", "file-not-parsed", "pike-warning", "roxen-name", "too-many-problems", "unused-suppression"];

const pages = readPages();
const isServerCode = (code: string): boolean => (SERVER_CODES as readonly string[]).includes(code);

describe("pages", () => {
  test("every code has a page and every page has a code", () => {
    expect(pages.map(page => page.code)).toEqual([...DIAGNOSTIC_CODES]);
  });

  test("a code links to its page in the repository", () => {
    const prefix = "https://github.com/TheSmuks/pike-language-server/blob/main/";
    for (const code of DIAGNOSTIC_CODES) {
      expect(code).toMatch(/^[a-z]+(?:-[a-z]+)*$/);
      expect(diagnosticPage(code)).toStartWith(prefix);
      expect(existsSync(join(ROOT, diagnosticPage(code).slice(prefix.length)))).toBe(true);
    }
  });

  test("the index lists the pages as they are", () => {
    expect(readIndex(), "Run: bun run scripts/diagnostics-index.ts").toBe(indexText(pages));
  });

  test("every page has a message and an example, except the notices", () => {
    const bare = pages.filter(page => !page.message || !page.example).map(page => page.code);
    expect(bare).toEqual(WITHOUT_EXAMPLE);
  });

  test("the server says what its pages quote", async () => {
    const shown = pages.filter(page => isServerCode(page.code) && page.example);
    expect(shown.length).toBe(3);
    for (const page of shown) {
      const { diagnostics } = await produceDiagnostics(`${page.example}\n`, "file:///page.pike");
      expect(diagnostics.map(({ code, message }) => ({ code, message }))).toEqual([{ code: page.code, message: page.message! }]);
      const { diagnostics: after } = await produceDiagnostics(`${page.corrected}\n`, "file:///page.pike");
      expect(after).toEqual([]);
    }
  });
});

describe.skipIf(!pikeAvailable)("the examples on the pages", () => {
  const compiled = pages.filter(page => !isServerCode(page.code) && page.example);
  const corrected = compiled.filter(page => page.corrected);
  let before: PikeMessage[][];
  let after: PikeMessage[][];

  beforeAll(async () => {
    before = (await runPike(compiled.map(page => inOwnFolder(`${page.example}\n`, page.files)))).map(({ messages }) => messages);
    after = await compileAll(corrected.map(page => `${page.corrected}\n`));
  });

  const codeOf = ({ message, severity }: PikeMessage): string => compilerCode(message, severity);

  test("pike prints the message on the page, and it has the code of the page", () => {
    const printed = compiled.map((page, i) => {
      const quoted = before[i].find(message => page.wordings.includes(message.message.trim()));
      return { code: quoted && codeOf(quoted), page: page.code };
    });
    expect(printed.filter(({ code, page }) => code !== page)).toEqual([]);
    expect(compiled.length).toBe(DIAGNOSTIC_CODES.length - SERVER_CODES.length - 1);
  });

  test("the server publishes the code of the page", async () => {
    const server = await createTestServer({ initializationOptions: { diagnosticDebounceMs: 1 } });
    const live = new LiveDiagnostics(server);
    const other: string[] = [];
    for (const page of compiled) {
      const { source, file } = inOwnFolder(`${page.example}\n`, page.files);
      const published = await live.open(pathToFileURL(file).href, source);
      if (!published.some(({ code }) => code === page.code)) other.push(`${page.code}: ${published.map(({ code }) => code)}`);
    }
    await server.teardown();
    expect(other).toEqual([]);
  }, 60_000);

  test("no message of the programs with mistakes is generic", async () => {
    const said = await runPike(MISTAKES.map(({ source, files }) => inOwnFolder(source, files)));
    const messages = said.flatMap(program => program.messages);
    expect(messages.length).toBeGreaterThan(200);
    const joined = /^(?:Expected: |Got     : |Index   : |Indexed module was: |Function type:|Opening '\{')/;
    expect(messages.filter(message => !joined.test(message.message) && codeOf(message).startsWith("pike-"))).toEqual([]);
  });

  test("the corrected examples compile", () => {
    const wrong = corrected.flatMap((page, i) => after[i]
      .filter(message => message.severity === "error" || codeOf(message) === page.code)
      .map(({ message }) => `${page.code}: ${message}`));
    expect(wrong).toEqual([]);
  });

  test("no message belongs to two codes", () => {
    const patterns = Object.entries(COMPILER_CODES);
    const twice = before.flat().map(({ message }) => ({
      message, codes: patterns.filter(([, pattern]) => pattern.test(message.trim())).map(([code]) => code),
    })).filter(({ codes }) => codes.length > 1);
    expect(twice).toEqual([]);
  });
});

test("the goldens have codes that exist", () => {
  const golden = readdirSync(GOLDEN_DIR).flatMap(file => readGolden(file)!.diagnostics);
  expect(golden.length).toBeGreaterThan(DIAGNOSTICS_MIN);
  expect(golden.filter(({ code }) => !DIAGNOSTIC_CODES.includes(String(code)))).toEqual([]);
});

describe.skipIf(!pikeAvailable)("codes on the corpus", () => {
  let rows: Row[];
  beforeAll(async () => { rows = await sweepDiagnostics(resolve(ROOT, "corpus/files"), 2); }, 120_000);

  test("no code is a number, and none is generic", () => {
    expect(rows.length).toBeGreaterThan(DIAGNOSTICS_MIN);
    expect(rows.filter(row => NUMBERED.test(String(row.code)))).toEqual([]);
    expect(rows.filter(row => String(row.code).startsWith("pike-"))).toEqual([]);
  });

  test("the same message has one code on every line", () => {
    const codes = new Map<string, Set<unknown>>();
    for (const { message, code } of rows) codes.set(String(message), (codes.get(String(message)) ?? new Set()).add(code));
    const lines = new Set(rows.filter(row => row.message === "Unused local variable result.").map(row => `${row.file}:${row.range.start.line}`));
    expect(lines.size).toBeGreaterThan(1);
    expect([...codes].filter(([, of]) => of.size > 1)).toEqual([]);
  });

  test("each code links to its page", () => {
    for (const row of rows) expect(row.codeDescription).toEqual({ href: diagnosticPage(String(row.code)) });
  });

  test("every unused name is marked once, on the name, and faded (#286)", () => {
    const unused = rows.filter(({ code }) => code === "unused-local" || code === "unused-private");
    expect(unused.length).toBeGreaterThan(DIAGNOSTICS_MIN / 2);
    const names = unused.map(row => {
      const text = readFileSync(resolve(ROOT, "corpus/files", row.file), "utf8").split("\n")[row.range.start.line];
      return { row, marked: text.slice(row.range.start.character, row.range.end.character) };
    });
    expect(names.filter(({ row, marked }) => !/^`?\w+$/.test(marked) || !String(row.message).includes(marked))).toEqual([]);
    expect(unused.filter(({ tags }) => !tags?.includes(DiagnosticTag.Unnecessary))).toEqual([]);
    const places = unused.map(({ file, range }) => `${file}:${range.start.line}:${range.start.character}`);
    expect(new Set(places).size).toBe(places.length);
  });

  test("there is one code for each family of messages", () => {
    const found = Object.fromEntries(Object.entries(families(rows)).map(([code, counts]) => [code, Object.keys(counts).sort()]));
    expect(found).toEqual(knownFamilies);
    const pikeSays = Object.values(found).map(texts => texts.filter(text => text.startsWith("pike: ") && !text.endsWith(" was here.")));
    expect(pikeSays.filter(texts => texts.length > 1)).toEqual([]);
  });
});

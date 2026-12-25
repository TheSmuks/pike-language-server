/**
 * The strict types preview (ADR 0061, #292): what `#pragma strict_types` would
 * add to a file, on the lines of the file, beside its diagnostics.
 *
 * How: a `pike` process of its own compiles each file with the pragma as its
 * first line and is the oracle for the preview (strict-types-against-pike.ts).
 * How often a file is compiled is counted by the file itself: a compile-time
 * assertion in it writes a character to a log.
 */

import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DiagnosticSeverity, type CodeAction, type Diagnostic } from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import { capDiagnostics, computeContentHash, publishable } from "../../server/src/features/diagnosticUtils";
import { PREVIEW_SOURCE } from "../../server/src/features/diagnosticFindings";
import { INSERT_PRAGMA_KIND, insertPragmaAction, PREVIEW_START, type StrictTypesPreview } from "../../server/src/features/strictTypesPreview";
import { auditStrictTypes, mistakesOf, strictTypesReport, withoutPragma } from "../../tools/lsp-audit/strict-types-against-pike";
import { pikeFiles } from "../../tools/lsp-audit/definition-judge";
import { textOnDisk } from "../../tools/lsp-audit/diagnostics-sweep";
import { MISTAKES } from "../fixtures/mistakes";
import { STRICT_PROGRAMS } from "../fixtures/strictTypes";
import { applyAction, codeActionsFor, LiveDiagnostics, runPike } from "../helpers/liveQuickFixes";
import { pikeAvailable } from "../helpers/pikeAvailable";
import { programTree } from "../helpers/programFolders";
import { createTestServer, type TestServer } from "./helpers";

const CORPUS = resolve(import.meta.dir, "../../corpus/files");
const PRAGMA = "#pragma strict_types";
const INDEXES_MIXED = "mixed box;\nint open() { return box->lid; }\n";
const isPreview = ({ source }: Diagnostic): boolean => source === PREVIEW_SOURCE;

// ---------------------------------------------------------------------------
// The same as pike
// ---------------------------------------------------------------------------

describe.skipIf(!pikeAvailable)("the preview is what `pike` prints more with the pragma", () => {
  test.each([
    ["the corpus without its pragmas", () => CORPUS, "warning", 200, false],
    ["programs with a trap", () => programTree(STRICT_PROGRAMS), "hint", 70, true],
    ["programs with a mistake", () => programTree(MISTAKES), "warning", 3, true],
  ] as const)("%s", async (_name, rootOf, level, printedMin, asTheyAre) => {
    const audit = await auditStrictTypes(rootOf(), 2, level, { asTheyAre });
    // The report names each line that differs.
    expect(mistakesOf(audit) === 0 ? "" : strictTypesReport(audit)).toBe("");
    expect(audit.printed).toBeGreaterThan(printedMin);
    expect(audit.tooMany).toBe(0);
  }, 90_000);
});

// ---------------------------------------------------------------------------
// What the user sees
// ---------------------------------------------------------------------------

async function withServer(
  options: Record<string, unknown>, use: (live: LiveDiagnostics, server: TestServer) => Promise<void>,
): Promise<void> {
  const server = await createTestServer({ initializationOptions: { diagnosticDebounceMs: 1, ...options } });
  try {
    await use(new LiveDiagnostics(server, () => true), server);
  } finally {
    await server.teardown();
  }
}

const setting = (server: TestServer, values: Record<string, unknown>): void =>
  void server.client.sendNotification("workspace/didChangeConfiguration", { settings: { pike: { languageServer: values } } });

/** A file that counts its compiles. */
function countingFile(before = ""): { uri: string; source: string; compiles: () => number } {
  const folder = mkdtempSync(join(tmpdir(), "strict-count-"));
  const log = join(folder, "log");
  return {
    uri: pathToFileURL(join(folder, "counting.pike")).href,
    source: `${before}${INDEXES_MIXED}int f() { _Static_assert(Stdio.append_file("${log}", "x"), "x"); return 0; }\n`,
    compiles: () => existsSync(log) ? readFileSync(log, "utf8").length : 0,
  };
}

describe.skipIf(!pikeAvailable)("a message of the preview", () => {
  test.each([["hint", DiagnosticSeverity.Hint], ["warning", DiagnosticSeverity.Warning]] as const)(
    "says that it is one, with the severity %s", async (level, severity) => {
      await withServer({ strictTypesPreview: level }, async live => {
        const found = await live.open("file:///strict/shown.pike", INDEXES_MIXED);
        const preview = found.filter(isPreview);
        expect(preview.map(({ code }) => code)).toContain("indexing-mixed");
        // What asks for Pike's own messages by this name does not get these.
        expect(preview.map(({ source }) => source)).not.toContain("pike");
        expect(preview.every(({ message }) => String(message).startsWith(PREVIEW_START))).toBe(true);
        expect(new Set(preview.map(diagnostic => diagnostic.severity))).toEqual(new Set([severity]));
        expect(new Set(preview.map(({ range }) => range.start.line))).toEqual(new Set([1]));
      });
    });

  test("stands in place of the lint finding about the same name", async () => {
    await withServer({ strictTypesPreview: "warning" }, async live => {
      const found = await live.open("file:///strict/once.pike", "int f() { int idle = 1; return 0; }\n");
      expect(found.map(({ code, source }) => [code, source])).toEqual([["unused-local", PREVIEW_SOURCE]]);
    });
  });

  test("does not repeat what Pike says about a deprecated value without the pragma, and only says more often with it", async () => {
    await withServer({ strictTypesPreview: "warning" }, async (live, server) => {
      const uri = "file:///strict/repeats.pike";
      const source = "__deprecated__ int old = 1;\nint f() { return old + old; }\n";
      const [plain, strict] = (await runPike([{ source }, { source: `${PRAGMA}\n${source}` }])).map(({ messages }) => messages.map(({ message }) => message));
      expect(strict.length).toBeGreaterThan(plain.length);
      expect(new Set(strict)).toEqual(new Set(plain));
      expect((await live.open(uri, source)).filter(isPreview)).toEqual([]);
      // Pike's output would not stay the same, so the pragma is not offered.
      expect((await codeActionsFor(server, uri, [], ["source"])).filter(({ kind }) => kind === INSERT_PRAGMA_KIND)).toEqual([]);
    });
  });

  test("follows diagnosticSeverity and suppression comments by its code", async () => {
    await withServer({ strictTypesPreview: "warning", diagnosticSeverity: { "indexing-mixed": "off", "wrong-return-type": "information" } }, async live => {
      const found = await live.open("file:///strict/severity.pike", INDEXES_MIXED);
      expect(found.map(({ code, severity }) => [code, severity])).toEqual([["wrong-return-type", DiagnosticSeverity.Information]]);
      const suppressed = INDEXES_MIXED.replace("\n", "\n// pike-lsp: ignore-next-line wrong-return-type\n");
      // Nor is the comment reported as one that suppresses nothing.
      expect(await live.open("file:///strict/suppressed.pike", suppressed)).toEqual([]);
    });
  });

  test("has a quick fix that suppresses it, and none that needs the message to be real", async () => {
    await withServer({ strictTypesPreview: "warning" }, async (live, server) => {
      const uri = "file:///strict/fixes.pike";
      const found = await live.open(uri, "int f() { int idle = 1; return 0; }\n");
      const titles = (await codeActionsFor(server, uri, found, ["quickfix", "source.fixAll"])).map(({ title }) => title);
      expect(titles).toEqual(["Suppress unused-local for this line", "Suppress unused-local in this file"]);
    });
  });

  test("is not there when the file has the pragma, also below other code", async () => {
    await withServer({ strictTypesPreview: "warning" }, async live => {
      for (const [i, source] of [`${PRAGMA}\n${INDEXES_MIXED}`, `int f() { int idle = 1; return 0; }\n${PRAGMA}\n${INDEXES_MIXED}`].entries()) {
        const found = await live.open(`file:///strict/declared${i}.pike`, source);
        expect(found.filter(isPreview)).toEqual([]);
        expect(found.filter(({ code }) => code === "indexing-mixed").map(({ source: from, message }) => [from, message])).toEqual([["pike", "Indexing mixed."]]);
      }
    });
  });
});

describe.skipIf(!pikeAvailable)("the setting", () => {
  test("applies to open files at once, and compiles again only for the first preview", async () => {
    await withServer({}, async (live, server) => {
      const { uri, source, compiles } = countingFile();
      const level = (value: StrictTypesPreview): void => setting(server, { strictTypesPreview: value });
      expect((await live.open(uri, source)).filter(isPreview)).toEqual([]);
      const plain = compiles();
      expect(plain).toBeGreaterThan(0);

      level("hint");
      const hints = await live.until(uri, found => found.some(isPreview));
      expect(new Set(hints.filter(isPreview).map(({ severity }) => severity))).toEqual(new Set([DiagnosticSeverity.Hint]));
      // Once more as it is, and once as if it had the pragma.
      expect(compiles()).toBe(3 * plain);

      level("warning");
      await live.until(uri, found => found.some(one => isPreview(one) && one.severity === DiagnosticSeverity.Warning));
      level("off");
      await live.until(uri, found => !found.some(isPreview));
      expect(compiles()).toBe(3 * plain);
    });
  }, 30_000);

  test("a setting that comes during a compile applies to that file too", async () => {
    await withServer({}, async (live, server) => {
      const source = `${INDEXES_MIXED}int f() { _Static_assert((sleep(1), 1), "x"); return 0; }\n`;
      server.openDoc("file:///strict/during.pike", source);
      await Bun.sleep(300);
      setting(server, { strictTypesPreview: "hint" });
      await live.until("file:///strict/during.pike", found => found.some(isPreview));
    });
  }, 30_000);

  test("off, or with the pragma in the file, a file is compiled once", async () => {
    const once = async (options: Record<string, unknown>, before: string): Promise<number> => {
      const { uri, source, compiles } = countingFile(before);
      await withServer(options, async live => { await live.open(uri, source); });
      return compiles();
    };
    const plain = await once({}, "");
    expect(await once({ strictTypesPreview: "off" }, "")).toBe(plain);
    expect(await once({ strictTypesPreview: "warning" }, `${PRAGMA}\n`)).toBe(plain);
    // The control: this is what a second compile looks like.
    expect(await once({ strictTypesPreview: "warning" }, "")).toBe(2 * plain);
  }, 30_000);
});

// ---------------------------------------------------------------------------
// It costs no real diagnostic
// ---------------------------------------------------------------------------

describe("the preview takes no room from the problems", () => {
  const many = (count: number, source: string, severity: DiagnosticSeverity): Diagnostic[] => Array.from({ length: count }, (_, line) => (
    { range: { start: { line, character: 0 }, end: { line, character: 1 } }, message: `${source} ${line}`, source, severity }));
  const options = (maxProblems: number) => ({
    maxProblems, rules: { apply: (all: Diagnostic[]) => all },
    client: { diagnosticRelatedInformation: true, diagnosticCodeDescription: false, diagnosticTags: new Set() },
  }) as unknown as Parameters<typeof publishable>[2];

  test("a file at its cap still shows every problem, and says that the preview was cut", () => {
    const problems = many(10, "pike", DiagnosticSeverity.Information);
    const shown = publishable("file:///strict/cap.pike", [...many(50, PREVIEW_SOURCE, DiagnosticSeverity.Warning), ...problems], options(10));
    expect(shown.filter(({ source, code }) => source === "pike" && code === undefined)).toEqual(problems);
    expect(shown.filter(isPreview)).toHaveLength(9);
    expect(shown.filter(({ code }) => code === "too-many-problems").map(({ message }) => String(message).split(" (")[0])).toEqual(["Showing first 9 of 50 strict_types messages"]);
  });

  test("the notice about problems keeps its words", () => {
    expect(capDiagnostics(many(3, "pike", DiagnosticSeverity.Warning), 2).at(-1)?.message).toStartWith("Showing first 1 of 3 problems (2 more hidden).");
  });
});

describe.skipIf(!pikeAvailable)("the messages of the plain compile are shown", () => {
  const WIDE = Array.from({ length: 120 }, (_, i) => `function(int(${i}..${i}):string(${i}..${i}))`).join("|");
  test.each([
    // The 900 messages that an answer may have, with types this long, are over the 1 MB that the server takes.
    ["long messages", 500, (i: number) => `int open_${i}() { array(${WIDE}) a = box->lid; return sizeof(a); }`],
    // An editor gets 1000 hints of a file at most, and the rest is cut without a word.
    ["many messages", 1500, (i: number) => `int open_${i}() { return box->lid; }`],
  ])("when the preview has too %s for an answer", async (_what, count, line) => {
    const source = ["int bare() { int unset; return 0; }", "mixed box;", ...Array.from({ length: count }, (_, i) => line(i))].join("\n");
    await withServer({ strictTypesPreview: "hint", workerRequestTimeoutMs: 60_000 }, async live => {
      const found = await live.open("file:///strict/huge.pike", source);
      expect(found.filter(({ source: from }) => from === "pike").map(({ message }) => message)).toEqual(["Unused local variable unset."]);
      const preview = found.filter(isPreview);
      expect(preview.length).toBeGreaterThan(50);
      expect(preview.filter(({ code }) => code === "too-many-problems").map(({ message }) => String(message).replace(/\d+/, "N")))
        .toEqual([`${PREVIEW_START}Pike has N more messages than fit here.`]);
    });
  }, 90_000);

  test("when the first compile leaves no time for a second", async () => {
    const source = `${INDEXES_MIXED}int f() { int unset; _Static_assert((sleep(0.7), 1), "x"); return 0; }\n`;
    await withServer({ strictTypesPreview: "warning", workerRequestTimeoutMs: 1_000 }, async live => {
      const found = await live.open("file:///strict/slow.pike", source);
      expect(found.map(({ message }) => message)).toEqual(["Unused local variable unset."]);
    });
  }, 30_000);
});

// ---------------------------------------------------------------------------
// Inserting the pragma
// ---------------------------------------------------------------------------

describe.skipIf(!pikeAvailable)("the action that inserts the pragma", () => {
  const offered = async (live: LiveDiagnostics, server: TestServer, uri: string, text: string): Promise<CodeAction | undefined> => {
    await live.open(uri, text);
    const actions = await codeActionsFor(server, uri, [], ["source"]);
    return actions.find(({ kind }) => kind === INSERT_PRAGMA_KIND);
  };
  /** The messages on the lines they had before `added` lines came in at `row`. */
  const saidAbout = async (file: string, source: string, row = 0, added = 0): Promise<unknown[]> =>
    (await runPike([{ source, file }]))[0].messages.map(({ severity, file: from, line, message }) =>
      [severity, from, from === file && line > row + added ? line - added : line, message]);

  const CLEAN = "int main() { return 0; }\n";
  test.each<[string, string, string]>([
    ["first", CLEAN, `${PRAGMA}\n${CLEAN}`],
    ["below #!, #charset and #pike", `#!/usr/bin/env pike\n#charset utf-8\n#pike 8.0\n${CLEAN}`, `#!/usr/bin/env pike\n#charset utf-8\n#pike 8.0\n${PRAGMA}\n${CLEAN}`],
    ["with the line end of the file", `#pike 8.0\r\nint a;\r\n`, `#pike 8.0\r\n${PRAGMA}\r\nint a;\r\n`],
    ["above a comment at the start", `/* About\n   this. */\n${CLEAN}`, `${PRAGMA}\n/* About\n   this. */\n${CLEAN}`],
    ["beside a warning that stays", "int main() { int unset; return 0; }\n", `${PRAGMA}\nint main() { int unset; return 0; }\n`],
  ])("puts it %s, and the file compiles as before", async (name, text, expected) => {
    await withServer({ strictTypesPreview: "hint" }, async (live, server) => {
      const uri = `file:///strict/insert-${name.length}.pike`;
      const action = await offered(live, server, uri, text);
      expect(action?.title).toBe("Insert #pragma strict_types");
      const after = applyAction(uri, text, action!);
      expect(after).toBe(expected);
      const row = expected.split("\n").findIndex(line => line.startsWith(PRAGMA));
      expect(await saidAbout("/strict/a.pike", after, row, 1)).toEqual(await saidAbout("/strict/a.pike", text));
    });
  }, 30_000);

  test.each<[string, string, string]>([
    ["the preview has a message", INDEXES_MIXED, "hint"],
    ["the file has the pragma", `${PRAGMA}\n${CLEAN}`, "hint"],
    ["the file has an error, beside which Pike keeps its warnings", "int main() { return nope; }\n", "hint"],
    ["the preview is off", CLEAN, "off"],
  ])("is not offered when %s", async (_name, text, level) => {
    await withServer({ strictTypesPreview: level }, async (live, server) => {
      expect(await offered(live, server, "file:///strict/refused.pike", text)).toBeUndefined();
    });
  }, 30_000);

  test("is not offered when the only messages are too long to be sent", () => {
    const document = TextDocument.create("file:///strict/cut.pike", "pike", 1, CLEAN);
    const answer = (omitted: number) => insertPragmaAction(document, {
      contentHash: computeContentHash(CLEAN), diagnostics: [], timestamp: 0, strictTypes: { state: "compiled", diagnostics: [], omitted },
    });
    expect(answer(0)?.kind).toBe(INSERT_PRAGMA_KIND);
    expect(answer(1)).toBeNull();
  });

  test("is about the text as it is, not as it was compiled last", async () => {
    await withServer({ strictTypesPreview: "hint" }, async (live, server) => {
      const uri = "file:///strict/edited.pike";
      expect(await offered(live, server, uri, CLEAN)).toBeDefined();
      setting(server, { strictTypesPreview: "hint", diagnosticMode: "saveOnly" });
      void server.client.sendNotification("textDocument/didChange", { textDocument: { uri, version: 2 }, contentChanges: [{ text: INDEXES_MIXED }] });
      expect((await codeActionsFor(server, uri, [], ["source"])).filter(({ kind }) => kind === INSERT_PRAGMA_KIND)).toEqual([]);
    });
  }, 30_000);

  test("on the corpus: offered for the files that stay the same, and they do", async () => {
    await withServer({ strictTypesPreview: "hint", roxenMode: "off" }, async (live, server) => {
      const results = { offered: 0, refused: 0, wrong: [] as string[] };
      for (const path of pikeFiles(CORPUS)) {
        const text = withoutPragma(textOnDisk(path));
        const uri = pathToFileURL(path).href;
        const action = await offered(live, server, uri, text);
        const after = action ? applyAction(uri, text, action) : `${PRAGMA}\n${text}`;
        const row = after.split("\n").findIndex(line => line.startsWith(PRAGMA));
        const [before, below] = await Promise.all([saidAbout(path, text), saidAbout(path, after, row, 1)]);
        const isSame = JSON.stringify(before) === JSON.stringify(below);
        const hasError = before.some(message => (message as string[])[0] === "error");
        if (action) results.offered++; else results.refused++;
        if (Boolean(action) !== (isSame && !hasError)) results.wrong.push(path);
      }
      expect(results.wrong).toEqual([]);
      expect(results.offered).toBeGreaterThan(20);
      expect(results.refused).toBeGreaterThan(20);
    });
  }, 90_000);
});

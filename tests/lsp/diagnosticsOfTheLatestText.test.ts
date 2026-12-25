/**
 * The compiler's messages belong to the text on screen, also when it changed
 * while the compiler was busy.
 *
 * A change that settled while an older text was being compiled used to be
 * skipped, and nothing compiled it later: the old messages stayed until the
 * next edit. A slow compile makes that likely, and Pike can take until the
 * time limit on unfinished code. Found by tools/edit-fuzz, seed 1236.
 *
 * The worker is a stand-in, because the test must decide when it answers.
 */

import { beforeAll, describe, expect, test } from "bun:test";
import { DiagnosticManager } from "../../server/src/features/diagnosticManager";
import { initParser } from "../../server/src/parser";

const URI = "file:///tmp/diagnostics-of-the-latest-text.pike";
const DEBOUNCE_MS = 5;

function setUp() {
  const document = { uri: URI, version: 1, text: "", getText() { return this.text; } };
  const compiled: string[] = [];
  const answers: (() => void)[] = [];
  const published: string[][] = [];
  const manager = new DiagnosticManager({
    worker: {
      diagnose: (source: string) => new Promise(answer => {
        compiled.push(source);
        const message = `about ${source.trim()}`;
        answers.push(() => answer({ diagnostics: [{ line: 1, severity: "error", message }] }));
      }),
    },
    documents: { get: () => document, all: () => [document] },
    connection: {
      sendDiagnostics: ({ diagnostics }: { diagnostics: { message: string }[] }) => { published.push(diagnostics.map(one => one.message)); },
      sendNotification: () => {}, console: { error: () => {}, warn: () => {}, info: () => {}, log: () => {} },
    },
    index: { pikePaths: { modulePaths: [], includePaths: [], programPaths: [] }, getDependents: () => new Set(), getFile: () => null },
    pikeCache: new Map(), cacheSet: () => {}, debounceMs: DEBOUNCE_MS,
  } as never);
  const edit = async (text: string) => {
    Object.assign(document, { text, version: document.version + 1 });
    manager.onDidChange(URI);
    await Bun.sleep(DEBOUNCE_MS * 10);
  };
  return { manager, edit, compiled, answers, published };
}

describe("a change while the compiler is busy", () => {
  beforeAll(() => initParser());

  test("is compiled as soon as the compiler is free", async () => {
    const { manager, edit, compiled, answers, published } = setUp();
    await edit("int first;\n");
    await edit("int second;\n");
    await edit("int third;\n");
    expect(compiled).toEqual(["int first;\n"]);

    answers[0]();
    await Bun.sleep(DEBOUNCE_MS);
    expect(compiled).toEqual(["int first;\n", "int third;\n"]);

    answers[1]();
    await Bun.sleep(DEBOUNCE_MS);
    expect(published.at(-1)).toContain("about int third;");
    expect(compiled).toHaveLength(2);
    manager.dispose();
  });
});

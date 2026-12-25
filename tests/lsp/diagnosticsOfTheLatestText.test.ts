/**
 * The compiler's messages belong to the text on screen, also when it changed
 * while the compiler was busy.
 *
 * A change that settled while an older text was being compiled used to be
 * skipped, and nothing compiled it later: the old messages stayed until the
 * next edit. A slow compile makes that likely, and Pike can take until the
 * time limit on unfinished code. Found by tools/edit-fuzz, seed 1236.
 *
 * A document has one diagnosis at a time. Two at once had one timer between them
 * for "Diagnostics are being updated…": the timer of the first was forgotten,
 * and its notice replaced the messages of the compiler and stayed.
 *
 * The worker is a stand-in, because the test must decide when it answers.
 */

import { beforeAll, describe, expect, test } from "bun:test";
import { DiagnosticManager } from "../../server/src/features/diagnosticManager";
import { initParser } from "../../server/src/parser";

const URI = "file:///tmp/diagnostics-of-the-latest-text.pike";
const DEBOUNCE_MS = 5;
const STALE_MS = 30;
const NOTICE = expect.stringContaining("Diagnostics are being updated");

function setUp() {
  let isOpen = true;
  const cache = new Map();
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
    documents: { get: () => isOpen ? document : undefined, all: () => isOpen ? [document] : [] },
    connection: {
      sendDiagnostics: ({ diagnostics }: { diagnostics: { message: string }[] }) => { published.push(diagnostics.map(one => one.message)); },
      sendNotification: () => {}, console: { error: () => {}, warn: () => {}, info: () => {}, log: () => {} },
    },
    index: { pikePaths: { modulePaths: [], includePaths: [], programPaths: [] }, getDependents: () => new Set(), getFile: () => null },
    pikeCache: cache, cacheSet: (uri: string, entry: unknown) => cache.set(uri, entry), debounceMs: DEBOUNCE_MS, staleMs: STALE_MS,
  } as never);
  const edit = async (text: string) => {
    Object.assign(document, { text, version: document.version + 1 });
    manager.onDidChange(URI);
    await Bun.sleep(DEBOUNCE_MS * 10);
  };
  const close = () => { isOpen = false; cache.delete(URI); manager.onDidClose(URI); };
  const open = (text: string) => { Object.assign(document, { text, version: 1 }); isOpen = true; };
  /** Let the compiler answer all that it is asked, and wait until every timer would have run. */
  const settle = async () => {
    for (let answered = 0; answered < answers.length; answered++) {
      answers[answered]();
      await Bun.sleep(DEBOUNCE_MS);
    }
    await Bun.sleep(STALE_MS * 2);
  };
  return { manager, edit, close, open, settle, cache, compiled, answers, published };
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

describe("one diagnosis at a time", () => {
  beforeAll(() => initParser());

  test("two saves leave the messages of the compiler", async () => {
    const { manager, open, settle, compiled, published } = setUp();
    open("int saved;\n");
    const saves = [manager.onDidSave(URI), manager.onDidSave(URI)];
    await Bun.sleep(0);
    expect(compiled).toHaveLength(1);

    await settle();
    await Promise.all(saves);
    expect(published.at(-1)).toContain("about int saved;");
    expect(published.at(-1)).not.toContainEqual(NOTICE);
    manager.dispose();
  });

  test("a save and a new severity after an edit leave the messages of the compiler", async () => {
    const { manager, open, edit, settle, published } = setUp();
    open("int first;\n");
    void manager.onDidSave(URI);
    await Bun.sleep(0);
    await settle();

    await edit("int second;\n");
    void manager.onDidSave(URI);
    manager.configureRules({ "unused-local": "hint" });
    await settle();
    expect(published.at(-1)).toContain("about int second;");
    expect(published.at(-1)).not.toContainEqual(NOTICE);
    manager.dispose();
  });

  test("a document that was closed and opened again gets nothing from before", async () => {
    const { manager, open, close, settle, published } = setUp();
    open("int before;\n");
    void manager.onDidSave(URI);
    void manager.onDidSave(URI);
    await Bun.sleep(0);
    close();
    published.length = 0;
    open("int after;\n");
    void manager.onDidSave(URI);
    await Bun.sleep(0);
    await settle();
    expect(published.flat()).not.toContain("about int before;");
    expect(published.at(-1)).toContain("about int after;");
    expect(published.at(-1)).not.toContainEqual(NOTICE);
    manager.dispose();
  });

  test("a save compiles again when a dependency changed during the compile", async () => {
    const { manager, open, settle, cache, compiled } = setUp();
    open("int same;\n");
    void manager.onDidSave(URI);
    await Bun.sleep(0);
    cache.delete(URI); // What the server does when a dependency changes.
    void manager.onDidSave(URI);
    await settle();
    expect(compiled).toHaveLength(2);
    manager.dispose();
  });

  test("a compile that is slow says so, until it answers", async () => {
    const { manager, open, settle, published } = setUp();
    open("int slow;\n");
    void manager.onDidSave(URI);
    await Bun.sleep(STALE_MS * 2);
    expect(published.at(-1)).toContainEqual(NOTICE);
    await settle();
    expect(published.at(-1)).toEqual(["about int slow;"]);
    manager.dispose();
  });
});

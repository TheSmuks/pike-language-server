/**
 * Renaming a file updates the lines that name it, or says why not (ADR 0066).
 *
 * What a rename may do to a program is judged by `pike`, for every file of the
 * corpus and the fixtures: tools/lsp-audit/file-rename-sweep.ts, which the gate
 * runs (tests/tooling/file-rename-sweep.test.ts). Here is what no program can
 * tell: what the user is told and how often, what a client has to announce, the
 * time limit, and what the server knows after the rename.
 */

import { afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { CancellationToken, CancellationTokenSource } from "vscode-languageserver/node";
import { getCSymbolPagesPath } from "../../server/src/features/cachePaths";
import { willRenameFiles } from "../../server/src/features/fileRename";
import type { NavigationContext } from "../../server/src/features/navigationHandler";
import { initParser } from "../../server/src/parser";
import { renamingEditor, type RenamingEditor } from "../helpers/fileRename";
import { pikeAvailable } from "../helpers/pikeAvailable";
import { poll } from "../helpers/stdioClient";
import { createTestServer, type TestServerOptions } from "./helpers";

let editor: RenamingEditor;
const start = async (files: Record<string, string>, options?: TestServerOptions): Promise<RenamingEditor> =>
  editor = await renamingEditor(files, { initializationOptions: { diagnosticMode: "off" }, ...options });
beforeAll(async () => { await initParser(); });
afterEach(async () => { await editor.stop(); });

const NEVER = new AbortController().signal;
/** The same, without a client in between. */
const askDirectly = async ({ server, uri }: RenamingEditor, from: string, to: string, token: CancellationToken, limit: AbortSignal) =>
  await willRenameFiles(Object.assign(Object.create(server.server.context), { filesAppeared: async () => {} }) as NavigationContext, [{ oldUri: uri(from), newUri: uri(to) }], token, limit);

const DOG = "int age = 4;\n";

describe("what names the file gets the new name", () => {
  test("in code and in paths, and nothing that only spells it", async () => {
    const { ask, messages } = await start({
      "Dog.pike": DOG,
      "main.pike": [
        "// Dog is in Dog.pike", 'inherit "Dog.pike" : first;', "inherit Dog : second;", "class Near { inherit .Dog; }",
        'mapping by_name = ([ "Dog": Dog() ]);', 'int main() { return ((program)"./Dog")()->age + .Dog()->age + Dogs; }', "int Dogs = 0;",
      ].join("\n"),
      "own.pike": "class Dog { }\nDog d = Dog();\n",
    });
    expect(await ask(["Dog.pike", "Lynx.pike"])).toEqual({
      "main.pike": [
        'inherit "Lynx.pike" : first;', "inherit Lynx : second;", "class Near { inherit .Lynx; }",
        'mapping by_name = ([ "Dog": Lynx() ]);', 'int main() { return ((program)"./Lynx")()->age + .Lynx()->age + Dogs; }',
      ],
    });
    expect(messages).toEqual([]);
  });

  test("a path that leads to another file of that name is left", async () => {
    const { ask, messages } = await start({
      "defs.h": "#define A 1\n", "sub/defs.h": "#define A 2\n",
      "main.pike": '#include "defs.h"\n', "sub/main.pike": '#include "defs.h"\n#include <defs.h>\n',
    });
    expect(await ask(["sub/defs.h", "sub/more.h"])).toEqual({ "sub/main.pike": ['#include "more.h"'] });
    expect(messages).toEqual([]);
  });

  test("in the text of the editor, not the one on disk", async () => {
    const { ask, open, server, uri } = await start({ "Dog.pike": DOG, "main.pike": "inherit Dog;\n" });
    open("main.pike");
    void server.client.sendNotification("textDocument/didChange", {
      textDocument: { uri: uri("main.pike"), version: 2 }, contentChanges: [{ text: "int a;\n" }],
    });
    expect(await ask(["Dog.pike", "Lynx.pike"])).toBeNull();
  });
});

describe("a rename that cannot be followed", () => {
  const MAIN = { "Dog.pike": DOG, "main.pike": "inherit Dog;\n" };
  const HEADER = { "defs.h": "#define A 1\n", "main.pike": '#include "defs.h"\nint a = A;\n' };
  /** `pike` finds none of these files by such a line, on 8.0.1116 and 8.0.1956, or only with the right `#charset`. */
  const NO_PATH = (name: string): string => `Pike cannot read "${name}" in every line that names the file.`;
  const cases: Array<[what: string, files: Record<string, string>, from: string, to: string, reason: string | RegExp]> = [
    ["another folder", MAIN, "Dog.pike", "pets/Dog.pike", "The server does not update them for a file that moves to another folder."],
    ["another folder, with only its own lines", { "Cat.pike": 'inherit "Dog.pike";\n', "Dog.pike": DOG }, "Cat.pike", "pets/Cat.pike",
      "The server does not update them for a file that moves to another folder."],
    ["another extension", MAIN, "Dog.pike", "Dog.pmod", "The server does not update them for a file that gets another extension."],
    ["a module folder", { "Zoo.pmod/Cat.pike": DOG, "main.pike": "inherit Zoo.Cat;\n" }, "Zoo.pmod", "Ark.pmod",
      "The server does not update them for a module that is a folder."],
    ["the module.pmod of a folder", { "Zoo.pmod/module.pmod": DOG, "main.pike": "int a = Zoo.age;\n" }, "Zoo.pmod/module.pmod", "Zoo.pmod/other.pmod",
      "A module.pmod has the name of its folder."],
    ["no name of Pike", MAIN, "Dog.pike", "big-dog.pike", 'Code names the file, and "big-dog" is not a valid Pike identifier.'],
    ["a reserved word", MAIN, "Dog.pike", "class.pike", 'Code names the file, and "class" is a Pike reserved word.'],
    ["a builtin", MAIN, "Dog.pike", "write.pike", 'Code names the file, and "write" is a builtin of Pike.'],
    ["a quote in a path", HEADER, "defs.h", 'de"fs.h', NO_PATH('de"fs')],
    ["a backslash in a path", HEADER, "defs.h", "de\\fs.h", NO_PATH("de\\fs")],
    ["a line break in a path", HEADER, "defs.h", "de\nfs.h", NO_PATH("de\nfs")],
    ["what ends a path in <>", HEADER, "defs.h", "de>fs.h", NO_PATH("de>fs")],
    ["letters that need a #charset, in a path", HEADER, "defs.h", "größe.h", NO_PATH("größe")],
    ["letters that need a #charset, in code", MAIN, "Dog.pike", "Größe.pike", NO_PATH("Größe")],
    ["a file beside it", { ...MAIN, "Lynx.pmod": "" }, "Dog.pike", "Lynx.pike", "There is Lynx.pmod already."],
    ["a module of Pike", MAIN, "Dog.pike", "Stdio.pike", '"Stdio" is a module of Pike.'],
    ["something nearer", { "Dog.pike": DOG, "main.pike": "int f(int Lynx) { return Dog()->age; }\n" }, "Dog.pike", "Lynx.pike",
      '"Lynx" means something else at main.pike:1:26, which names the file.'],
    ["a member of the module folder", { "Zoo.pmod/Cat.pike": DOG, "Zoo.pmod/module.pmod": "class Lynx { }\n", "main.pike": "inherit Zoo.Cat;\n" },
      "Zoo.pmod/Cat.pike", "Zoo.pmod/Lynx.pike", /"Lynx".*Zoo\.pmod\/module\.pmod/],
    ["a path that leads elsewhere then", { "sub/Dog.pike": DOG, "sub/main.pike": 'inherit "Lynx.pike";\n', "Lynx.pike": DOG, "main.pike": 'inherit "sub/Dog.pike";\n' },
      "sub/Dog.pike", "sub/Lynx.pike", 'sub/main.pike:1:10 names "Lynx.pike", and would find this file.'],
    ["code that asks for the new name", { ...MAIN, "ask.pike": "#if constant(Lynx)\nint has = 1;\n#endif\n" }, "Dog.pike", "Lynx.pike",
      '"Lynx" is already used at ask.pike:1:14, and could come to mean the file there.'],
  ];

  test.each(cases)("%s: no edit, and one message", async (_what, files, from, to, reason) => {
    const { ask, messages } = await start(files);
    expect(await ask([from, to])).toBeNull();
    const [intro, name] = ["The lines that name ", from.split("/").pop()];
    expect(messages).toHaveLength(1);
    expect(messages[0]).toStartWith(`${intro}${name} were not updated. `);
    const said = messages[0].slice(`${intro}${name} were not updated. `.length);
    if (typeof reason === "string") expect(said).toBe(reason);
    else expect(said).toMatch(reason);
  });

  const doubts: Array<[what: string, files: Record<string, string>, from: string, to: string, reason: string | RegExp]> = [
    ["a path that is a value", { "dog.pike": DOG, "main.pike": 'array all = ({ "dog.pike" });\n' }, "dog.pike", "lynx.pike",
      'main.pike:1:17 has "dog.pike" in a string, and what the program does with it is not known.'],
    ["a name for resolv()", { ...MAIN, "main.pike": 'object d = master()->resolv("Dog")();\n' }, "Dog.pike", "Lynx.pike",
      'main.pike:1:30 has "Dog" in a string that becomes a program or a path when the program runs.'],
    ["a path that leads nowhere", { "lib/dog.pike": DOG, "main.pike": 'inherit "dog.pike";\n' }, "lib/dog.pike", "lib/lynx.pike",
      'main.pike:1:10 names "dog.pike", which leads nowhere that the server finds.'],
    ["a name that only another module path has", { "lib/Dog.pike": DOG, "main.pike": "object d = Dog();\n" }, "lib/Dog.pike", "lib/Lynx.pike",
      /^main\.pike:1:12 may name this "Dog" too: nothing the server finds declares it/],
    ["a name in pieces", { ...MAIN, "main.pike": 'inherit "Do" "g";\n' }, "Dog.pike", "Lynx.pike", 'main.pike:1:10 names "Dog" in pieces or with an escape.'],
  ];

  test.each(doubts)("%s: a place that nobody can decide is named", async (_what, files, from, to, reason) => {
    const { ask, messages } = await start(files);
    expect(await ask([from, to])).toBeNull();
    const intro = `Lines that may name ${from.split("/").pop()} were not updated. `;
    expect(messages).toHaveLength(1);
    expect(messages[0]).toStartWith(intro);
    const said = messages[0].slice(intro.length);
    if (typeof reason === "string") expect(said).toBe(reason);
    else expect(said).toMatch(reason);
  });

  test("beside such places the lines that are sure get the new name, and the message names a hundred others at most", async () => {
    const list = Array.from({ length: 104 }, () => '  "Dog.pike",').join("\n");
    const { ask, messages } = await start({ ...MAIN, "list.pike": `array all = ({\n${list}\n});\n` });
    expect(await ask(["Dog.pike", "Lynx.pike"])).toEqual({ "main.pike": ["inherit Lynx;"] });
    expect(messages).toEqual(['Lines that may name Dog.pike too were not updated. list.pike:2:4 has "Dog.pike" in a string, and what the program does with it is not known. ' +
      `Look at ${Array.from({ length: 100 }, (_, index) => `${index === 0 ? "list.pike:" : ""}${index + 3}:4`).join(", ")} and 3 more, which the server's log lists, too.`]);
  });

  test("several files at once, one message for all", async () => {
    const { ask, messages } = await start({ ...MAIN, "Cat.pike": DOG, "cats.pike": "inherit Cat;\n" });
    expect(await ask(["Dog.pike", "Lynx.pike"], ["Cat.pike", "Puma.pike"])).toBeNull();
    expect(messages).toEqual(["The lines that name Dog.pike and 1 more were not updated. The server updates them for one file at a time."]);
  });

  test("a name that breaks programs which never named the file", async () => {
    const { ask, messages } = await start({ "Dog.pike": DOG });
    expect(await ask(["Dog.pike", "Gmp.pike"])).toBeNull();
    expect(messages).toEqual(['Renaming Dog.pike can break programs. "Gmp" is a module of Pike.']);
  });

  test("when nothing names the file, nothing is said, whatever the rename is", async () => {
    const { ask, messages } = await start({ "dog.pike": DOG, "Zoo.pmod/Cat.pike": DOG, "main.pike": '// dog.pike, Zoo\nstring s = "the dog";\n' });
    for (const to of ["lynx.pike", "big-dog.pike", "pets/dog.pike", "dog.pmod"]) expect(await ask(["dog.pike", to])).toBeNull();
    expect(await ask(["Zoo.pmod", "Ark.pmod"])).toBeNull();
    expect(await ask(["dog.pike", "lynx.pike"], ["main.pike", "start.pike"])).toBeNull();
    expect(messages).toEqual([]);
  });
});

describe("files that are not the workspace's to edit", () => {
  const outside = mkdtempSync(join(tmpdir(), "outside-"));
  const NAMES_IT = "is not one of the workspace's or that the settings leave out.";

  test("a file outside the folders, and one that the settings leave out", async () => {
    const { ask, messages, server, uri, open } = await start({ "Dog.pike": DOG, "gen/made.pike": "inherit Dog;\n" }, {
      initializationOptions: { diagnosticMode: "off", indexIgnoreGlobs: ["gen/**"] },
    });
    expect(server.server.index.ignoreGlobs).toContain("gen/**");
    open("gen/made.pike");
    expect(await ask(["Dog.pike", "Lynx.pike"])).toBeNull();
    expect(messages).toHaveLength(1);
    expect(messages[0]).toEndWith(NAMES_IT);
    expect(messages[0]).toContain("gen/made.pike:1:9");

    void server.client.sendNotification("textDocument/didClose", { textDocument: { uri: uri("gen/made.pike") } });
    const other = join(outside, "user.pike");
    const text = `inherit "${join(editor.root, "Dog.pike")}";\n`;
    writeFileSync(other, text);
    server.openDoc(pathToFileURL(other).href, text);
    rmSync(join(editor.root, "gen"), { recursive: true });
    void server.client.sendNotification("workspace/didChangeWatchedFiles", { changes: [{ uri: uri("gen/made.pike"), type: 3 }] });
    expect(await ask(["Dog.pike", "Lynx.pike"])).toBeNull();
    expect(messages).toHaveLength(2);
    expect(messages[1]).toEndWith(NAMES_IT);
    rmSync(outside, { recursive: true, force: true });
  });

  test("a page that the server wrote for a symbol of C is no reason to decline", async () => {
    const { ask, messages, server } = await start({ "Dog.pike": DOG, "main.pike": "inherit Dog;\n" });
    const page = join(getCSymbolPagesPath(), "8.0", "Dog.pike");
    mkdirSync(dirname(page), { recursive: true });
    const text = 'inherit Dog;\nstring s = "Dog.pike";\n';
    writeFileSync(page, text);
    server.openDoc(pathToFileURL(page).href, text);
    expect(await ask(["Dog.pike", "Lynx.pike"])).toEqual({ "main.pike": ["inherit Lynx;"] });
    expect(messages).toEqual([]);
  });
});

describe("a client that has to say what it can do", () => {
  const FILES = { "Dog.pike": DOG, "main.pike": "inherit Dog;\n" };
  const renameName = async ({ server, uri }: RenamingEditor): Promise<string> =>
    await server.client.sendRequest("textDocument/rename", {
      textDocument: { uri: uri("main.pike") }, position: { line: 0, character: 9 }, newName: "Lynx",
    }).then(() => "renamed", ({ message }: Error) => message);

  test("one that asks before a rename is offered it, and is told to rename the file", async () => {
    const session = await start(FILES);
    const operations = session.server.capabilities.workspace?.fileOperations;
    expect(operations?.willRename?.filters.map(({ pattern }) => pattern)).toEqual([
      ...["**/*.pike", "**/*.pmod", "**/*.h", "**/*.inc"].map(glob => ({ glob, matches: "file" as const })), { glob: "**/*.pmod", matches: "folder" },
    ]);
    session.open("main.pike");
    expect(await renameName(session)).toBe('"Dog" is the name of a file. Rename the file instead: the lines that name it are then updated.');
  });

  test("one that does not gets nothing new", async () => {
    const session = await start(FILES, { capabilities: {} });
    expect(Object.keys(session.server.capabilities.workspace?.fileOperations ?? {})).toEqual(["didRename"]);
    session.open("main.pike");
    expect(await renameName(session)).toBe('"Dog" is the name of a file. Rename the file instead.');
  });
});

describe("a search that is stopped", () => {
  const FILES = { "Dog.pike": DOG, "main.pike": "inherit Dog;\n" };

  test("by the time limit: no edits, and it says so", async () => {
    const session = await start(FILES);
    expect(await askDirectly(session, "Dog.pike", "Lynx.pike", CancellationToken.None, NEVER)).not.toBeNull();
    expect(await askDirectly(session, "Dog.pike", "Lynx.pike", CancellationToken.None, AbortSignal.abort())).toBeNull();
    await poll(() => session.messages[0]);
    expect(session.messages).toEqual(["The lines that name Dog.pike were not updated. Finding them took too long."]);
    // Demotion is not held for good (ADR 0039), and the next question is answered.
    expect(await session.ask(["Dog.pike", "Lynx.pike"])).toEqual({ "main.pike": ["inherit Lynx;"] });
    expect(session.server.server.index.demotionHold.isHeld()).toBe(false);
  });

  /** The clock of the search says that every step was long, so it lets go of the thread after each: the turns of the event loop count the steps. */
  const LINE = '"dog",'.repeat(2_000);
  test.each([
    ["strings", { "dog.pike": DOG, "main.pike": 'inherit "dog.pike";\n', "long.pike": `array all = ({ ${LINE} });\n` }],
    ["names", { "dog.pike": DOG, "main.pike": 'inherit "dog.pike";\n', "long.pike": `int dog; array all = ({ ${LINE.replaceAll('"', "")} });\n` }],
  ])("by the time limit in the middle of one long line of %s", async (_what, files) => {
    const session = await start(files);
    // Everything is read and indexed, so that only the search is left.
    expect(await askDirectly(session, "dog.pike", "lynx.pike", CancellationToken.None, NEVER)).not.toBeNull();
    let now = 0;
    const clock = spyOn(performance, "now").mockImplementation(() => now += 1_000);
    const limit = new AbortController();
    let turns = 0;
    const count = (): void => {
      if (++turns === 1_000) limit.abort();
      else setImmediate(count);
    };
    setImmediate(count);
    const given = await askDirectly(session, "dog.pike", "lynx.pike", CancellationToken.None, limit.signal);
    limit.abort();
    clock.mockRestore();
    expect(given).toBeNull();
    await poll(() => session.messages[0]);
    expect(session.messages).toEqual(["The lines that name dog.pike were not updated. Finding them took too long."]);
  });

  test("by the user: no edits, and nothing is said", async () => {
    const session = await start(FILES);
    const source = new CancellationTokenSource();
    source.cancel();
    expect(await askDirectly(session, "Dog.pike", "Lynx.pike", source.token, NEVER)).toBeNull();
    expect(await session.ask(["Dog.pike", "Lynx.pike"])).toEqual({ "main.pike": ["inherit Lynx;"] });
    expect(session.messages).toEqual([]);
  });
});

describe("after the rename", () => {
  const FILES = { "Dog.pike": `${DOG}int wrong = "text";\n`, "main.pike": "int main() { Dog d = Dog(); return d->age; }\n", "kid.pike": "inherit Dog;\nint f() { return age; }\n" };

  test.skipIf(!pikeAvailable).each([[true], [false]])("the index and the diagnostics follow the new name (the file is open: %p)", async (isOpen) => {
    const session = await start(FILES, { initializationOptions: { diagnosticDebounceMs: 1 } });
    const { server, uri, published, open } = session;
    const isWrong = (file: string): boolean => published.get(file)?.some(each => each.startsWith("2 ")) === true;
    open("main.pike");
    if (isOpen) {
      open("Dog.pike");
      await poll(() => isWrong("Dog.pike") || null);
    }
    await session.rename("Dog.pike", "Lynx.pike");
    expect(session.text("main.pike")).toBe("int main() { Lynx d = Lynx(); return d->age; }\n");
    if (isOpen) await poll(() => isWrong("Lynx.pike") || null);
    await poll(async () => server.server.index.getFile(uri("Dog.pike")) ? null : true);
    expect(published.get("Dog.pike") ?? []).toEqual([]);
    for (const [file, line, character] of [["main.pike", 0, 22], ["kid.pike", 1, 17]] as const) {
      const found = await server.client.sendRequest<{ uri: string }>("textDocument/definition", {
        textDocument: { uri: uri(file) }, position: { line, character },
      });
      expect([found].flat().map(each => each.uri)).toEqual([uri("Lynx.pike")]);
    }
    expect(server.server.index.getAllUris().filter(each => each.includes("Dog"))).toEqual([]);
    // A second rename finds everything under the new name.
    expect(Object.keys(await session.ask(["Lynx.pike", "Puma.pike"]) ?? {}).sort()).toEqual(["kid.pike", "main.pike"]);
    // Nor does a later session find the old one in the cache.
    await server.teardown();
    editor.stop = async () => { rmSync(session.root, { recursive: true, force: true }); };
    const later = await createTestServer({ rootUri: pathToFileURL(session.root).href });
    const known = await poll(() => later.server.index.getAllUris().length > 0 ? later.server.index.getAllUris() : null);
    expect(known).toContain(uri("main.pike"));
    expect(known).not.toContain(uri("Dog.pike"));
    await later.teardown();
  });

  test.skipIf(!pikeAvailable)("a file that names a module in code is right as soon as the module is there", async () => {
    const { published, open, server, uri, root } = await start({ "main.pike": "int main() { return Late.age + .Late.age; }\n" },
      { initializationOptions: { diagnosticDebounceMs: 1 } });
    open("main.pike");
    await poll(() => published.get("main.pike")?.some(each => each.includes("Late")) || null);
    writeFileSync(join(root, "Late.pmod"), DOG);
    void server.client.sendNotification("workspace/didChangeWatchedFiles", { changes: [{ uri: uri("Late.pmod"), type: 1 }] });
    await poll(() => published.get("main.pike")?.length === 0 || null);
    // And wrong again when it is gone.
    rmSync(join(root, "Late.pmod"));
    void server.client.sendNotification("workspace/didChangeWatchedFiles", { changes: [{ uri: uri("Late.pmod"), type: 3 }] });
    await poll(() => published.get("main.pike")?.some(each => each.includes("Late")) || null);
  });
});

/**
 * Go to Definition on what Pike implements in C opens a page (#228, ADR 0064).
 *
 * Which names are in C is Pike's word: `Program.defined` and `Function.defined`
 * give no Pike source for them (first test). The larger sample, chosen by Pike,
 * is in tests/tooling/cSymbolsSweep.test.ts. Here are the table of #228, the
 * operators of #323, the names that must not lead to a page, and the file.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { getCSymbolPagesPath } from "../../server/src/features/cachePaths";
import { PIKE_BINARY, pikeAvailable } from "../helpers/pikeAvailable";
import { startStdioServer } from "../helpers/stdioClient";
import { twoFolders } from "../helpers/twoFolders";
import { asWorkspaceFolder, createTestServer, type TestServer } from "./helpers";

interface Location { uri: string; range: { start: { line: number } } }

let server: TestServer;
let documents = 0;
beforeAll(async () => { server = await createTestServer(); });
afterAll(async () => { await server.teardown(); });

/** Open `marked`, whose `§` stands after the name that is asked for, and give the place in it. */
function placeIn(marked: string, on: Pick<TestServer, "openDoc"> = server): { textDocument: { uri: string }; position: { line: number; character: number } } {
  const before = marked.slice(0, marked.indexOf("§")).split("\n");
  const uri = on.openDoc(`file:///c-symbols/definition-${documents++}.pike`, marked.replace("§", ""));
  return { textDocument: { uri }, position: { line: before.length - 1, character: before[before.length - 1].length - 1 } };
}

async function definitionIn(marked: string): Promise<Location | null> {
  const answer = await server.client.sendRequest("textDocument/definition", placeIn(marked)) as Location | Location[] | null;
  return [answer ?? []].flat()[0] ?? null;
}

async function pageOf(marked: string): Promise<{ path: string; text: string }> {
  const location = await definitionIn(marked);
  expect(location?.uri).toEndWith(".md");
  const path = fileURLToPath(location!.uri);
  return { path, text: readFileSync(path, "utf8") };
}

test.skipIf(!pikeAvailable)("Pike has no Pike source for them", () => {
  const code = `write("%O", ({ Program.defined(_Stdio.Fd), Program.defined(Gmp.mpz), Program.defined(Image.Image), Function.defined(sizeof), Function.defined(predef::\`->) }));`;
  const answer = execFileSync(PIKE_BINARY, ["-e", code], { encoding: "utf8" });
  expect(answer).not.toMatch(/\.pike|\.pmod/);
});

describe("a page for", () => {
  test.each([
    // The table of #228.
    ["_Stdio", "mixed m = _Stdio§;", "_Stdio", "modules/_Stdio/file.c"],
    ["Fd", "mixed m = _Stdio.Fd§;", "Stdio.Fd", "modules/_Stdio/file.c"],
    // Global functions and operators (#323).
    ["sizeof", `int n = sizeof§("a");`, "sizeof", "operators.c"],
    ["werror", `int main() { werror§("a"); }`, "werror", "modules/_Stdio/file_functions.h"],
    ["predef::sizeof", `int n = predef::sizeof§("a");`, "sizeof", "operators.c"],
    ["predef::`->", "mixed m = predef::`->§;", "`->", "operators.c"],
    ["predef::`+", "int n = predef::`+§(1, 2);", "`+", "operators.c"],
    ["`+", "int n = `+§(1, 2);", "`+", "operators.c"],
    ["an operator with dots", "mixed m = `[..]§;", "`[..]", "operators.c"],
    // Members, by the type of the value, also of a class that Pike's class inherits.
    ["n->powm", "mixed f(Gmp.mpz n) { return n->powm§(1, 2); }", "Gmp.mpz.powm", "modules/Gmp/mpz_glue.c"],
    ["n->`+", "mixed f(Gmp.mpz n) { return n->`+§(1); }", "Gmp.mpz.`+", "modules/Gmp/mpz_glue.c"],
    ["file->tcdrain", "mixed f(Stdio.File file) { return file->tcdrain§(); }", "Stdio.Fd.tcdrain", "modules/_Stdio/termios.c"],
    ["blur", "mixed f(Image.Image i) { return i->blur§(1); }", "Image.Image.blur", "modules/Image/image.c"],
    ["encode", "mixed f(Image.Image i) { return Image.PNG.encode§(i); }", "Image.PNG.encode", "modules/Image/encodings/png.c"],
    ["a class with another name in C", "mixed m = __builtin.array_iterator§;", "Array.Iterator", "iterators.cmod"],
    ["an inherited class", "inherit Gmp.mpz§;", "Gmp.mpz", "modules/Gmp/mpz_glue.c"],
    ["an imported module", "import Nettle§;", "Nettle", "post_modules/Nettle/nettle.cmod"],
  ])("%s", async (_, marked, path, file) => {
    const { text } = await pageOf(marked);
    expect(text).toStartWith(`# ${path}\n\n\`\`\`pike\n`);
    expect(text).toMatch(new RegExp(`<https://github\\.com/pikelang/Pike/blob/v[\\d.]+/src/${file.replaceAll(".", "\\.")}#L\\d+>`));
  });
});

describe("a page is the same from everywhere", () => {
  test.each([
    ["a module", "Nettle", ["import Nettle§;", "mixed m = Nettle§;", "mixed m = Nettle§.AES;"]],
    ["a class", "Gmp.mpz", ["inherit Gmp.mpz§;", "mixed m = Gmp.mpz§;", "import Gmp; mixed m = mpz§;", "Gmp.mpz§ n;"]],
    // Through the type of a value, the compiler would have another text for it: its type.
    ["a member", "Stdio.Fd.write", ["mixed f(_Stdio.Fd fd) { return fd->write§(\"a\"); }", "mixed m = _Stdio.Fd.write§;", "class F { inherit _Stdio.Fd; mixed f() { return write§(\"a\"); } }"]],
  ])("%s", async (_, path, places) => {
    const seen: { path: string; text: string; ino: number; mtimeMs: number }[] = [];
    for (const place of places) {
      const page = await pageOf(place);
      const { ino, mtimeMs } = statSync(page.path);
      seen.push({ ...page, ino, mtimeMs });
      const hover = await server.client.sendRequest("textDocument/hover", placeIn(place)) as { contents: { value: string } } | null;
      // On the path of an import or inherit, hover describes that line.
      if (!/^(?:import|inherit) \S+§/.test(place)) expect(hover?.contents.value).toStartWith(page.text.split("\n\n")[1]);
    }
    expect(seen[0].text).toStartWith(`# ${path}\n`);
    expect(seen).toEqual(places.map(() => seen[0]));
  });
});

/**
 * Inherited names come before imported ones, and both before the global
 * functions. The program below prints `Fd(-1)->write` four times.
 */
const SCOPES = [
  ["in the class that inherits it", "class F { inherit _Stdio.Fd; mixed f() { return write§; } }"],
  ["in a class inside that one", "class O { inherit _Stdio.Fd; class I { mixed f() { return write§; } } }"],
  ["through a class written in Pike", "class M { inherit _Stdio.Fd; } class F { inherit M; mixed f() { return write§; } }"],
  ["with a name for the parent", "class F { inherit _Stdio.Fd : other; mixed f() { return write§; } }"],
] as const;

describe("a bare name in a class with a C parent is the parent's, not the global function", () => {
  test.skipIf(!pikeAvailable)("says Pike", () => {
    for (const [, marked] of SCOPES) {
      const make = marked.startsWith("class O") ? "O()->I()" : "F()";
      const answer = execFileSync(PIKE_BINARY, ["-e", `write("%O", compile_string(${JSON.stringify(marked.replace("§", "") + ` mixed ask() { return ${make}->f(); }`)})()->ask());`], { encoding: "utf8" });
      expect(answer).toMatch(/Fd\(.*\)->write$/);
    }
  });
  test.each(SCOPES)("%s", async (_, marked) => {
    expect((await pageOf(marked)).text).toStartWith("# Stdio.Fd.write\n");
  });
  test("and a name the parent does not have is the global function", async () => {
    expect((await pageOf("class F { inherit _Stdio.Fd; mixed f() { return sizeof§; } }")).text).toStartWith("# sizeof\n");
  });
  test("a class written in Pike that has the name comes first", async () => {
    const location = await definitionIn("class F { inherit Stdio.File; mixed f() { return write§; } }");
    expect(location!.uri).toMatch(/\/Stdio\.pmod\/module\.pmod$/);
  });
  test("an imported module gives its names", async () => {
    expect((await pageOf("import Gmp; mixed m = fac§(3);")).text).toStartWith("# Gmp.fac\n");
  });
});

describe("no page", () => {
  test.each([
    ["for a variable with the name of a global function", "int main() { int sizeof = 3; return sizeof§; }"],
    ["for a method of the file's own class", "class Own { int sizeof(mixed x) { return 1; } int f() { return sizeof§(1); } }"],
    ["for a member scoped to a class of the file", "class Own { int write(string s) { return 1; } }\nclass Sub { inherit Own; int f() { return Own::write§(\"a\"); } }"],
    ["for a function Pike writes in Pike", "mixed m = Stdio.append_file§;"],
  ])("%s", async (_, marked) => {
    const location = await definitionIn(marked);
    expect(location).not.toBeNull();
    expect(location!.uri).not.toEndWith(".md");
  });

  test.each([
    ["in a comment", "int x; // sizeof§"],
    ["in a string", "string s = \"sizeof§\";"],
    ["for a member of a value of unknown type", "mixed f(object o) { return o->write§(\"a\"); }"],
    ["for a member of such a value in a class whose parent has the name", "class F { inherit _Stdio.Fd; mixed f(object o) { return o->write§; } }"],
    ["for a key of a mapping", "mixed f(mapping m) { return m->write§; }"],
    ["for a name nobody declares", "mixed m = no_such_name§;"],
    ["for a member the class does not have", "mixed f(Gmp.mpz n) { return n->no_such_name§; }"],
    ["for the name of a property every JavaScript object has", "mixed m = constructor§;"],
    ["for a type", "int§ x;"],
    ["for a member that the named parent does not have", "class Own { }\nclass Sub { inherit Own; int f() { return Own::write§(\"a\"); } }"],
  ])("%s", async (_, marked) => {
    expect(await definitionIn(marked)).toBeNull();
  });
});

describe("the file", () => {
  const SIZEOF = "int n = sizeof§(\"a\");";

  test("is in the cache directory, and cannot be written to", async () => {
    const { path } = await pageOf(SIZEOF);
    expect(path).toStartWith(`${getCSymbolPagesPath()}/`);
    expect(getCSymbolPagesPath()).toBe(join(process.env.XDG_CACHE_HOME!, "pike-lsp", "c-symbols"));
    expect(statSync(path).mode & 0o222).toBe(0);
  });

  test("is written once, and again only when somebody changed it", async () => {
    const { path, text } = await pageOf(SIZEOF);
    const { ino, mtimeMs } = statSync(path);
    await pageOf(SIZEOF);
    expect(statSync(path)).toMatchObject({ ino, mtimeMs });

    chmodSync(path, 0o644);
    writeFileSync(path, "changed");
    expect((await pageOf(SIZEOF)).text).toBe(text);
    expect(statSync(path).mode & 0o222).toBe(0);
    // Nothing is left of how it was written.
    expect(readdirSync(join(path, "..")).filter(name => !name.endsWith(".md"))).toEqual([]);
  });

  test("is no Pike to the server: no diagnostics, no reference, no rename", async () => {
    const { client } = server;
    const { path, text } = await pageOf(SIZEOF);
    const uri = pathToFileURL(path).href;
    const published: string[] = [];
    const listener = client.onNotification("textDocument/publishDiagnostics", (sent: { uri: string }) => { published.push(sent.uri); });
    const place = placeIn(SIZEOF);
    const references = await client.sendRequest("textDocument/references", { ...place, context: { includeDeclaration: true } }) as Location[] | null;
    expect((references ?? []).map(({ uri }) => uri)).not.toContain(uri);
    expect(JSON.stringify(await client.sendRequest("workspace/symbol", { query: "sizeof" }) ?? [])).not.toContain("c-symbols/8");
    const renamed = await client.sendRequest("textDocument/rename", { ...place, newName: "size_of" }).catch((error: Error) => error.message);
    expect(JSON.stringify(renamed ?? "")).not.toContain(uri);
    expect(published).not.toContain(uri);
    expect(readFileSync(path, "utf8")).toBe(text);
    listener.dispose();
  });
});

test("syntaxOnly starts no Pike, and the page names the release its line is from", async () => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "c-symbols-trust-")));
  const started = join(scratch, "started");
  const pike = join(scratch, "pike");
  writeFileSync(pike, `#!/bin/sh\necho "$*" >> "${started}"\nexec "${PIKE_BINARY}" "$@"\n`, { mode: 0o755 });
  const session = await startStdioServer({
    cacheHome: join(scratch, "cache"),
    initialize: { initializationOptions: { trust: "syntaxOnly", pikeBinaryPath: pike } },
  });
  try {
    const place = placeIn("mixed m = _Stdio.Fd§;", { openDoc: (uri, text) => { session.open(uri, text); return uri; } });
    const answer = await session.client.sendRequest("textDocument/definition", place) as Location;
    expect(answer.uri).toStartWith(pathToFileURL(join(scratch, "cache", "pike-lsp", "c-symbols")).href);
    const text = readFileSync(fileURLToPath(answer.uri), "utf8");
    expect(text).toMatch(/declares it in `src\/modules\/_Stdio\/file\.c`/);
    expect(existsSync(started)).toBe(false);
  } finally {
    await session.stop();
    rmSync(scratch, { recursive: true, force: true });
  }
}, 30_000);

test("two folders share the one directory of pages", async () => {
  const root = realpathSync(twoFolders());
  const cacheHome = join(root, "cache");
  const session = await startStdioServer({
    cacheHome, initialize: { workspaceFolders: ["ws", "ws2"].map(name => asWorkspaceFolder(join(root, name))) },
  });
  try {
    const uris = [];
    for (const folder of ["ws", "ws2"]) {
      const uri = pathToFileURL(join(root, folder, "asks.pike")).href;
      session.open(uri, "mixed m = Gmp.mpz;\n");
      const answer = await session.client.sendRequest("textDocument/definition", { textDocument: { uri }, position: { line: 0, character: 15 } }) as Location;
      uris.push(answer.uri);
    }
    expect(uris[0]).toStartWith(pathToFileURL(join(cacheHome, "pike-lsp", "c-symbols")).href);
    expect(uris[1]).toBe(uris[0]);
  } finally {
    await session.stop();
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

/**
 * `receiver->member` answers from the receiver's type, or not at all.
 *
 * Two halves, both settled against Pike 8.0.1116.
 *
 * **A container or primitive receiver names no declaration.** Verified one at
 * a time: `mapping m; m->foo` is `m["foo"]` and prints `0`; `multiset ms;
 * ms->a` is a membership test and prints `1`; `string s; s->size` and `float f;
 * f->foo` do not compile (`Indexing on illegal type.`); `int i; i->foo` fails
 * at run time. A union of them, as in `void|mapping args`, has no more. The
 * cross-file fallback searched the inherit chain by bare NAME with no knowledge
 * of the receiver, so `pkt->ip` on a mapping came back
 * pointing at an `ip` in `Stdio.pmod` — 1,747 such answers across Roxen 6.1.
 *
 * **`array` is the exception and must keep answering.** `array(Obj) as;
 * as->twice()` automaps and returns one result per element, so an array of a
 * class does have members. Suppressing it would trade a wrong answer for a
 * missing one.
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { createTestServer, waitForIndexed, type TestServer } from "./helpers";
import { PIKE_BINARY, pikeAvailable } from "../helpers/pikeAvailable";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";

// `shared` is declared in a file the consumer inherits, so the bare-name
// fallback has something to find — which is exactly what must not happen for
// the memberless receivers.
const BASE_SRC = `int shared() { return 1; }
`;

const MAIN_SRC = `inherit "abase";

class Obj { int shared() { return 9; } }

int probe(mapping m, multiset ms, string s, int i, float f,
          array(Obj) as, Obj o, void|mapping vm, int|string is, object ob)
{
  return m->shared + ms->shared + s->shared + i->shared + f->shared
       + sizeof(as->shared()) + o->shared() + vm->shared + is->shared + ob->shared();
}
object any;
#define SHARED any->shared()
`;

interface DefinitionResult { uri: string; range: { start: { line: number } } }

let tempRoot: string;
let mainUri: string;
let server: TestServer;

async function definitionAt(line: number, character: number): Promise<DefinitionResult | null> {
  const result = await server.client.sendRequest("textDocument/definition", {
    textDocument: { uri: mainUri },
    position: { line, character },
  });
  if (!result) return null;
  return (Array.isArray(result) ? result[0] : result) as DefinitionResult;
}

beforeAll(async () => {
  tempRoot = mkdtempSync(join(tmpdir(), "pike-arrow-recv-"));
  writeFileSync(join(tempRoot, "abase.pike"), BASE_SRC);
  writeFileSync(join(tempRoot, "main.pike"), MAIN_SRC);

  mainUri = pathToFileURL(join(tempRoot, "main.pike")).href;
  server = await createTestServer({ rootUri: pathToFileURL(tempRoot).href });
  server.openDoc(pathToFileURL(join(tempRoot, "abase.pike")).href, BASE_SRC);
  server.openDoc(mainUri, MAIN_SRC);
  // openDoc only writes the notification; wait until every opened file is
  // indexed so the first query cannot race that work.
  await waitForIndexed(server, [
    pathToFileURL(join(tempRoot, "abase.pike")).href,
    mainUri,
  ]);
});

afterAll(async () => {
  await server.teardown();
  rmSync(tempRoot, { recursive: true, force: true });
});

// `       + sizeof(as->shared()) + o->shared() + vm->shared + is->shared + ob->shared();`
const AUTOMAP_LINE = 8;
/** Pike knows that indexing a multiset gives 0 or 1; hover shows that and no declaration. */
const MEMBERLESS: Array<[label: string, receiver: string, type?: string]> = [
  ["mapping", "m"], ["multiset", "ms", "int"], ["string", "s"], ["int", "i"], ["float", "f"],
  ["void|mapping", "vm"], ["int|string", "is"],
];

describe("a container or primitive receiver names no declaration", () => {
  for (const [label, receiver, type] of MEMBERLESS) {
    test(`${label} receiver answers nothing`, async () => {
      const lines = MAIN_SRC.split("\n");
      const line = lines.findIndex(text => text.includes(` ${receiver}->shared`));
      const character = lines[line].indexOf(` ${receiver}->shared`) + receiver.length + 3;
      expect(await definitionAt(line, character)).toBeNull();
      const hover = await server.client.sendRequest("textDocument/hover", {
        textDocument: { uri: mainUri }, position: { line, character },
      }) as { contents: { value: string } } | null;
      expect(hover?.contents.value ?? null)
        .toBe(type ? `\`\`\`pike\n${type}\n\`\`\`\n\nThe compiler's type of \`${receiver}->shared\`` : null);
    });
  }
});

test("a receiver of unknown type gets no answer from another object's member", async () => {
  // `ob` can be anything. That this file inherits a `shared` says nothing of it.
  expect(await definitionAt(AUTOMAP_LINE, MAIN_SRC.split("\n")[AUTOMAP_LINE].indexOf("ob->shared") + 4)).toBeNull();
  const macroLine = MAIN_SRC.split("\n").findIndex(line => line.startsWith("#define"));
  expect(await definitionAt(macroLine, "#define SHARED any->".length)).toBeNull();
});

describe("receivers that do have members still answer", () => {
  test("an array of a class automaps to the element's member", async () => {
    const line = AUTOMAP_LINE;
    const column = MAIN_SRC.split("\n")[line].indexOf("as->shared") + 4;
    const def = await definitionAt(line, column);
    expect(def).not.toBeNull();
    expect(def!.uri).toEndWith("main.pike");
  });

  test("a class-typed receiver resolves to that class's member", async () => {
    const line = AUTOMAP_LINE;
    const column = MAIN_SRC.split("\n")[line].indexOf("o->shared") + 3;
    const def = await definitionAt(line, column);
    expect(def).not.toBeNull();
    expect(def!.uri).toEndWith("main.pike");
    // `Obj::shared`, not the inherited `abase::shared` of the same name.
    expect(def!.range.start.line).toBe(2);
  });
});

/**
 * A variable declared `object x` is what it was last given, as far as the text
 * of the function says. That is a good place to jump to and no reason to edit
 * a program: rename still refuses.
 */
test.skipIf(!pikeAvailable)("an undeclared receiver leads to the member of the last value assigned above", async () => {
  const lines = [
    "class A { int v() { return 5; } }", "class B { int v() { return 6; } }", "object x;",
    "int main() {", "  x = A();", "  write(\"%d\", x->v());", "  x = B();", "  write(\"%d\", x->v());",
    "  other();", "  return 0;", "}", "void other() { write(\"%d\", x->v()); }",
  ];
  const dir = mkdtempSync(join(tmpdir(), "pike-assigned-"));
  const file = join(dir, "main.pike");
  writeFileSync(file, lines.join("\n"));
  const session = await createTestServer({ rootUri: pathToFileURL(dir).href });
  try {
    expect(execFileSync(PIKE_BINARY, [file], { encoding: "utf8" })).toBe("566");
    const uri = session.openDoc(pathToFileURL(file).href, lines.join("\n"));
    const lineOfTarget = async (line: number): Promise<number | undefined> => {
      const position = { line, character: lines[line].indexOf("->v") + 2 };
      const target = await session.client.sendRequest("textDocument/definition", { textDocument: { uri }, position }) as DefinitionResult | null;
      return target?.range.start.line;
    };
    // The last is in another function, where nothing says what `x` holds by then.
    expect([await lineOfTarget(5), await lineOfTarget(7), await lineOfTarget(11)]).toEqual([0, 1, undefined]);
    const renaming = session.client.sendRequest("textDocument/rename", {
      textDocument: { uri }, position: { line: 0, character: 14 }, newName: "w" });
    await expect(renaming).rejects.toThrow("Declaring the type of that variable makes the rename possible.");
  } finally {
    await session.teardown();
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * A dotted path names a module, and its member belongs to that module.
 *
 * `Image.PNG.encode` is `encode` of `Image.PNG`. When the path cannot be
 * resolved the answer is nothing — not whichever `encode` the bare-name search
 * turns up in the inherit chain. Roxen's `configuration.pike` had three of
 * these (`ADT.Table.ASCII.encode`, `Image.JPEG.encode`, `Image.PNG.encode`)
 * all answering the same unrelated `encode` in `Variable.pmod`.
 */
describe("a dotted module path binds its member", () => {
  test("an unresolvable path does not fall back to a same-named symbol", async () => {
    // `abase.pike` declares `shared`, and main.pike inherits it — so the
    // bare-name search has an answer available and must not give it.
    const src = 'inherit "abase";\nint probe() { return Nonexistent.Thing.shared(); }\n';
    const dir = mkdtempSync(join(tmpdir(), "pike-dot-path-"));
    writeFileSync(join(dir, "abase.pike"), BASE_SRC);
    writeFileSync(join(dir, "m.pike"), src);
    const uri = pathToFileURL(join(dir, "m.pike")).href;

    const s = await createTestServer({ rootUri: pathToFileURL(dir).href });
    try {
      s.openDoc(pathToFileURL(join(dir, "abase.pike")).href, BASE_SRC);
      s.openDoc(uri, src);
      // A null answer is the assertion, so it must not come from querying
      // before the files are indexed.
      await waitForIndexed(s, [pathToFileURL(join(dir, "abase.pike")).href, uri]);
      const result = await s.client.sendRequest("textDocument/definition", {
        textDocument: { uri },
        position: { line: 1, character: src.split("\n")[1].indexOf("shared") },
      });
      expect(result).toBeNull();
    } finally {
      await s.teardown();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// #312, #317: `throttler.pike` and `shared.pike` are module files of the
// workspace. Pike 8.0.1116 looks a member up in the value, never in them: with
// `throttler = .other();` it calls the `throttle` of other.pike.
describe("a module file with the name of the receiver or the member is no answer", () => {
  const FILES = {
    "vars.pike": "object throttler;\n",
    "throttler.pike": "void throttle(int a) { }\n",
    "shared.pike": "int shared() { return 1; }\n",
    "Tool.pmod": "class Box { int size() { return 1; } }\nint shared() { return 2; }\n",
    "user.pike": `inherit "vars.pike";
void f(mapping args, object o) {
  throttler->throttle(1); // inherited variable
  args->shared; // mapping key
  o->shared(); // object
  args["x"].shared; // indexed
  o->self().shared; // called
  .Tool.shared(); // module
  Tool.Box()->size(); // class
}
`,
  };
  let root: string;
  let own: TestServer;
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "pike-arrow-files-"));
    for (const [name, text] of Object.entries(FILES)) writeFileSync(join(root, name), text);
    own = await createTestServer({ rootUri: pathToFileURL(root).href });
    own.openDoc(pathToFileURL(join(root, "user.pike")).href, FILES["user.pike"]);
  });
  afterAll(async () => {
    await own.teardown();
    rmSync(root, { recursive: true, force: true });
  });
  test.each([
    ["inherited variable", "throttle(", null], ["mapping key", "shared", null], ["object", "shared", null],
    ["indexed", "shared", null], ["called", "shared", null],
    ["module", "shared", "Tool.pmod"], ["class", "size", "Tool.pmod"],
  ])("%s", async (label, member, expected) => {
    const lines = FILES["user.pike"].split("\n");
    const line = lines.findIndex(text => text.endsWith(`// ${label}`));
    const answer = await own.client.sendRequest("textDocument/definition", {
      textDocument: { uri: pathToFileURL(join(root, "user.pike")).href },
      position: { line, character: lines[line].indexOf(member) + 1 },
    }) as DefinitionResult | null;
    expect(answer?.uri.split("/").pop() ?? null).toBe(expected);
  });
});

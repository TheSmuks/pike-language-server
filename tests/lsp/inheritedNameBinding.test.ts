/**
 * A name reached through an inherit binds only where Pike binds it (#200).
 *
 * Method: one workspace holds the same declarations twice, as a directory
 * module (M.pmod/module.pmod, with class Tag) and as a plain file (mfile.pike).
 * Each user file below is a case Pike 8.0.1116 ruled on; definition must give
 * Pike's answer, and Find References on the declaration must list exactly the
 * uses Pike binds to it. Before the fix, references matched every unresolved
 * name along a dependency edge, and definition searched the whole inherited
 * file, so Roxen's rxmltags.pike got 92 false references to RXML's
 * `protected object Roxen`.
 *
 * Pike's rulings (each file compiled with a main()):
 *   a_class      class T { inherit .M.Tag; … Roxen … }   Undefined identifier Roxen.
 *   e_class_pub  class T { inherit .M.Tag; … pub … }     Undefined identifier pub.
 *   g_file_prot  inherit "mfile"; … Roxen + pub …        "M.protected" "M.public"
 *   h_file_priv  inherit "mfile"; … hidden …             Undefined identifier hidden.
 *   m_sibling    class Y { inherit "mfile"; } class X { … pub … }
 *                                                        Undefined identifier pub.
 *   n_nested     class Outer { inherit "mfile"; class Nested { … pub … } }
 *                                                        "M.public"
 *   k_member     class T { inherit .M.Tag; … tagvar … }  "Tag.member"
 *   p_outer_inh  class T { inherit .P.C; … pub … }       Undefined identifier pub.
 *                (P's module.pmod does `inherit "../mfile";` at top level,
 *                and `.P.pub` is "M.public" — but C does not inherit it.)
 *   q_two        class T { inherit .P.Tag2; inherit .P.Frame; … basevar … }
 *                                                        "Base.member"
 *                (Frame inherits Base; both classes live in one file.)
 *   w_macro      #define PUB() .M.pub
 *                class T { inherit .M.Tag; … PUB() … }   "M.public"
 *                (a macro body binds where it expands, so its `pub` stays a
 *                reference — Roxen's `#define _(X) RXML.get_var(X, 0)`.)
 *   M.pmod/sib   mixed f() { return pub; }               Undefined identifier pub.
 *                (a file beside module.pmod does not see its names; `.pub`
 *                would be needed — Roxen's RXML.pmod/PXml.pike `Roxen` case.)
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { createTestServer, waitForIndexed, type TestServer } from "./helpers";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";

const DECLARATIONS = `protected string Roxen = "M.protected";
private string hidden = "M.private";
string pub = "M.public";
class Tag { string tagvar = "Tag.member"; }
`;

// Each user file writes the probed name once, on the line holding `return`.
const FILES: Record<string, string> = {
  "M.pmod/module.pmod": DECLARATIONS,
  "P.pmod/module.pmod": `inherit "../mfile";
class C { int cv = 7; }
class Base { string basevar = "Base.member"; }
class Frame { inherit Base; }
class Tag2 { int t2; }
`,
  "mfile.pike": DECLARATIONS,
  "M.pmod/sib.pike": `mixed f() { return pub; }\n`,
  "w_macro.pike": `#define PUB() .M.pub\nclass T { inherit .M.Tag; mixed f() { return PUB(); } }\n`,
  "a_class.pike": `class T { inherit .M.Tag; mixed f() { return Roxen; } }\n`,
  "e_class_pub.pike": `class T { inherit .M.Tag; mixed f() { return pub; } }\n`,
  "g_file_prot.pike": `inherit "mfile";\nmixed f() { return Roxen + pub; }\n`,
  "h_file_priv.pike": `inherit "mfile";\nmixed f() { return hidden; }\n`,
  "m_sibling.pike": `class Y { inherit "mfile"; }\nclass X { mixed f() { return pub; } }\n`,
  "n_nested.pike": `class Outer { inherit "mfile";\n class Nested { mixed f() { return pub; } } }\n`,
  "k_member.pike": `class T { inherit .M.Tag; mixed f() { return tagvar; } }\n`,
  "p_outer_inh.pike": `class T { inherit .P.C; mixed f() { return pub; } }\n`,
  "q_two.pike": `class T { inherit .P.Tag2; inherit .P.Frame; mixed f() { return basevar; } }\n`,
};

let root: string;
let server: TestServer;
const uriOf = (file: string) => pathToFileURL(join(root, file)).href;
const label = (uri: string, line: number) => `${uri.slice(pathToFileURL(root).href.length + 1)}:${line}`;

async function definitionOf(file: string, name: string): Promise<string | null> {
  const lines = FILES[file].split("\n");
  const line = lines.findIndex(text => text.includes("return"));
  const character = lines[line].indexOf(name, lines[line].indexOf("return"));
  const result = await server.client.sendRequest("textDocument/definition", {
    textDocument: { uri: uriOf(file) }, position: { line, character },
  }) as { uri: string; range: { start: { line: number } } }[] | { uri: string; range: { start: { line: number } } } | null;
  const location = Array.isArray(result) ? result[0] : result;
  return location ? label(location.uri, location.range.start.line) : null;
}

async function referencesTo(file: string, line: number, character: number): Promise<string[]> {
  const result = await server.client.sendRequest("textDocument/references", {
    textDocument: { uri: uriOf(file) }, position: { line, character },
    context: { includeDeclaration: false },
  }) as { uri: string; range: { start: { line: number } } }[] | null;
  return (result ?? []).map(l => label(l.uri, l.range.start.line)).sort();
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "pike-inherited-binding-"));
  mkdirSync(join(root, "M.pmod"));
  mkdirSync(join(root, "P.pmod"));
  for (const [file, text] of Object.entries(FILES)) writeFileSync(join(root, file), text);
  server = await createTestServer({ rootUri: pathToFileURL(root).href });
  for (const [file, text] of Object.entries(FILES)) server.openDoc(uriOf(file), text);
  await waitForIndexed(server, Object.keys(FILES).map(uriOf));
});

afterAll(async () => {
  await server.teardown();
  rmSync(root, { recursive: true, force: true });
});

describe("definition through an inherit", () => {
  test("a class inherit does not expose its module's top level", async () => {
    expect(await definitionOf("a_class.pike", "Roxen")).toBeNull();
    expect(await definitionOf("e_class_pub.pike", "pub")).toBeNull();
  });
  test("a class inherit exposes the class's members", async () => {
    expect(await definitionOf("k_member.pike", "tagvar")).toBe("M.pmod/module.pmod:3");
  });
  test("a class inherit does not expose what its file inherits", async () => {
    expect(await definitionOf("p_outer_inh.pike", "pub")).toBeNull();
  });
  test("two classes from one file are both searched", async () => {
    expect(await definitionOf("q_two.pike", "basevar")).toBe("P.pmod/module.pmod:2");
  });
  test("a file inherit exposes protected and public, not private", async () => {
    expect(await definitionOf("g_file_prot.pike", "Roxen")).toBe("mfile.pike:0");
    expect(await definitionOf("g_file_prot.pike", "pub")).toBe("mfile.pike:2");
    expect(await definitionOf("h_file_priv.pike", "hidden")).toBeNull();
  });
  test("a file beside module.pmod does not see its names", async () => {
    expect(await definitionOf("M.pmod/sib.pike", "pub")).toBeNull();
  });
  test("a sibling class's inherit is out of reach, an outer class's is not", async () => {
    expect(await definitionOf("m_sibling.pike", "pub")).toBeNull();
    expect(await definitionOf("n_nested.pike", "pub")).toBe("mfile.pike:2");
  });
});

describe("references across files keep only real bindings", () => {
  test("module-level names reached only through a class inherit, or a macro", async () => {
    expect(await referencesTo("M.pmod/module.pmod", 0, 17)).toEqual([]); // Roxen
    expect(await referencesTo("M.pmod/module.pmod", 2, 7)).toEqual(["w_macro.pike:0"]); // pub
  });
  test("a class member reached through its class", async () => {
    expect(await referencesTo("M.pmod/module.pmod", 3, 19)).toEqual(["k_member.pike:0"]); // tagvar
  });
  test("file members by visibility", async () => {
    expect(await referencesTo("mfile.pike", 0, 17)).toEqual(["g_file_prot.pike:1"]); // Roxen
    expect(await referencesTo("mfile.pike", 1, 15)).toEqual([]); // hidden (private)
    expect(await referencesTo("mfile.pike", 2, 7)).toEqual(["g_file_prot.pike:1", "n_nested.pike:1"]); // pub
  });
});

/**
 * What the code before `o->` says `o` holds there: the last assignment that
 * every path runs, and the type checks passed since (ADR 0067, #313).
 *
 * Pike says what the variable really held. Each case is the body of a function
 * with one access, written `o->§`. For Pike it becomes `see(o)`, which prints
 * the class of `o`; the function runs for z = 0, 1, 2. For the server it is
 * asked as it is, once more half-typed (no `;`, no name), and for Go to
 * Definition with each member's name.
 *
 * In an exact case the members offered are those of the classes Pike saw, no
 * more and no fewer. Where the rule does not hold the server gives the guess it
 * gave before: those members are written out, and were read from the server
 * without the feature by running this file there.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { PIKE_BINARY, pikeAvailable } from "../helpers/pikeAvailable";
import { createTestServer, type TestServer } from "./helpers";

const CLASSES = `class Dog { int bark() { return 1; } }
class Cat { int meow() { return 1; } }
class Animal { int walk() { return 1; } }
class Puppy { inherit Animal; int yip() { return 1; } }
class Dict { int look() { return 1; } int _is_type(string type) { return type == "mapping"; } }
array(Dog) dogs() { return ({ Dog() }); }
mixed pick(int z) { return ({ ([]), Dog(), Cat() })[z]; }
object(Dog)|mapping dog_or_map(int z) { return z ? Dog() : ([]); }
`;
const SEE = `mapping(program:string) names = ([ Dog: "Dog", Cat: "Cat", Animal: "Animal", Puppy: "Puppy", Dict: "Dict" ]);
multiset(string) seen = (<>);
int see(mixed o) { seen[objectp(o) ? names[object_program(o)] : sprintf("%t", o)] = 1; return 1; }
`;
const MEMBERS: Record<string, string[]> = {
  Dog: ["bark"], Cat: ["meow"], Animal: ["walk"], Puppy: ["walk", "yip"], Dict: ["_is_type", "look"],
};
const OWN = new Set(Object.values(MEMBERS).flat());

interface Case { name: string; body: string; parameters?: string; before?: string }

const as = (name: string, body: string, more: Partial<Case> = {}): Case => ({ name, body, ...more });

const ASSIGNED: Case[] = [
  as("after a declaration without a value", "object o; o = Dog(); o->§;"),
  as("after another first value", "object o = Cat(); o = Dog(); o->§;"),
  as("a class that inherits the declared one", "Animal o; o = Puppy(); o->§;"),
  as("the value a variable is declared with", "Animal o = Puppy(); o->§;"),
  as("of a class of its own, where a module is declared", "object(Stdio) o = Dog(); o->§;"),
  as("of a parameter", "o = Dog(); o->§;", { parameters: "int z, void|object o" }),
  as("from inside a block", "object o; o = Dog(); if (z) { o->§; }"),
  as("in a block that ended", "object o = Cat(); { o = Dog(); } o->§;"),
  as("from inside a loop that does not assign", "object o = Cat(); o = Dog(); while (z-- > 0) { o->§; }"),
  as("in the condition before it", "object o = Cat(); if ((o = Dog()) && o->§) z++;"),
  as("in the condition of the branch", "object o = Cat(); if (z && (o = Dog())) o->§;"),
  as("what a branch that returns assigned does not count", "object o; o = Dog(); if (z) { o = Cat(); return; } o->§;"),
  as("what the other branch assigned does not count", "object o = Cat(); if (z) o = Dog(); else { o->§; }"),
  as("in the same case of a switch", "object o = Cat(); switch (z) { case 0: o = Dog(); o->§; break; }"),
  as("in the first part of a for", "object o = Cat(); for (o = Dog(); z-- > 0; ) o->§;"),
  as("by foreach", "object o = Cat(); foreach (dogs(), o) o->§;"),
  as("by foreach that declares it", "array(Puppy) puppies = ({ Puppy() }); foreach (puppies, Animal o) o->§;"),
  as("by foreach with an index", "array(Puppy) puppies = ({ Puppy() }); foreach (puppies; int i; Animal o) o->§;"),
  as("from another variable", "object c = Cat(); c = Dog(); object o; o = c; o->§;"),
  as("in a lambda, when nothing after it assigns", "object o = Cat(); o = Dog(); function g = lambda() { o->§; }; g();"),
  as("the right side still reads the value before", "object o = Dog(); o = (o->§, Cat());"),
  as("a macro that only reads", "object o = Cat(); o = Dog(); SEE_IT(o); o->§;", { before: "#define SEE_IT(v) sizeof(({ v }))\n" }),
  as("in the arm of the same #if", "object o = Cat();\n#if 1\no = Dog(); o->§;\n#endif\n"),
];

/**
 * The members after each are those of the guess: every value given near the
 * access. The last list is for the half-typed text, where that differs.
 */
const GUESSED: [Case, string[], string[]?][] = [
  [as("in one branch only", "object o = Cat(); if (z) o = Dog(); o->§;"), ["bark", "meow"]],
  [as("in both branches, each another", "object o; if (z) o = Dog(); else o = Cat(); o->§;"), ["bark", "meow"]],
  [as("in the body of a loop", "object o = Cat(); while (z-- > 0) o = Dog(); o->§;"), ["bark", "meow"]],
  [as("later in the loop around", "object o = Cat(); while (z-- > 0) { o->§; o = Dog(); }"), ["bark", "meow"], ["meow"]],
  [as("in the step of a for", "object o; for (o = Cat(); z-- > 0; o = Dog()) o->§;"), ["bark", "meow"]],
  [as("by a lambda", "object o = Cat(); function g = lambda() { o = Dog(); }; if (z) g(); o->§;"), ["bark", "meow"]],
  [as("by a local function", "object o = Cat(); void g() { o = Dog(); }; if (z) g(); o->§;"), ["bark", "meow"]],
  [as("after the lambda that reads it", "object o = Dog(); function g = lambda() { o->§; }; if (z) o = Cat(); g();"), ["bark", "meow"]],
  [as("in the case before, which falls through", "object o = Cat(); switch (z) { case 0: o = Dog(); case 1: o->§; }"), ["bark", "meow"], ["meow"]],
  [as("behind &&", "object o = Cat(); z && (o = Dog()); o->§;"), ["bark", "meow"]],
  [as("in a ?:", "object o = Cat(); z ? (o = Dog()) : 0; o->§;"), ["bark", "meow"]],
  [as("in a catch", "object o = Cat(); catch { if (z) error(\"x\"); o = Dog(); }; o->§;"), ["bark", "meow"]],
  [as("in the arm of another #if", "object o = Cat();\n#ifdef NEVER\no = Dog();\n#endif\no->§;"), ["bark", "meow"]],
  [as("in a branch that breaks out of the loop", "object o = Cat(); while (1) { if (z) { o = Dog(); break; } break; } o->§;"), ["bark", "meow"]],
  [as("by a macro", "object o = Dog(); if (z) SET(o); o->§;", { before: "#define SET(v) v = Cat()\n" }), ["bark"]],
  [as("before a branch that error() ends", "object o = Cat(); if (z) { o = Dog(); if (z > 1) error(\"x\"); } o->§;"), ["bark", "meow"]],
];

const CHECKED: Case[] = [
  as("in the branch", "if (mappingp(o)) { o->§; }"),
  as("in else", "if (mappingp(o)) ; else { o->§; }"),
  as("negated", "if (!mappingp(o)) { o->§; }"),
  as("after a return", "if (mappingp(o)) return; o->§;"),
  as("after a return, negated", "if (!mappingp(o)) return; o->§;"),
  as("after a return in else", "if (objectp(o)) ; else return; o->§;"),
  as("behind &&", "mappingp(o) && o->§;"),
  as("behind || ", "mappingp(o) || o->§;"),
  as("in ?:", "mappingp(o) ? 0 : o->§;"),
  as("in ?:, true", "mappingp(o) ? o->§ : 0;"),
  as("in a loop with the condition", "while (mappingp(o)) { o->§; break; }"),
  as("after a continue", "foreach (({ 1 }), int i) { if (mappingp(o)) continue; o->§; }"),
  as("one of two", "if (z >= 0 && mappingp(o)) o->§;"),
  as("neither of two", "if (mappingp(o) || z < 0) return; o->§;"),
  as("until an assignment", "if (mappingp(o)) { o = Dog(); o->§; }"),
  as("two checks", "if (!mappingp(o)) if (!stringp(o)) o->§;"),
  as("in a lambda", "if (mappingp(o)) return; function g = lambda() { o->§; }; g();"),
].map(each => ({ ...each, body: `object(Dog)|mapping o = dog_or_map(z); ${each.body}` }));

const UNCHECKED: [Case, string[]][] = ([
  ["either of two", "if (mappingp(o) || z) o->§;"],
  ["not both", "if (!(mappingp(o) && z > 1)) o->§;"],
  ["another variable", "mapping|int p = z; if (mappingp(p)) return; o->§;"],
  ["assigned since, in a branch", "if (!mappingp(o)) return; if (z == 0) o = Dog(); o->§;"],
  ["when error() ends the branch", "if (!mappingp(o)) error(\"x\"); o->§;"],
] as const).map(([name, body]) => [as(name, `object(Dog)|mapping o = dog_or_map(z); ${body}`), ["bark"]]);

let server: TestServer;
let documents = 0;
beforeAll(async () => { server = await createTestServer(); });
afterAll(async () => { await server.teardown(); });

const program = ({ body, before = "", parameters = "int z" }: Case, access: string): string =>
  `${CLASSES}${before}void f(${parameters}) { ${body.replace("o->§", access)} }\n`;

/** The classes Pike saw at the access, "mapping" and the like for other values. */
function seenBy(asked: Case): string[] {
  const directory = mkdtempSync(join(tmpdir(), "flow-typing-"));
  try {
    const path = join(directory, "seen.pike");
    const calls = [0, 1, 2].map(z => `catch(f(${z}));`).join(" ");
    writeFileSync(path, `${SEE}${program(asked, "see(o)")}int main() { ${calls} write("%s", sort(indices(seen)) * " "); }\n`);
    const { status, stdout, stderr } = spawnSync(PIKE_BINARY, [path], { encoding: "utf8" });
    if (status !== 0) throw new Error(`${asked.name}: ${stderr}`);
    return stdout.split(" ").filter(Boolean);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const membersOf = (classes: string[]): string[] => [...new Set(classes.flatMap(name => MEMBERS[name] ?? []))].sort();

function open(text: string): { uri: string; positionOf: (place: string) => { line: number; character: number } } {
  const uri = server.openDoc(`file:///flow-typing/${documents++}.pike`, text);
  return { uri, positionOf: place => {
    const before = text.slice(0, text.indexOf(place) + place.length).split("\n");
    return { line: before.length - 1, character: before[before.length - 1].length };
  } };
}

async function offered(text: string): Promise<string[]> {
  const { uri, positionOf } = open(text);
  const position = positionOf("o->");
  const { items } = await server.client.sendRequest("textDocument/completion", { textDocument: { uri }, position }) as { items: { label: string }[] };
  return items.map(({ label }) => label).filter(label => OWN.has(label)).sort();
}

/** The members Go to Definition finds after `o->`, of those any class has. */
async function defined(asked: Case): Promise<string[]> {
  const found: string[] = [];
  for (const member of OWN) {
    const { uri, positionOf } = open(program(asked, `o->${member}()`));
    const { line, character } = positionOf(`o->${member}`);
    const definition = await server.client.sendRequest("textDocument/definition", { textDocument: { uri }, position: { line, character: character - 1 } });
    if ([definition ?? []].flat().length > 0) found.push(member);
  }
  return found.sort();
}

async function answers(asked: Case): Promise<{ typed: string[]; halfTyped: string[]; defined: string[] }> {
  // As a new statement at the end of a line, or inside brackets the editor has closed.
  const half = { ...asked, body: asked.body.replace("o->§;", "o->\n") };
  return { typed: await offered(program(asked, "o->bark()")), halfTyped: await offered(program(half, "o->")), defined: await defined(asked) };
}

const same = (members: string[]): Awaited<ReturnType<typeof answers>> => ({ typed: members, halfTyped: members, defined: members });

describe.skipIf(!pikeAvailable)("the members of what was assigned last", () => {
  test.each(ASSIGNED.map(each => [each.name, each] as const))("%s", async (_, asked) => {
    const members = membersOf(seenBy(asked));
    expect(members).not.toEqual([]);
    expect(await answers(asked)).toEqual(same(members));
  });
});

describe.skipIf(!pikeAvailable)("the guess, when it is assigned", () => {
  test.each(GUESSED.map(([asked, members, halfTyped]) => [asked.name, asked, members, halfTyped ?? members] as const))("%s", async (_, asked, members, halfTyped) => {
    expect(await answers(asked)).toEqual({ ...same(members), halfTyped });
    if (asked.name !== "by a macro") expect(members).toEqual(expect.arrayContaining(membersOf(seenBy(asked))));
  });
});

describe.skipIf(!pikeAvailable)("the members that pass a type check", () => {
  test.each(CHECKED.map(each => [each.name, each] as const))("%s", async (_, asked) => {
    const seen = seenBy(asked);
    expect(seen).not.toEqual([]);
    expect(await answers(asked)).toEqual(same(membersOf(seen)));
  });
});

describe.skipIf(!pikeAvailable)("the declared type, when the check is", () => {
  test.each(UNCHECKED.map(([asked, members]) => [asked.name, asked, members] as const))("%s", async (_, asked, members) => {
    expect(await answers(asked)).toEqual(same(members));
  });
});

/** Each function with the other type of the variable, and a value of it. */
const FUNCTIONS: [string, string, string][] = [
  ["stringp", "string", `"a"`], ["intp", "int", "1"], ["floatp", "float", "1.0"], ["arrayp", "array(int)", "({ 1 })"],
  ["mappingp", "mapping", "([])"], ["multisetp", "multiset", "(<>)"], ["functionp", "function", "dogs"], ["programp", "program", "Dog"],
];

describe.skipIf(!pikeAvailable)("each function that checks a type", () => {
  const holding = (type: string, value: string, body: string): Case => as(type, `object(Dog)|${type} o = z ? Dog() : ${value}; ${body}`);

  test.each(FUNCTIONS)("%s", async (name, type, value) => {
    for (const body of [`if (${name}(o)) o->§;`, `if (!${name}(o)) o->§;`, `if (!objectp(o)) o->§;`, `if (objectp(o)) o->§;`]) {
      const asked = holding(type, value, body);
      expect({ body, ...await answers(asked) }).toEqual({ body, ...same(membersOf(seenBy(asked))) });
    }
  });

  // An object with `() is callable, so the class stays; nothing says that it has none.
  test("callablep", async () => {
    for (const body of ["if (callablep(o)) o->§;", "if (!callablep(o)) o->§;"]) expect(await answers(holding("function", "dogs", body))).toEqual(same(["bark"]));
  });

  test("an object whose _is_type() says it is a mapping stays one of its class", async () => {
    const asked = as("Dict", "object(Dict)|string o = z ? Dict() : \"a\"; if (!mappingp(o)) return; o->§;");
    expect(seenBy(asked)).toEqual(["Dict"]);
    expect(await answers(asked)).toEqual(same(["_is_type", "look"]));
  });
});

describe("no flow, but the guess", () => {
  const guess = as("", "o = Dog(); o->§;", { before: "object o = Cat();\n" });

  test("for a member of a class or file, which any call can change", async () => {
    expect((await answers(guess)).typed).toEqual(["bark", "meow"]);
    const inClass = `${CLASSES}class Kennel { object o = Cat(); void f() { o = Dog(); o->bark(); } }\n`;
    expect(await offered(inClass)).toEqual(["bark", "meow"]);
  });

  test("for a variable whose name stands in more places than are looked at", async () => {
    const using = (count: number): Case => as("", `object o = Cat(); o = Dog(); ${"o;".repeat(count - 3)} o->§;`);
    expect((await answers(using(400))).typed).toEqual(["bark"]);
    expect((await answers(using(401))).typed).toEqual(["bark", "meow"]);
  });

  test("in a function longer than is looked at", async () => {
    const long = (count: number): Case => as("", `object o = Cat(); o = Dog(); ${`${" ".repeat(999)}\n`.repeat(count)} o->§;`);
    expect((await answers(long(199))).typed).toEqual(["bark"]);
    expect((await answers(long(201))).typed).toEqual(["bark", "meow"]);
  });
});

test("in the arm of a ?: whose other side is not typed yet", async () => {
  for (const access of ["o->\n", "o?->\n"]) {
    const { uri, positionOf } = open(`${CLASSES}void f(int z) { object o = Cat(); o = Dog(); int i = z ? ${access} }\n`);
    const { items } = await server.client.sendRequest("textDocument/completion", { textDocument: { uri }, position: positionOf(access.trim()) }) as { items: { label: string }[] };
    expect({ access, members: items.map(({ label }) => label).filter(label => OWN.has(label)) }).toEqual({ access, members: ["bark"] });
  }
});

/** Half a statement, with the brackets that an editor closes by itself, or without. */
const HALF = [
  "o->§", "see(o->§)", "see(o->§", "int k = see(see(o->§))", "return z ? (o->§)", "return z ? see(o->§)", "return z ? see(o->§",
  "array a = ({ o->§ })", "mapping m = ([ \"a\": o->§ ])", "multiset m = (< o->§ >)", "string t = sprintf(\"%d\", o->§)",
  "if (o->§)", "if (z && o->§", "if (o->§) {\n }", "if (o->§ && z)", "while (o->§)", "switch (o->§)", "switch (o->§) {\n }", "switch (o->§",
  "for (int i = o->§)", "for (int i = 0; i < see(o->§)", "for (int i = 0; i < see(o->§", "for (int i = 0; i < z; o->§)",
  "foreach (o->§)", "foreach (o->§", "foreach (o->§, int q)", "foreach (o->§; int k; int v)",
];

describe("in a statement that is half typed, the last assignment counts", () => {
  const BELOW = { "nothing": "\n}\n", "a comment": "\n  // No more.\n  /* Really. */\n}\nint last() { return 1; }\n", "statements": "\n  see(1);\n  return 2;\n}\nint last() { return 1; }\n" };

  test.each(HALF)("%s", async half => {
    for (const [below, text] of Object.entries(BELOW)) {
      const body = `${CLASSES}int see(mixed o) { return 1; }\nint f(int z) { object o = Cat(); o = Dog(); ${half}${text}`;
      expect({ below, members: await offered(body.replace("§", "")) }).toEqual({ below, members: ["bark"] });
    }
  });

  test.each([
    ["the body of a loop that assigns, on the line below", "while (o->§)\n  o = Cat();\n}\n", ["bark", "meow"]],
    ["a body in braces below", "while (o->§)\n{\n  o = Cat();\n}\n}\n", ["bark", "meow"]],
    ["the rest of the expression below", "if (z &&\n see(o->§)\n && z) z++;\n}\n", ["bark"]],
    ["the rest of the condition below, when this line's own bracket is open", "if (!z\n || !(o->§\n || !see(\"(\", z)\n ) z++;\n}\n", ["bark"]],
    ["the other side of a ?: below", "z = see(z ? o->§\n : 3);\n}\n", ["bark"]],
    ["the other side of a ?: below a call", "z = z ? see(o->§\n : 3;\n}\n", ["bark"]],
    ["the next entry of a mapping below", "mapping m = ([\n \"a\": o->§\n \"b\": z ]);\n}\n", ["bark"]],
    ["the other arguments below", "see(see(o->§),\n z);\n}\n", ["bark"]],
    ["the end of a block inside brackets below", "if (catch {\n z = see(o->§\n }) z++;\n}\n", ["bark"]],
    ["the brackets closed below", "see(({\n o->§\n}));\n}\n", ["bark"]],
  ])("%s", async (_, rest, members) => {
    const body = `${CLASSES}int see(mixed ... o) { return 1; }\nint f(int z) { object o = Cat(); o = Dog(); ${rest}`;
    expect(await offered(body.replace("§", ""))).toEqual(members);
  });
});

describe("while the rest is not typed yet, the names of this place are read", () => {
  const labelsAt = async (text: string, place: string): Promise<string[]> => {
    const { uri, positionOf } = open(text);
    const { items } = await server.client.sendRequest("textDocument/completion", { textDocument: { uri }, position: positionOf(place) }) as { items: { label: string }[] };
    return items.map(({ label }) => label).sort();
  };

  test("this is the object of the class around, not of the file", async () => {
    const inherited = `int top;\nclass Set { int size; void create() { } }\nclass Both { inherit Set; void create() { Set me = this; me->\n } }\nint later() { return 1; }\n`;
    expect(await labelsAt(inherited, "me->")).toEqual(["create", "size"]);
  });

  test("the locals of the function are no members of this_object()", async () => {
    const copy = `int top;\nobject copy() { object c, t;\n c = object_program(t = this_object())(0);\n if (t) {\n c->\n } else if (top) {\n c->top = 1; }\n return c; }\n`;
    expect(await labelsAt(copy, "c->")).toEqual(["copy", "top"]);
  });

  test("a parameter hides the mapping of the same name that the file has", async () => {
    // As in protocols/http.pike of Roxen 6.1: without what follows, the function ends too early and its parameters are lost.
    const send = `${CLASSES}mapping o = ([]);\nvoid send(int z, Dog|void o) {\n#ifdef NEVER\n  z = 1;\n#else\n  z = 2;\n#endif\n  if (z) {\n    if (o) {\n      z = o->\n    }\n    z = 3;\n  } else {\n    z = 4;\n  }\n}\n`;
    expect(await labelsAt(send, "o->")).toEqual(["bark"]);
  });
});

test("where the code does not parse, only what is typed at the caret is made to", async () => {
  expect(await offered(`${CLASSES}void f() { object o = Cat(); o = Dog(); if ( { } o->bark(); }\n`)).toEqual(["bark", "meow"]);
});

describe.skipIf(!pikeAvailable)("a class that Pike implements in C (ADR 0064)", () => {
  test.each([
    ["assigned", "object o = Cat(); o = String.Buffer(); o->add(\"a\");"],
    ["checked", "String.Buffer|string o = z ? String.Buffer() : \"a\"; if (objectp(o)) o->add(\"a\");"],
  ])("%s", async (_, body) => {
    const { uri, positionOf } = open(program(as("", body), ""));
    const { line, character } = positionOf("o->add");
    const at = { textDocument: { uri }, position: { line, character: character - 1 } };
    const page = await server.client.sendRequest("textDocument/definition", at) as { uri: string };
    expect(page.uri).toEndWith("/String.Buffer.add.md");
    const hover = await server.client.sendRequest("textDocument/hover", at) as { contents: { value: string } };
    expect(hover.contents.value).toContain("Adds data to the buffer.");
  });
});

describe.skipIf(!pikeAvailable)("a check that only tells it is an object leaves the first value, for what Pike says of its member", () => {
  // `Calendar.now()` is declared to give an `object`, but its members can be read from it.
  test.each([
    ["mixed, when it is none the function returns", "mixed o = Calendar.now(); if (!objectp(o)) return;", "timezone"],
    ["mixed, in the branch", "mixed o = Calendar.now(); if (objectp(o))", "ruleset"],
  ])("%s", async (_, body, member) => {
    const { stdout } = spawnSync(PIKE_BINARY, ["-e", `write("%O", _typeof(Calendar.now()->${member}))`], { encoding: "utf8" });
    expect(stdout).toStartWith("function(");
    const { uri, positionOf } = open(`void f() { ${body} o->${member}(); }\n`);
    const { line, character } = positionOf(`o->${member}`);
    const at = { textDocument: { uri }, position: { line, character: character - 1 } };
    const hover = await server.client.sendRequest("textDocument/hover", at) as { contents: { value: string } } | null;
    expect(hover?.contents.value ?? "").toContain(`${stdout} ${member}`);
  });
});

describe.skipIf(!pikeAvailable)("a member of Pike's library has the signature of its source, not the one the index keeps", () => {
  const shownFor = async (text: string, member: string): Promise<string> => {
    const { uri, positionOf } = open(text);
    const { line, character } = positionOf(`o->${member}`);
    const at = { textDocument: { uri }, position: { line, character: character - 1 } };
    const hover = await server.client.sendRequest("textDocument/hover", at) as { contents: { value: string } };
    return hover.contents.value.split("```")[1].replace("pike\n", "").trim();
  };

  test.each([
    ["assigned", "object o = Stdio.File();"],
    ["declared", "Stdio.File o = Stdio.File();"],
  ])("Stdio.File()->close, %s", async (_, body) => {
    const { stdout } = spawnSync(PIKE_BINARY, ["-e", 'write("%O", _typeof(Stdio.File()->close))'], { encoding: "utf8" });
    expect(stdout).toBe("function(void | string : int)");
    expect(await shownFor(`void f() { ${body} o->close(); }\n`, "close")).toBe("int close(void|string how)");
  });

  test("Standards.ASN1.Types.Integer(4)->value", async () => {
    const { stdout } = spawnSync(PIKE_BINARY, ["-e", 'write("%d", object_program(Standards.ASN1.Types.Integer(4)->value) == Gmp.mpz)'], { encoding: "utf8" });
    expect(stdout).toBe("1");
    expect(await shownFor("void f() { object o = Standards.ASN1.Types.Integer(4); o->value; }\n", "value")).toBe("Gmp.mpz value");
  });
});

describe.skipIf(!pikeAvailable)("a class is compared as a class, not by its name", () => {
  const definitionIn = async (to: TestServer, uri: string, text: string, place: string) => {
    const before = text.slice(0, text.indexOf(place) + place.length).split("\n");
    const position = { line: before.length - 1, character: before[before.length - 1].length - 1 };
    return await to.client.sendRequest("textDocument/definition", { textDocument: { uri }, position }) as { uri: string; range: { start: { line: number } } } | null;
  };

  // As in base_server/cache.pike of Roxen 6.1.
  test("an inner class of the same name stays the declared one", async () => {
    const text = `class Entry { int size() { return 1; } }
mapping(string:Entry) all = ([]);
class Cache {
  class Entry { inherit global::Entry; int own() { return 2; } }
  void create() { all->a = Entry(); }
  int f() { int sum; foreach (values(all), Entry each) sum += each->own(); Entry one = all->a; return sum + one->own(); }
}
int main() { write("%d", Cache()->f()); }
`;
    const directory = mkdtempSync(join(tmpdir(), "flow-typing-"));
    try {
      writeFileSync(join(directory, "same.pike"), text);
      expect(spawnSync(PIKE_BINARY, [join(directory, "same.pike")], { encoding: "utf8" }).stdout).toBe("4");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
    const { uri } = open(text);
    for (const place of ["each->own", "one->own"]) expect((await definitionIn(server, uri, text, place))?.range.start.line).toBe(3);
  });

  test("a class of Pike's own source, open as a workspace, keeps the path it is declared with", async () => {
    const directory = mkdtempSync(join(tmpdir(), "flow-typing-"));
    mkdirSync(join(directory, "Stdio.pmod"));
    writeFileSync(join(directory, "Stdio.pmod/module.pmod"), "class UDP { inherit _Stdio.UDP; }\n");
    const own = await createTestServer({ rootUri: pathToFileURL(directory).href });
    try {
      const text = "void f() { Stdio.UDP udp = Stdio.UDP(); udp->bind(0); }\n";
      const uri = own.openDoc(pathToFileURL(join(directory, "main.pike")).href, text);
      expect((await definitionIn(own, uri, text, "udp->bind"))?.uri).toEndWith("/Stdio.UDP.bind.md");
    } finally {
      await own.teardown();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

/**
 * Completion after `->` and `.` knows the receivers Go to Definition knows (#280).
 *
 * Goal: every receiver whose type can be followed offers exactly the members
 * the compiled object has. Completion had its own, weaker type inference and
 * offered nothing for `mixed a = make();`, or the wrong list: the members of
 * the module Stdio for `mixed f = Stdio.File();`.
 *
 * Method: Pike runs the program and prints indices() of the receiver. The same
 * program goes to the server with the receiver half-typed, in the ways an
 * editor shows it while someone types, and completion must offer that list.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createTestServer, type TestServer } from "./helpers";
import { PIKE_BINARY, pikeAvailable } from "../helpers/pikeAvailable";

/** The worker finds it in modules/, where `pmp install` puts it. */
const hasIntrospect = existsSync(join(import.meta.dir, "../../modules/Introspect.pmod"));

const DOGS = `class Dog { int age; protected int secret; Dog pup() { return this; } }
class Puppy { inherit Dog; private int hidden; int squeak() { return hidden; } }
Dog make() { return Dog(); }
array(Dog) ds = ({ Dog() });
`;

/** What follows the receiver in the buffer while it is typed. */
const TYPED: { how: string; line: (receiver: string) => string }[] = [
  { how: "alone on its line", line: receiver => `${receiver}->` },
  { how: "with a first letter", line: receiver => `${receiver}->x` },
  { how: "in an open call", line: receiver => `write("%O", ${receiver}->` },
  { how: "in an open condition", line: receiver => `if (sizeof(ds) && ${receiver}->` },
  { how: "before a statement's end", line: receiver => `return ${receiver}->;` },
];

/** Receivers with the statement that declares them. The first five are the issue's. */
const RECEIVERS: { name: string; before: string; receiver: string }[] = [
  { name: "mixed from a call", before: "mixed a = make();", receiver: "a" },
  { name: "mixed from an array element", before: "mixed b = ds[0];", receiver: "b" },
  { name: "mixed foreach value", before: "foreach (ds, mixed c)", receiver: "c" },
  { name: "mixed from a chain of calls", before: "mixed d = make()->pup();", receiver: "d" },
  { name: "object from a class", before: "object g = Dog();", receiver: "g" },
  { name: "a chain with no variable", before: "", receiver: "make()->pup()" },
  { name: "a chain over two lines", before: "", receiver: "make()\n    ->pup()" },
  { name: "a cast", before: "mixed m = make();", receiver: "((object(Dog)) m)" },
  { name: "a class that inherits, on one line", before: "mixed p = Puppy();", receiver: "p" },
];

let root: string;
let server: TestServer;
let documents = 0;

async function completeAfter(text: string): Promise<string[]> {
  const uri = server.openDoc(pathToFileURL(join(root, `open${documents++}.pike`)).href, text.replace("|", ""));
  const before = text.slice(0, text.indexOf("|")).split("\n");
  const position = { line: before.length - 1, character: before.at(-1)!.length };
  const result = await server.client.sendRequest("textDocument/completion", { textDocument: { uri }, position });
  return (result as { items: { label: string }[] }).items.map(item => item.label).sort();
}

/** What Pike prints for indices() of an expression in a function of this program. */
function indicesOf(program: string, before: string, expression: string): string[] {
  const file = join(root, "oracle.pike");
  writeFileSync(file, `${program}int main() {\n  ${before}\n  { write("%s", indices(${expression}) * " "); return 0; }\n}\n`);
  const result = Bun.spawnSync([PIKE_BINARY, "-M", root, file], { cwd: root });
  expect(result.stderr.toString()).toBe("");
  // An operator overload is a member, but nobody writes it after `->`.
  return result.stdout.toString().split(" ").filter(name => /^\w+$/.test(name)).sort();
}

function inFunction(program: string, before: string, line: string): string {
  return `${program}int main() {\n  ${before}\n  ${line}|\n  return 0;\n}\n`;
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "receiver-types-"));
  server = await createTestServer({ rootUri: pathToFileURL(root).href });
});

afterAll(async () => {
  await server.teardown();
  rmSync(root, { recursive: true, force: true });
});

describe.skipIf(!pikeAvailable)("completion offers the members of the receiver", () => {
  for (const { name, before, receiver } of RECEIVERS) {
    test(name, async () => {
      const expected = indicesOf(DOGS, before, receiver);
      expect(expected.length).toBeGreaterThan(0);
      for (const { how, line } of TYPED) {
        const [typed, rest] = line(receiver).split(";");
        const text = inFunction(DOGS, before, typed).replace("|", rest === undefined ? "|" : "|;");
        expect({ how, offered: await completeAfter(text) }).toEqual({ how, offered: expected });
      }
    });
  }

  test("a parenthesis after a condition is not a call", async () => {
    const text = inFunction(DOGS, "Dog a = make();", "if (sizeof(ds)) (a)->");
    expect(await completeAfter(text)).toEqual(indicesOf(DOGS, "", "make()"));
  });

  test("a parameter, in a condition that hides the function from the parser", async () => {
    const text = `${DOGS}void walk(Dog dog, array(Dog) others) {\n  if (dog->|\n  foreach (others, Dog other) {\n    other->pup();\n  }\n}\n`;
    expect(await completeAfter(text)).toEqual(indicesOf(DOGS, "", "make()"));
  });

  test("this, in a file and in a class", async () => {
    expect(await completeAfter(inFunction(DOGS, "", "this->"))).toEqual(indicesOf(DOGS, "", "this"));
    expect(await completeAfter(DOGS.replace("return this;", "return this->|;"))).toEqual(indicesOf(DOGS, "", "make()"));
  });

  test("a caret inside the operator", async () => {
    const text = inFunction(DOGS, "mixed a = make();", "a-").replace("-|", "-|>age;");
    expect(await completeAfter(text)).toEqual(indicesOf(DOGS, "", "make()"));
  });

  test("the class on the path, not the first one of that name", async () => {
    writeFileSync(join(root, "Nest.pmod"), "class Z { class Y { int zed; } }\nclass A { class Y { int right; } }\n");
    const expected = indicesOf("", "Nest.A.Y y = Nest.A.Y();", "y");
    expect(expected).toEqual(["right"]);
    for (const before of ["Nest.A.Y y;", "mixed y = Nest.A.Y();"]) {
      expect(await completeAfter(inFunction("", before, "y->"))).toEqual(expected);
    }
    const inheriting = "class Q {\n  inherit Nest.A.Y;\n  void f() { ::|; }\n}\n";
    expect(await completeAfter(inheriting)).toEqual(expected);
    expect(await completeAfter(inFunction("class Q { inherit Nest.A.Y; }\n", "", "Q()->"))).toEqual(expected);
  });

  test("a module's functions and the modules beside it", async () => {
    mkdirSync(join(root, "Kennel.pmod"), { recursive: true });
    writeFileSync(join(root, "Kennel.pmod/module.pmod"), "int size() { return 1; }\nprotected int secret;\n");
    writeFileSync(join(root, "Kennel.pmod/Food.pmod"), "int kilos;\n");
    // Pike lists module.pmod itself too, under a name nobody writes.
    const expected = indicesOf("", "", "Kennel").filter(name => name !== "module");
    expect(expected).toEqual(["Food", "size"]);
    expect(await completeAfter(inFunction("", "", "Kennel."))).toEqual(expected);
  });

  test("a program that includes others, whether or not it was opened", async () => {
    writeFileSync(join(root, "parts.h"), "int shown;\nprivate int kept() { return shown; }\nint call() { return kept(); }\n");
    const whole = '#include "parts.h"\nint own;\n';
    writeFileSync(join(root, "Whole.pike"), whole);
    const program = 'class Part { inherit "Whole.pike"; }\n';
    const expected = indicesOf(program, "", "Part()");
    expect(expected).toEqual(["call", "own", "shown"]);
    expect(await completeAfter(inFunction(program, "mixed part = Part();", "part->"))).toEqual(expected);
    const uri = server.openDoc(pathToFileURL(join(root, "Whole.pike")).href, whole);
    await server.client.sendRequest("textDocument/documentSymbol", { textDocument: { uri } });
    expect(await completeAfter(inFunction(program, "mixed part = Part();", "part->"))).toEqual(expected);
  });

  test("nothing for a receiver no declaration says anything about", async () => {
    expect(await completeAfter("int main(object o) {\n  o->|\n}\n")).toEqual([]);
  });
});

describe.skipIf(!pikeAvailable)("completion offers the members of library objects", () => {
  test("mixed f = Stdio.File() is a file, not the module Stdio", async () => {
    const ofObject = new Set(indicesOf("", "", "Stdio.File()"));
    const ofModuleOnly = indicesOf("", "", "Stdio").filter(name => !ofObject.has(name));
    const offered = await completeAfter(inFunction("", "mixed f = Stdio.File();", "f->"));

    for (const name of ["read", "write", "close", "open", "set_nonblocking"]) {
      expect(ofObject).toContain(name);
      expect(offered).toContain(name);
    }
    expect(ofModuleOnly).toContain("read_file");
    expect(offered.filter(name => ofModuleOnly.includes(name))).toEqual([]);
    expect(offered).toEqual(await completeAfter(inFunction("", "Stdio.File f;", "f->")));
  });

  // Members in C code come from the running Pike, through the Introspect module.
  test.skipIf(!hasIntrospect)("a library module that is an object, with members from C code", async () => {
    for (const path of ["Crypto.SHA1", "ADT.Table.ASCII"]) {
      expect(await completeAfter(inFunction("", "", `${path}.`))).toEqual(indicesOf("", "", path));
    }
  });

  test("a class of one's own that inherits Stdio.File has both", async () => {
    const program = "class Log { inherit Stdio.File; int lines; }\n";
    const members = indicesOf(program, "", "Log()");
    const offered = await completeAfter(inFunction(program, "mixed log = Log();", "log->"));
    for (const name of ["lines", "read", "write", "line_iterator"]) {
      expect(members).toContain(name);
      expect(offered).toContain(name);
    }
  });

  test("mixed s = String.Buffer() does not offer the functions of the module String", async () => {
    const offered = await completeAfter(inFunction("", "mixed s = String.Buffer();", "s->"));
    expect(indicesOf("", "", "String")).toContain("trim_all_whites");
    expect(offered).not.toContain("trim_all_whites");
  });
});

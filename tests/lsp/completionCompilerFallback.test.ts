/**
 * Completion asks the compiler for a receiver that the source does not type
 * (ADR 0051).
 *
 * Goal: such a receiver offers exactly the members the object has. A receiver
 * that the source does type, or that nothing can type, costs no compile, and a
 * compile that takes long does not hold up the answer.
 *
 * Method: Pike runs the program and prints indices() of the receiver. The same
 * program goes to the server with the receiver half-typed and finished.
 */

import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createTestServer, type TestServer } from "./helpers";
import { setPikeTrust } from "../../server/src/features/pikeTrust";
import { PIKE_BINARY, pikeAvailable } from "../helpers/pikeAvailable";

// The comments matter: the text that is compiled is shorter by them.
const DOGS = `//! Dogs.
class Dog { int age; protected int secret; Dog pup() { return this; } }
Dog make() { return Dog(); }
array(Dog) ds = ({ Dog() });
mapping(string:Dog) kennel = ([ "a": Dog() ]);
class Tour { int stops; protected mixed _get_iterator() { return get_iterator(ds); } }
int other() { // Not compiled.
  return 1;
}
`;

/** Receivers the syntax tree does not type, with the statement before them. */
const RECEIVERS: { name: string; before: string; receiver: string }[] = [
  { name: "the result of map()", before: "", receiver: "map(ds, lambda(Dog d) { return d->pup(); })[0]" },
  { name: "an element of a sum", before: "", receiver: "(ds + ds)[0]" },
  { name: "an element of an array literal", before: "", receiver: "({ make() })[0]" },
  { name: "a value looked up with an arrow", before: "", receiver: "kennel->a" },
  { name: "a variable with such a value", before: "mixed a = (ds + ds)[0];", receiver: "a" },
  { name: "an object with such a value", before: "object b = values(kennel)[0];", receiver: "b" },
  { name: "a foreach value over such an array", before: "foreach (ds + ds, mixed c)", receiver: "c" },
  { name: "a foreach value beside its index", before: "foreach (values(kennel); int i; mixed e)", receiver: "e" },
  { name: "a library object", before: "mixed f = ({ Stdio.File() })[0];", receiver: "f" },
];

/** Objects that foreach iterates, each with what its values are; none has the members of the object. */
const ITERATED: Record<string, string> = {
  "a file, by lines": "foreach (Stdio.FILE(__FILE__); int n; mixed v)",
  "a list": "foreach (ADT.List(Dog()); int n; mixed v)",
  "an iterator": "foreach (get_iterator(ds); int n; mixed v)",
  "a class with an iterator": "foreach (Tour(); int n; mixed v)",
  "such an object in a variable": "Tour t = Tour(); foreach (t; int n; mixed v)",
};

let root: string;
let server: TestServer;
let documents = 0;
/** The members of a Dog, as Pike prints them. */
let dog: string[] = [];

interface Answer { items: { label: string }[] }

async function completeAfter(marked: string, on = server, name = `open${documents++}.pike`): Promise<string[]> {
  const uri = on.openDoc(pathToFileURL(join(root, name)).href, marked.replace("|~", ""));
  const before = marked.slice(0, marked.indexOf("|~")).split("\n");
  const position = { line: before.length - 1, character: before.at(-1)!.length };
  const answer = await on.client.sendRequest("textDocument/completion", { textDocument: { uri }, position }) as Answer;
  return answer.items.map(item => item.label).sort();
}

/** What Pike prints for indices() of an expression in main(). An operator overload is left out. */
function indicesOf(before: string, expression: string): string[] {
  return runs(`${before}\n  { write("%s", indices(${expression}) * " "); return 0; }`);
}

/** The names that Pike prints when it runs `body` in main(). */
function runs(body: string): string[] {
  const file = join(root, "oracle.pike");
  writeFileSync(file, `${DOGS}int main() {\n  ${body}\n}\n`);
  const result = Bun.spawnSync([PIKE_BINARY, file], { cwd: root });
  expect(result.stderr.toString()).toBe("");
  return result.stdout.toString().split(" ").filter(name => /^\w+$/.test(name)).sort();
}

const inMain = (before: string, line: string): string => `${DOGS}int main() {\n  ${before}\n  ${line}\n  return 0;\n}\n`;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "completion-compiler-"));
  server = await createTestServer({ rootUri: pathToFileURL(root).href });
  if (pikeAvailable) dog = indicesOf("", "make()");
});
afterAll(async () => {
  await server.teardown();
  rmSync(root, { recursive: true, force: true });
});

describe.skipIf(!pikeAvailable)("a receiver that only the compiler can type", () => {
  for (const { name, before, receiver } of RECEIVERS) {
    test(`offers the members of ${name}`, async () => {
      const members = indicesOf(before, receiver);
      expect(members.length).toBeGreaterThan(1);
      expect(members).not.toContain("secret");
      for (const line of [`${receiver}->|~`, `${receiver}->x|~`, `write("%O", ${receiver}->|~`, `if (${receiver}->|~`, `${receiver}->|~x;`]) {
        expect({ line, members: await completeAfter(inMain(before, line)) }).toEqual({ line, members });
      }
    });
  }
  // What `->` reaches on the values is not known: Pike calls them mixed.
  for (const [name, loop] of Object.entries(ITERATED)) {
    test(`offers nothing for the values of ${name}`, async () => {
      const iterated = /foreach \((.*?); int n/.exec(loop)![1];
      const before = loop.replace(/foreach.*/, "");
      const values = runs(`${loop} { write("%s", (objectp(v) ? indices(v) : ({})) * " "); break; }`);
      expect(indicesOf(before, iterated)).not.toEqual(values);
      expect(await completeAfter(inMain(loop, "v->|~;"))).toEqual([]);
    });
  }
  test("when the next statement could belong to it", async () => {
    expect(await completeAfter(inMain("int n;", "(ds + ds)[0]->|~\n  n = 2;"))).toEqual(dog);
  });
  test("in a file with an error in another function", async () => {
    const text = inMain("", "(ds + ds)[0]->|~").replace("return 1;", "return zork(;");
    expect(await completeAfter(text)).toEqual(dog);
  });
  test("compiles once while the name is typed", async () => {
    // A compile for diagnostics refreshes what files contain, and with it every answer.
    const quiet = await createTestServer({ rootUri: pathToFileURL(root).href, initializationOptions: { diagnosticMode: "off" } });
    const compile = spyOn(quiet.server.context.worker as unknown as { enqueue(method: string): unknown }, "enqueue");
    try {
      const text = inMain("mixed once = (ds + ds)[0];", "once->|~");
      for (const typed of ["|~", "p|~", "pu|~", "pup|~"]) {
        expect(await completeAfter(text.replace("|~", typed), quiet, "typed.pike")).toEqual(dog);
      }
      expect(compile.mock.calls.filter(([method]) => method === "typeAt")).toHaveLength(1);
    } finally {
      compile.mockRestore();
      await quiet.teardown();
    }
  });
});

describe.skipIf(!pikeAvailable)("the compiler is not asked", () => {
  const cases: Record<string, { before: string; receiver: string; members: () => string[] }> = {
    "for a type the source gives": { before: "mixed a = make();", receiver: "a", members: () => dog },
    "for a variable without a value": { before: "mixed a; object o;", receiver: "o", members: () => [] },
    "for what is looked up in one": { before: "mapping a; mixed b;", receiver: "a->x->y", members: () => [] },
    "for a mapping, which has keys and no members": { before: "mapping a = kennel + kennel;", receiver: "a", members: () => [] },
    "for a function that is not called": { before: "", receiver: "make", members: () => [] },
    "for a number": { before: "int a = 1;", receiver: "a", members: () => [] },
  };
  for (const [why, { before, receiver, members }] of Object.entries(cases)) {
    test(why, async () => {
      const asked = spyOn(server.server.context.worker, "typeAt");
      try {
        expect(await completeAfter(inMain(before, `${receiver}->|~`))).toEqual(members());
        expect(asked).not.toHaveBeenCalled();
      } finally {
        asked.mockRestore();
      }
    });
  }
  // Its braces do not balance, so no function body can be left out (#315).
  test("in a very large file that cannot be shortened", async () => {
    const asked = spyOn(server.server.context.worker, "typeAt");
    try {
      const branches = "#if 1\nint u(int a) {\n#else\nint u(int a, int b) {\n#endif\n  return a;\n}\n";
      const small = branches + inMain("", "(ds + ds)[0]->|~");
      expect(await completeAfter(small)).toEqual(dog);
      expect(asked).toHaveBeenCalledTimes(1);
      expect(await completeAfter("int filler;\n".repeat(20_000) + small)).toEqual([]);
      expect(asked).toHaveBeenCalledTimes(1);
    } finally {
      asked.mockRestore();
    }
  });
  test("for a parameter", async () => {
    const asked = spyOn(server.server.context.worker, "typeAt");
    try {
      expect(await completeAfter("void f(mixed args, object id) {\n  id->|~\n}\n")).toEqual([]);
      expect(asked).not.toHaveBeenCalled();
    } finally {
      asked.mockRestore();
    }
  });
  test("in a Roxen file", async () => {
    const asked = spyOn(server.server.context.worker, "typeAt");
    try {
      expect(await completeAfter(`inherit "module";\n${inMain("mixed r = Roxen.True;", "(ds + ds)[0]->|~")}`)).toEqual([]);
      expect(asked).not.toHaveBeenCalled();
    } finally {
      asked.mockRestore();
    }
  });
});

test.skipIf(!pikeAvailable)("a slow compile does not hold up the list, and serves the next one", async () => {
  const patient = await createTestServer({ rootUri: pathToFileURL(root).href, initializationOptions: { diagnosticMode: "off" } });
  try {
    // Inside the receiver, which Pike compiles first.
    const receiver = '({ lambda() { _Static_assert((sleep(1.2), 1), ""); return make(); }() })[0]';
    const uri = patient.openDoc(pathToFileURL(join(root, "slow.pike")).href,
      inMain("", `${receiver}->`));
    const complete = () => patient.client.sendRequest("textDocument/completion", {
      textDocument: { uri }, position: { line: 11, character: `  ${receiver}->`.length },
    }) as Promise<Answer & { isIncomplete: boolean }>;
    await patient.server.context.worker.ping();
    const start = performance.now();
    expect(await complete()).toEqual({ isIncomplete: true, items: [] });
    expect(performance.now() - start).toBeLessThan(1_000);
    // Answered by the worker when it is done with the compile.
    await patient.server.context.worker.ping();
    const again = await complete();
    expect(again.isIncomplete).toBe(false);
    expect(again.items.map(item => item.label).sort()).toEqual(dog);
  } finally {
    await patient.teardown();
  }
});

test("with trust off there is no list, and nothing starts", async () => {
  const untrusted = await createTestServer({
    rootUri: pathToFileURL(root).href, initializationOptions: { trust: "syntaxOnly" },
  });
  try {
    expect(await completeAfter(inMain("", "(ds + ds)[0]->|~"), untrusted)).toEqual([]);
    // Without the compiler the source still says this one. Without Pike there is nothing to compare.
    if (pikeAvailable) expect(await completeAfter(inMain("mixed a = make();", "a->|~"), untrusted)).toEqual(dog);
    expect(untrusted.server.context.worker.isAlive).toBe(false);
  } finally {
    await untrusted.teardown();
    setPikeTrust("full"); // It holds for the whole process.
  }
});

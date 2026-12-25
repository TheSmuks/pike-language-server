/**
 * The worker says what type an expression has at its place (#233, ADR 0051).
 *
 * Goal: locals, parameters, chains and calls are typed as Pike types them, and
 * typing an expression never runs it. The request before this one, `typeof`,
 * answered "mixed" for all nine expressions below.
 *
 * Method: Pike itself prints the expected types. Each expression is compiled
 * by a separate `pike` in a statement, whose failing assertion has the type as
 * its message; that is another channel than the worker's.
 */

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PikeWorker, PikeUnavailableError, type TypeAtResult } from "../../server/src/features/pikeWorker";
import { setPikeTrust } from "../../server/src/features/pikeTrust";
import { PIKE_BINARY, pikeAvailable } from "../helpers/pikeAvailable";
import { pikeTypesOf } from "../helpers/pikeTypes";

const root = mkdtempSync(join(tmpdir(), "type-at-"));
const marker = join(root, "ran");
const file = join(root, "place.pike");

const HERE = "/*HERE*/";
const PROGRAM = `class Conf { int port; protected int secret; string url(int|void x) { return ""; } array(Conf) kids; }
Conf make() { Stdio.write_file("${marker}", "make ran"); return Conf(); }
int main(int argc, array(string) argv) {
  mapping(string:array(Conf)) m = ([]);
  foreach (argv; int i; string s) {
    ${HERE}
  }
  return 0;
}
`;

const NINE: { what: string; expression: string }[] = [
  { what: "a local", expression: "m" },
  { what: "a parameter", expression: "argc" },
  { what: "a chain with automap", expression: "make()->kids[*]->url()" },
  { what: "an indexed mapping value in a foreach body", expression: "m[s][0]" },
  { what: "a split result", expression: 'argv[0]/","' },
  { what: "the initialiser of a mixed local", expression: "make()" },
  { what: "a library object", expression: "Stdio.File()" },
  { what: "a plain string", expression: "s" },
  { what: "a call that must not run", expression: `Stdio.write_file("${marker}", s)` },
];

/** `mixed probed = <expression>;` in the body of PROGRAM's loop, and where the expression is. */
function placed(expression: string, program = PROGRAM): { source: string; position: { line: number; character: number } } {
  const source = program.replace(HERE, () => `mixed probed = ${expression};`);
  const before = source.slice(0, source.indexOf("mixed probed = ") + "mixed probed = ".length).split("\n");
  return { source, position: { line: before.length - 1, character: before.at(-1)!.length } };
}

function typeAt(worker: PikeWorker, expression: string, program = PROGRAM): Promise<TypeAtResult> {
  const { source, position } = placed(expression, program);
  return worker.typeAt(source, position, expression, { file });
}

async function pikeSays(expression: string): Promise<string> {
  return (await pikeTypesOf(PROGRAM, file, HERE, [expression]))[0];
}

let worker: PikeWorker;
beforeAll(() => { worker = new PikeWorker(); });
afterAll(() => {
  worker.stop();
  rmSync(root, { recursive: true, force: true });
});

describe.skipIf(!pikeAvailable)("the type of an expression at its place", () => {
  for (const { what, expression } of NINE) {
    test(`${what}: ${expression.replace(root, "")}`, async () => {
      const expected = await pikeSays(expression);
      expect(await typeAt(worker, expression)).toMatchObject({ status: "typed", type: expected });
      expect(existsSync(marker)).toBe(false);
    });
  }

  test("neither create() nor an initialiser runs", async () => {
    const program = `int n = Stdio.write_file("${marker}", "x");\nvoid create() { Stdio.write_file("${marker}", "x"); }\n${PROGRAM}`;
    expect(await typeAt(worker, "n", program)).toMatchObject({ status: "typed", type: "int" });
    expect(existsSync(marker)).toBe(false);
  });

  // Control: the two calls do write the file when they run.
  test("the marker appears when the program runs", () => {
    writeFileSync(file, placed("make()").source);
    Bun.spawnSync([PIKE_BINARY, file, "argument"], { cwd: root });
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);
  });
});

describe.skipIf(!pikeAvailable)("where an expression can stand", () => {
  // `Conf` and `make` come from PROGRAM's first two lines; each place compiles.
  const places: Record<string, string> = {
    "an if without braces that has an else": "void f(int s) { if (s) write(\"%O\", @); else write(\"\"); }",
    "a loop's condition": "void f() { for (int i = 0; i < sizeof(({ @ })); i++) write(\"\"); }",
    "a second declarator": "void f() { int a = 1, b = !@; write(\"%d%d\", a, b); }",
    "a global's initialiser": "mixed g = @;",
    "a class member's initialiser": "class Z { int q; mixed g = @; }",
    "a lambda": "function l = lambda(int n) { return n && @; };",
    "a receiver": "void f() { @->url(); }",
    "after characters outside the basic plane": 'void f() { write("\u{1F600}\u00e9", @); }',
  };
  for (const [name, code] of Object.entries(places)) {
    test(name, async () => {
      const source = `${PROGRAM.split("\n").slice(0, 2).join("\n")}\n${code.replace("@", "make()")}\n`;
      const position = { line: 2, character: code.indexOf("@") };
      expect(await worker.typeAt(source, position, "make()", { file })).toMatchObject({ status: "typed", type: await pikeSays("make()") });
    });
  }

  test("an expression over several lines", async () => {
    expect(await typeAt(worker, "make()\n      ->kids // all\n      [0]")).toMatchObject({ status: "typed", type: await pikeSays("make()->kids[0]") });
  });
});

describe.skipIf(!pikeAvailable)("the members of what an expression is", () => {
  async function membersOf(expression: string): Promise<string[] | null> {
    const result = await typeAt(worker, expression);
    if (result.status !== "typed") throw new Error(JSON.stringify(result));
    return result.members && result.members.filter(member => !member.isProtected).map(member => member.name).sort();
  }

  /** What Pike prints for indices() of the program's object. */
  function indicesOf(object: string): string[] {
    const oracle = join(root, "indices.pike");
    writeFileSync(oracle, `${PROGRAM.split("\n")[0]}\nint main() { write("%s", indices(${object}) * " "); return 0; }\n`);
    return Bun.spawnSync([PIKE_BINARY, oracle], { cwd: root }).stdout.toString().split(" ").sort();
  }

  test("with their types, and which are protected", async () => {
    const result = await typeAt(worker, "make()");
    expect(result).toMatchObject({ status: "typed" });
    const members = result.status === "typed" ? result.members : null;
    expect(members?.find(member => member.name === "port")).toEqual({ name: "port", type: "int", isProtected: false });
    expect(members?.find(member => member.name === "secret")).toEqual({ name: "secret", type: "int", isProtected: true });
    expect(members?.find(member => member.name === "url")?.type).toBe("function(void | int : string)");
  });
  test("those Pike reaches with ->, for a class and for a library object", async () => {
    expect(await membersOf("make()")).toEqual(indicesOf("Conf()"));
    expect(await membersOf("Stdio.File()")).toEqual(indicesOf("Stdio.File()"));
  });
  // `cs->url()` calls it on each element, `m->url` looks up the key "url".
  test("of the elements for an array, and none for a mapping", async () => {
    expect(await membersOf("make()->kids")).toEqual(indicesOf("Conf()"));
    expect(await membersOf("({ make()->kids })")).toEqual(indicesOf("Conf()"));
    expect(await membersOf("m")).toBeNull();
  });
  test("none for a string, a number and a directory module", async () => {
    for (const expression of ["s", "argc", "Stdio"]) expect({ expression, members: await membersOf(expression) }).toEqual({ expression, members: null });
  });
});

describe.skipIf(!pikeAvailable)("an answer that is not a type", () => {
  test("is told apart from mixed", async () => {
    expect(await typeAt(worker, "make()->nothing")).toMatchObject({ status: "typed", type: "mixed", members: null });
    expect(await typeAt(worker, "nothing")).toEqual({ status: "failed", message: "Undefined identifier nothing.", line: 6 });
  });
  test("comes with the error that stands before the expression", async () => {
    const program = `int broken() { return zork; }\n${PROGRAM}`;
    expect(await typeAt(worker, "make()", program)).toEqual({ status: "failed", message: "Undefined identifier zork.", line: 1 });
  });
  test("is refused when the expression is not at the position", async () => {
    const { source, position } = placed("make()");
    expect(worker.typeAt(source, position, "other()", { file })).rejects.toThrow("not at 6:20");
  });
  test("is a timeout when the compiler does not come back", async () => {
    const hurried = new PikeWorker({ requestTimeoutMs: 700 });
    try {
      const source = "int main() { _Static_assert((sleep(3), 1), \"\"); mixed probed = 1; return 0; }\n";
      const position = { line: 0, character: source.indexOf("1; return") };
      expect(await hurried.typeAt(source, position, "1", { file })).toEqual({ status: "timedOut" });
    } finally {
      hurried.stop();
    }
  });
});

describe.skipIf(!pikeAvailable)("answers are remembered", () => {
  const asked = (): number => worker.currentRequestCount;

  test("per source, position and expression", async () => {
    const first = await typeAt(worker, "argc");
    const before = asked();
    expect(await typeAt(worker, "argc")).toBe(first);
    expect(asked()).toBe(before);
    await typeAt(worker, "argc", `\n${PROGRAM}`);
    expect(asked()).toBe(before + 1);
  });
  test("failures too: a file that does not compile is asked about once", async () => {
    const before = asked();
    for (let i = 0; i < 3; i++) expect(await typeAt(worker, "id", `RequestID id;\n${PROGRAM}`)).toMatchObject({ status: "failed" });
    expect(asked()).toBe(before + 1);
  });
  test("until the worker stops: a new process has other module paths", async () => {
    const other = new PikeWorker();
    try {
      const first = await typeAt(other, "argc");
      other.stop();
      const second = await typeAt(other, "argc");
      expect(second).toEqual(first);
      expect(second).not.toBe(first);
    } finally {
      other.stop();
    }
  });
  // A file it uses may have changed, or the module paths.
  test("until the next diagnose", async () => {
    await typeAt(worker, "argc");
    await worker.diagnose("int x;\n", "x.pike");
    const before = asked();
    await typeAt(worker, "argc");
    expect(asked()).toBe(before + 1);
  });
});

describe("with trust off", () => {
  afterEach(() => setPikeTrust("full"));

  test("there is no answer and no process", async () => {
    setPikeTrust("syntaxOnly");
    const untrusted = new PikeWorker();
    const error = await typeAt(untrusted, "make()").catch((err: unknown) => err);
    expect(error).toBeInstanceOf(PikeUnavailableError);
    expect(untrusted.isAlive).toBe(false);
    expect(existsSync(marker)).toBe(false);
  });
});

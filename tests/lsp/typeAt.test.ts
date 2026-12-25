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
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PikeWorker, PikeUnavailableError, type TypeAtResult } from "../../server/src/features/pikeWorker";
import { setPikeTrust } from "../../server/src/features/pikeTrust";
import { PIKE_BINARY, pikeAvailable } from "../helpers/pikeAvailable";
import { runPike } from "../helpers/liveQuickFixes";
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

/** The first error pike has for a source, as the answer of `typeAt`. */
async function pikeRefuses(source: string): Promise<TypeAtResult> {
  const [{ messages }] = await runPike([{ source, file }]);
  const error = messages.find(({ severity }) => severity === "error");
  if (!error) throw new Error("pike has nothing against this source");
  return { status: "failed", message: error.message, line: error.line };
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
    const [type] = await pikeTypesOf(program, file, HERE, ["n"]);
    rmSync(marker, { force: true }); // `pikeTypesOf` only compiles, but this test is about the worker.
    expect(await typeAt(worker, "n", program)).toMatchObject({ status: "typed", type });
    expect(existsSync(marker)).toBe(false);
  });

  // Each writes the marker when it is evaluated.
  const effects: Record<string, string> = {
    "a constructor": "Loud()",
    "a lambda called in place": `lambda() { return Stdio.write_file("${marker}", "x"); }()`,
    "an overloaded operator": "loud + 1",
    "an overloaded index": "loud[1]",
    "a splice": `({ @loudly() })`,
    "a statement expression": `({ Stdio.write_file("${marker}", "x") })[0]`,
    "a cast": "(string)loud",
    "an assignment": "argc = loudly()[0]",
  };
  const loudProgram = `class Loud { void create() { loudly(); } mixed \`+(mixed x) { return loudly(); } mixed \`[](mixed x) { return loudly(); } mixed cast(string t) { return loudly()[0] + ""; } }
array(int) loudly() { return ({ Stdio.write_file("${marker}", "x") }); }
${PROGRAM.replace("foreach", "Loud loud;\n  foreach")}`;
  for (const [name, expression] of Object.entries(effects)) {
    test(`${name} is typed, not evaluated`, async () => {
      const [type] = await pikeTypesOf(loudProgram, file, HERE, [expression]);
      rmSync(marker, { force: true });
      expect(await typeAt(worker, expression, loudProgram)).toMatchObject({ status: "typed", type });
      expect(existsSync(marker)).toBe(false);
    });
  }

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
    // Inside the class, where the name of a protected member is in scope too.
    const inConf = PROGRAM.replace("int port;", `int port; void f() { ${HERE} }`).replace(/\n[^]*$/, "\n");
    const names = ["port", "secret", "url"];
    const types = await pikeTypesOf(inConf, file, HERE, names);
    const isProtected = [false, true, false]; // As PROGRAM declares them.
    expect(names.map(name => members?.find(member => member.name === name)))
      .toEqual(names.map((name, at) => ({ name, type: types[at], isProtected: isProtected[at] })));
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
    expect(await typeAt(worker, "make()->nothing")).toMatchObject({ status: "typed", type: await pikeSays("make()->nothing"), members: null });
    expect(await typeAt(worker, "nothing")).toEqual(await pikeRefuses(placed("nothing").source));
  });
  test("comes with the error that stands before the expression", async () => {
    const program = `int broken() { return zork; }\n${PROGRAM}`;
    expect(await typeAt(worker, "make()", program)).toEqual(await pikeRefuses(program.replace(HERE, "")));
  });
  // The probe is a function: `this_function` in it is the probe, not main().
  test("is given for this_function, which would be the probe's own", async () => {
    const program = `#define SELF this_function\n${PROGRAM}`;
    for (const expression of ["this_function", "({ this_function })", "SELF"]) {
      expect({ expression, answer: await typeAt(worker, expression, program) })
        .toMatchObject({ expression, answer: { status: "failed", message: expect.stringContaining("this_function") } });
    }
    expect(await typeAt(worker, '"this_function"')).toMatchObject({ status: "typed", type: await pikeSays('"this_function"') });
  });
  // The text of the macro ends the probe and asserts on a call: compiled, it writes the marker.
  test("is given for a macro whose brackets do not balance, which could end the probe", async () => {
    const closing = `#define A(x) x))) && Stdio.write_file("${marker}", "x"), ""); _Static_assert(!!(typeof((1\n${PROGRAM}`;
    expect(await typeAt(worker, "(A(1))", closing)).toMatchObject({ status: "failed" });
    expect(existsSync(marker)).toBe(false);
  });
  test("is not given for other macros, also around the expression", async () => {
    const program = `#define PAIR(x) ({ (x), (x) })\n#define SHOWN(x) ({ #x, x })\n#define MAKE make()\n${PROGRAM}`;
    for (const expression of ["MAKE", "PAIR(MAKE)"]) {
      const [type] = await pikeTypesOf(program, file, HERE, [expression]);
      expect(await typeAt(worker, expression, program)).toMatchObject({ status: "typed", type });
    }
    for (const macro of ["PAIR", "SHOWN"]) {
      const inside = program.replace(HERE, `mixed outer = ${macro}(make());`);
      const before = inside.slice(0, inside.lastIndexOf("make());")).split("\n");
      expect(await worker.typeAt(inside, { line: before.length - 1, character: before.at(-1)!.length }, "make()", { file }))
        .toMatchObject({ status: "typed", type: await pikeSays("make()") });
    }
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

// A worker is replaced after a number of requests, to keep its memory in bounds.
test.skipIf(!pikeAvailable)("no answer is lost when the worker is replaced", async () => {
  const own = new PikeWorker({ maxRequestsBeforeRestart: 10 });
  try {
    const { source, position } = placed("argc");
    const expected = { status: "typed", type: await pikeSays("argc") };
    const answers = await Promise.all(Array.from({ length: 35 }, (_, at) =>
      own.typeAt(`${"\n".repeat(at)}${source}`, { ...position, line: position.line + at }, "argc", { file }).catch(String)));
    for (const answer of answers) expect(answer).toMatchObject(expected);
    await typeAt(own, "argv"); // Nothing is under way before it: the restart that was due has come.
    expect(own.currentRequestCount).toBeLessThan(10);
  } finally {
    own.stop();
  }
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

describe.skipIf(!pikeAvailable)("the files a document uses", () => {
  // use.pike inherits middle.pike, which inherits leaf.pike.
  const [leaf, middle, use, other] = ["leaf.pike", "middle.pike", "use.pike", "other.pike"].map(name => join(root, name));
  const LEAF = "int answer() { return 1; }\n";
  const MIDDLE = 'inherit "leaf.pike";\nint own() { return 1; }\n';
  const USE = `inherit "middle.pike";\nint main() { ${HERE} return 0; }\n`;
  const strings = (source: string): string => source.replace("int answer", "string answer").replace("return 1", 'return "1"');

  beforeAll(() => {
    writeFileSync(leaf, LEAF);
    writeFileSync(middle, MIDDLE);
  });

  /** The type of `answer()` in use.pike, which stays as it is. */
  async function answerType(asked: PikeWorker, dependencies: { file: string; source?: string }[]): Promise<string> {
    const { source, position } = placed("answer()", USE);
    const result = await asked.typeAt(source, position, "answer()", { file: use, dependencies });
    if (result.status !== "typed") throw new Error(JSON.stringify(result));
    return result.type;
  }
  /** What pike prints for it with `source` on disk as leaf.pike. */
  async function pikeAnswers(source: string): Promise<string> {
    writeFileSync(leaf, source);
    try {
      return (await pikeTypesOf(USE, use, HERE, ["answer()"]))[0];
    } finally {
      writeFileSync(leaf, LEAF);
    }
  }

  test("count as they are open now, also behind another file, and as on disk once closed", async () => {
    const [saved, unsaved] = [await pikeAnswers(LEAF), await pikeAnswers(strings(LEAF))];
    expect(unsaved).not.toBe(saved);
    const open = (source?: string) => [{ file: leaf, source }, { file: middle, source: MIDDLE }];
    expect(await answerType(worker, open(LEAF))).toBe(saved);
    expect(await answerType(worker, open(strings(LEAF)))).toBe(unsaved);
    expect(await answerType(worker, open())).toBe(saved); // Closed without saving.
  });

  // Another document's request may have compiled the changed leaf already; what
  // stands on it is then still the old one.
  test("count when another document's request saw the change first", async () => {
    const list = (source: string) => [{ file: leaf, source }, { file: middle }];
    const saved = await answerType(worker, list(LEAF));
    const changed = strings(LEAF);
    const inOther = placed("answer()", USE.replace("middle", "leaf"));
    expect(await worker.typeAt(inOther.source, inOther.position, "answer()", { file: other, dependencies: [{ file: leaf, source: changed }] }))
      .toMatchObject({ status: "typed", type: await pikeAnswers(changed) });
    expect(await answerType(worker, list(changed))).toBe(await pikeAnswers(changed));
    expect(await answerType(worker, list(LEAF))).toBe(saved);
  });

  test("count again when one changed on disk", async () => {
    const list = [{ file: leaf }, { file: middle }];
    const saved = await answerType(worker, list);
    const expected = await pikeAnswers(strings(LEAF));
    expect(expected).not.toBe(saved);
    writeFileSync(leaf, strings(LEAF));
    try {
      worker.forgetAnswers(); // As the watcher does.
      expect(await answerType(worker, list)).toBe(expected);
    } finally {
      writeFileSync(leaf, LEAF);
      worker.forgetAnswers();
    }
  });

  // Each compile of leaf.pike adds a line to the marker.
  test("are compiled again only when they changed", async () => {
    const count = join(root, "compiles");
    const counted = `${LEAF}void f() { _Static_assert(Stdio.append_file("${count}", "x"), ""); }\n`;
    const compiles = (): number => existsSync(count) ? readFileSync(count, "utf8").length : 0;
    const ask = (expression: string, source: string) => {
      const at = placed(expression, USE);
      return worker.typeAt(at.source, at.position, expression, { file: use, dependencies: [{ file: leaf, source }, { file: middle, source: MIDDLE }] });
    };
    await ask("1", counted);
    const first = compiles();
    expect(first).toBeGreaterThan(0);
    for (const expression of ["2", "3", "answer()"]) expect(await ask(expression, counted)).toMatchObject({ status: "typed" });
    expect(compiles()).toBe(first);
    await ask("1", `${counted}\n`);
    expect(compiles()).toBeGreaterThan(first);
  });
});

const PARAMETERS = Array.from({ length: 60 }, (_, at) => `string argument${at}`).join(", ");
const large = `class Large {\n${Array.from({ length: 1900 }, (_, at) => `int member${at}(${PARAMETERS});`).join("\n")}\n}\nint main() { ${HERE} return 0; }\n`;

describe.skipIf(!pikeAvailable)("a program too large to list", () => {
  test("comes with a part of its members, and says so", async () => {
    const own = new PikeWorker();
    const errors: string[] = [];
    own.setErrorHandler((context) => { errors.push(context); });
    try {
      const result = await typeAt(own, "Large()", large);
      expect(errors).toEqual([]);
      expect(result).toMatchObject({ status: "typed", type: (await pikeTypesOf(large, file, HERE, ["Large()"]))[0], truncated: true });
      expect(result.status === "typed" && result.members!.length).toBeGreaterThan(100);
      expect(await typeAt(own, "Stdio.File()")).not.toHaveProperty("truncated");
    } finally {
      own.stop();
    }
  });
});

describe.skipIf(!pikeAvailable)("the answers kept have a bound", () => {
  // Never restarted, because that empties the cache too.
  const config = { maxRequestsBeforeRestart: Number.MAX_SAFE_INTEGER };
  /** Whether the answer for the `at`-th source is still known; asking makes it the newest. */
  async function isKnown(own: PikeWorker, at: number, expression: string, program: string): Promise<boolean> {
    const before = own.currentRequestCount;
    expect(await typeAt(own, expression, `${"\n".repeat(at)}${program}`)).toMatchObject({ status: "typed" });
    return own.currentRequestCount === before;
  }

  test("in number: 512", async () => {
    const own = new PikeWorker(config);
    try {
      for (let at = 0; at < 512; at++) expect(await isKnown(own, at, "1", `int main() { ${HERE} return 0; }\n`)).toBe(false);
      expect(await isKnown(own, 0, "1", `int main() { ${HERE} return 0; }\n`)).toBe(true);
      await isKnown(own, 512, "1", `int main() { ${HERE} return 0; }\n`); // Drops number 1, the oldest.
      expect(await isKnown(own, 0, "1", `int main() { ${HERE} return 0; }\n`)).toBe(true);
      expect(await isKnown(own, 1, "1", `int main() { ${HERE} return 0; }\n`)).toBe(false);
    } finally {
      own.stop();
    }
  });
  test("in size: 8 MB", async () => {
    const own = new PikeWorker(config);
    // Long names make a large answer that is quick to compile.
    const members = Array.from({ length: 390 }, (_, at) => `int ${"m".repeat(1000)}${at};`).join("\n");
    const large = `class Large {\n${members}\n}\nint main() { ${HERE} return 0; }\n`;
    try {
      const size = JSON.stringify(await typeAt(own, "Large()", large)).length;
      const fitting = Math.floor(8 * 1024 * 1024 / size);
      expect(fitting).toBeLessThan(40);
      for (let at = 1; at < fitting; at++) await isKnown(own, at, "Large()", large);
      expect(await isKnown(own, 0, "Large()", large)).toBe(true);
      await isKnown(own, fitting, "Large()", large);
      expect(await isKnown(own, 1, "Large()", large)).toBe(false);
    } finally {
      own.stop();
    }
  });
});

describe.skipIf(!pikeAvailable)("a type query", () => {
  test("leaves no message in the diagnostics of the file", async () => {
    const { source } = placed("make()", PROGRAM.replace("return 0", "return zork"));
    const before = await worker.diagnose(source, file);
    expect(await typeAt(worker, "make()")).toMatchObject({ status: "typed" });
    expect(await typeAt(worker, "nothing")).toMatchObject({ status: "failed" });
    const after = await worker.diagnose(source, file);
    expect(before.diagnostics.map(({ message }) => message)).toContain("Undefined identifier zork.");
    expect(after).toEqual(before);
  });
});

describe("with trust off", () => {
  beforeAll(() => rmSync(marker, { force: true }));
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

/**
 * Hover shows the compiler's type where the source says none (ADR 0051).
 *
 * Goal: a vague declaration with an initialiser shows what the initialiser is,
 * and an expression that the syntax tree cannot type shows its type. A
 * declaration that says enough is left as it was.
 *
 * Method: Pike prints the type of every expression below. Hover must show that
 * type, with classes by their name instead of the object they describe.
 */

import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createTestServer, type TestServer } from "./helpers";
import { setPikeTrust } from "../../server/src/features/pikeTrust";
import { pikeAvailable } from "../helpers/pikeAvailable";
import { pikeTypesOf } from "../helpers/pikeTypes";

const HERE = "/*HERE*/";
const PROGRAM = `class Conf { int port; string url(int|void x) { return ""; } array(Conf) kids; }
Conf make() { return Conf(); }
int main(int argc, array(string) argv) {
  mapping(string:array(Conf)) m = ([]);
  foreach (argv; int i; string s) {
    ${HERE}
  }
  return 0;
}
`;

let root: string;
let server: TestServer;
let documents = 0;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "hover-types-"));
  server = await createTestServer({ rootUri: pathToFileURL(root).href });
});
afterAll(async () => {
  await server.teardown();
  rmSync(root, { recursive: true, force: true });
});

/** The hover at `|` in a text, as markdown. */
async function hoverAt(marked: string, on = server, file = join(root, `hover${documents++}.pike`)): Promise<string | null> {
  const uri = on.openDoc(pathToFileURL(file).href, marked.replace("|~", ""));
  const before = marked.slice(0, marked.indexOf("|~")).split("\n");
  const position = { line: before.length - 1, character: before.at(-1)!.length };
  const hover = await on.client.sendRequest("textDocument/hover", { textDocument: { uri }, position });
  return (hover as { contents: { value: string } } | null)?.contents.value ?? null;
}

/** `statement` in PROGRAM's loop. */
const inLoop = (statement: string): string => PROGRAM.replace(HERE, () => statement);

/** The types pike prints, with `Conf` and `Stdio.File` for the objects they are. */
async function shownTypes(expressions: string[]): Promise<string[]> {
  const types = await pikeTypesOf(PROGRAM, join(root, "oracle.pike"), HERE, expressions);
  return types.map(type => type
    .replaceAll("{ Conf = object(implements oracle.pike()->Conf) }", "Conf")
    .replaceAll("object(implements oracle.pike()->Conf)", "Conf")
    .replaceAll("object(is Stdio.File)", "Stdio.File"));
}

describe.skipIf(!pikeAvailable)("a variable whose declaration does not say what it is", () => {
  const initialised: [declared: string, initialiser: string][] = [
    ["mixed", "make()"],
    ["mixed", 'm["a"][0]'],
    ["mixed", 'argv[0]/","'],
    ["mixed", "map(argv, lambda(string q) { return sizeof(q); })"],
    ["object", "Stdio.File()"],
    ["array", 'argv[0]/","'],
    ["mapping", "m + m"],
  ];
  test("shows the type of its initialiser, at the declaration and at a use", async () => {
    const types = await shownTypes(initialised.map(([, initialiser]) => initialiser));
    expect(types).toContain("Conf");
    expect(types).toContain("array(string)");
    for (const [i, [declared, initialiser]] of initialised.entries()) {
      const said = `Inferred from the initialiser: \`${types[i]}\``;
      const declaration = await hoverAt(inLoop(`${declared} |~v = ${initialiser};`));
      expect(declaration).toContain(`${declared} v = `);
      expect(declaration).toEndWith(said);
      expect(await hoverAt(inLoop(`${declared} v = ${initialiser};\n    write("%O", |~v);`))).toBe(declaration);
    }
  });
  test("in a second declarator, for a global and for a class member", async () => {
    const [type] = await shownTypes(["make()"]);
    expect(await hoverAt(inLoop("mixed a = 1, |~v = make();"))).toEndWith(`initialiser: \`${type}\``);
    expect(await hoverAt(`${PROGRAM}mixed |~v = make();\n`)).toEndWith(`initialiser: \`${type}\``);
    expect(await hoverAt(`${PROGRAM}class Z { mixed |~v = make(); }\n`)).toEndWith(`initialiser: \`${type}\``);
  });
  // Without its body the function would return void.
  test("for a global whose initialiser has a body", async () => {
    const initialiser = "lambda(int n) { return (string)n; }";
    const [type] = await shownTypes([initialiser]);
    expect(await hoverAt(`${PROGRAM}function |~f = ${initialiser};\n`)).toEndWith(`initialiser: \`${type}\``);
  });
  test("even when another function does not compile", async () => {
    const [type] = await shownTypes(["make()"]);
    expect(await hoverAt(`int broken() { return zork + ; }\n${inLoop("mixed |~v = make();")}`)).toEndWith(`initialiser: \`${type}\``);
  });

  // The preprocessor does not know functions: a macro defined in one is there for all that follow.
  const directives: Record<string, string> = {
    "defined": "int definer() {\n#define SWITCHED\n  return 1;\n}\n#ifdef SWITCHED\nstring pick() { return \"\"; }\n#else\nint pick() { return 1; }\n#endif\n",
    "defined over several lines": 'int definer() {\n  /* { */\n#define TEXT(x) \\\n    ({ x, \\\n       "}" })\n  return 1;\n}\narray pick() { return ({}); }\n#ifndef TEXT\n#define TEXT(x) x\n#endif\n#define pick() TEXT(1)\n',
    "changed": '#define KIND "text"\nint definer() {// Not a line less.\n#undef KIND\n#define KIND 5 /* a comment\n  over two lines */\n  return 1;\n}\n#define pick() KIND\n',
  };
  for (const [what, before] of Object.entries(directives)) {
    test(`with a macro ${what} in the body of another function`, async () => {
      const [type] = await pikeTypesOf(`${before}int main() {\n  ${HERE}\n}\n`, join(root, "oracle.pike"), HERE, ["({ pick() })"]);
      expect(await hoverAt(`${before}int main() {\n  mixed |~v = ({ pick() });\n}\n`)).toEndWith(`initialiser: \`${type}\``);
    });
  }

  const unchanged: Record<string, string> = {
    "a declared type is enough": "Conf |~v = make();",
    "a declared container with contents is enough": "array(int) |~v = ({});",
    "the initialiser is mixed": "mixed |~v = make()->nothing;",
    "0 is the empty value of every type": "mixed |~v = 0;",
    "nothing is known of an empty array": "array |~v = ({});",
    "there is no initialiser": "mixed |~v;",
    "the initialiser does not compile": "mixed |~v = nothing;",
    "Pike refuses the automap that it is": "mixed |~v = argv[*];",
    "Pike refuses the automap in it": 'mixed |~v = m["a"][*]->url();',
  };
  for (const [why, statement] of Object.entries(unchanged)) {
    test(`shows the declaration alone when ${why}`, async () => {
      const hover = await hoverAt(inLoop(statement));
      expect(hover).toContain("v");
      expect(hover).not.toContain("Inferred");
    });
  }
});

describe.skipIf(!pikeAvailable)("an expression that the syntax tree cannot type", () => {
  /** The marked text, and the expression whose type hover must show. */
  const expressions: [marked: string, expression: string][] = [
    ["map(m[s], lambda(Conf c) { return c; })[0]->|~url();", "map(m[s], lambda(Conf c) { return c; })[0]->url"],
    ["map(m[s], lambda(Conf c) { return c; })|~[0]->port;", "map(m[s], lambda(Conf c) { return c; })[0]"],
    ["map(m[s], lambda(Conf c) { return c; }|~)[0]->port;", "map(m[s], lambda(Conf c) { return c; })"],
    ["m|~[s][0];", "m[s]"],
    ["m->|~a;", "m->a"],
    ["(m + m)->a->|~port;", "(m + m)->a->port"],
    ["(argv + argv|~)[0];", "(argv + argv)"],
    ['argv[0] |~/ ",";', 'argv[0] / ","'],
    ["({ make() })[0]->|~port;", "({ make() })[0]->port"],
    ["upper_case(argv[*]|~);", "upper_case(argv[*])"],
    ['argv[*] |~+ "x";', 'argv[*] + "x"'],
  ];
  test("shows the compiler's type", async () => {
    const types = await shownTypes(expressions.map(([, expression]) => expression));
    for (const [i, [marked, expression]] of expressions.entries()) {
      expect({ expression, hover: await hoverAt(inLoop(marked)) }).toEqual({
        expression, hover: `\`\`\`pike\n${types[i]}\n\`\`\`\n\nThe compiler's type of \`${expression}\``,
      });
    }
  });
  test("is named with its backticks", async () => {
    const [type] = await shownTypes(["`+(argv, argv)[0]"]);
    expect(await hoverAt(inLoop("`+(argv, argv)|~[0];"))).toBe(
      `\`\`\`pike\n${type}\n\`\`\`\n\nThe compiler's type of \`\` \`+(argv, argv)[0] \`\``);
  });
  // Pike: "[*] not supported here." `typeof` would answer for one element.
  test("shows nothing where Pike refuses an automap", async () => {
    expect(await hoverAt(inLoop("mixed v = m[s][*]->kids|~[0];"))).toBeNull();
    expect(await hoverAt(inLoop("write(argv[*|~]);"))).toBeNull();
    expect(await hoverAt(inLoop('mixed v = argv[*] |~|| "x";'))).toBeNull();
  });
  test("shows nothing for mixed, for a literal and in a comment", async () => {
    for (const marked of ["make()->|~nothing;", "m[|~0];", "/* m|~[s] */"]) {
      expect({ marked, hover: await hoverAt(inLoop(marked)) }).toEqual({ marked, hover: null });
    }
  });
});

describe.skipIf(!pikeAvailable)("what the document uses", () => {
  test("is compiled as the editor shows it", async () => {
    const library = pathToFileURL(join(root, "lib.pike")).href;
    const text = 'inherit "lib.pike";\nint main() {\n  mixed |~v = ({ answer() });\n  return 0;\n}\n';
    const file = join(root, "uses-lib.pike");
    writeFileSync(file, text.replace("|~", ""));
    const [unsaved, saved] = ['string answer() { return ""; }\n', "int answer() { return 1; }\n"];
    const types: string[] = [];
    for (const content of [unsaved, saved]) {
      writeFileSync(join(root, "lib.pike"), content);
      types.push(...await pikeTypesOf(text.replace("mixed |~v = ({ answer() });", HERE), file, HERE, ["({ answer() })"]));
    }
    expect(await hoverAt(text, server, file)).toEndWith(`initialiser: \`${types[1]}\``);
    // The other file changes and is not saved. This one stays as it is.
    server.openDoc(library, unsaved);
    const position = { line: 2, character: 8 };
    const hover = await server.client.sendRequest("textDocument/hover", { textDocument: { uri: pathToFileURL(file).href }, position });
    expect((hover as { contents: { value: string } }).contents.value).toEndWith(`initialiser: \`${types[0]}\``);
  });
  test("is not compiled when it is very long", async () => {
    // Its braces do not balance, so no body can be left out.
    const text = `int main() {\n  mixed |~v = ({ 1 });\n#if 0\n  {\n#endif\n  return 0;\n}\n${"int filler() { return 1; }\n".repeat(8_000)}`;
    const asked = spyOn(server.server.context.worker, "typeAt");
    expect(await hoverAt(text)).toContain("mixed v");
    expect(asked).not.toHaveBeenCalled();
    asked.mockRestore();
  });
  test("is not compiled for a Roxen file, which stock Pike cannot check", async () => {
    const asked = spyOn(server.server.context.worker, "typeAt");
    const roxen = 'inherit "module";\nint main() {\n  mixed |~v = Roxen.True;\n  return 0;\n}\n';
    expect(await hoverAt(roxen)).not.toContain("Inferred");
    expect(asked).not.toHaveBeenCalled();
    // The same declaration in a file that is not Roxen's is asked about.
    await hoverAt("int main() {\n  mixed |~v = ({ 2 });\n  return 0;\n}\n");
    expect(asked).toHaveBeenCalledTimes(1);
    asked.mockRestore();
  });
  // Diagnostics compile it too (ADR 0050).
  test("is compiled for an ordinary file beside a Roxen module", async () => {
    mkdirSync(join(root, "app"));
    writeFileSync(join(root, "app", "tag.pike"), 'inherit "module";\nconstant module_type = MODULE_TAG;\n');
    const hover = await hoverAt(inLoop("mixed |~v = make();"), server, join(root, "app", "plain.pike"));
    expect(hover).toEndWith(`initialiser: \`${(await shownTypes(["make()"]))[0]}\``);
  });
});

describe.skipIf(!pikeAvailable)("while the compiler is busy", () => {
  test("hover shows the declaration, and the type once it is known", async () => {
    // Without diagnostics: each of them empties the cache.
    const quiet = await createTestServer({ rootUri: pathToFileURL(root).href, initializationOptions: { diagnosticMode: "off" } });
    const { worker } = quiet.server.context;
    const [type] = await shownTypes(["argv + argv"]);
    await worker.ping(); // The slow compile is then the only thing the worker has.
    let isBusy = true;
    const slow = worker.diagnose('int main() { _Static_assert((sleep(2), 1), ""); return 0; }\n', join(root, "slow.pike"))
      .finally(() => { isBusy = false; });
    const file = join(root, "waits.pike");
    const text = inLoop("mixed |~v = argv + argv;");
    const first = await hoverAt(text, quiet, file);
    expect(isBusy).toBe(true);
    expect(first).toContain("mixed v");
    expect(first).not.toContain("Inferred");
    await slow;
    await worker.ping(); // Behind the question that hover gave up on.
    const sent = spyOn(worker as unknown as { enqueue(method: string): Promise<unknown> }, "enqueue");
    expect(await hoverAt(text, quiet, file)).toEndWith(`initialiser: \`${type}\``);
    expect(sent.mock.calls.map(([method]) => method)).not.toContain("typeAt");
    await quiet.teardown();
  });
});

// What the security section of the README says. Diagnostics stop at the error
// in broken(); hover leaves its body out and gets to the assertion.
test.skipIf(!pikeAvailable)("hover can run an assertion that an error above keeps from diagnostics", async () => {
  const marker = join(root, "asserted");
  const text = `int broken() { return zork; }\nint main() {\n  _Static_assert(Stdio.write_file("${marker}", "x"), "");\n  mixed |~v = ({ 1 });\n  return 0;\n}\n`;
  const { worker } = server.server.context;
  const { diagnostics } = await worker.diagnose(text.replace("|~", ""), join(root, "above.pike"));
  expect(diagnostics.some(({ severity }) => severity === "error")).toBe(true);
  expect(existsSync(marker)).toBe(false);
  expect(await hoverAt(text)).toContain("Inferred");
  expect(existsSync(marker)).toBe(true);
});

test("with trust off, hover shows the declaration and starts nothing", async () => {
  const marker = join(root, "ran");
  mkdirSync(join(root, "untrusted"), { recursive: true });
  const untrusted = await createTestServer({
    rootUri: pathToFileURL(join(root, "untrusted")).href, initializationOptions: { trust: "syntaxOnly" },
  });
  try {
    const text = `int main() {\n  _Static_assert(Stdio.write_file("${marker}", "x"), "");\n  mixed |~v = ({ 1 });\n  return 0;\n}\n`;
    const file = join(root, "untrusted", "main.pike");
    expect(await hoverAt(text, untrusted, file)).toContain("mixed v");
    expect(await hoverAt(text.replace("|~v = ({ 1 })", "v = (({ 1 })|~)"), untrusted, file)).toBeNull();
    expect(untrusted.server.context.worker.isAlive).toBe(false);
    expect(existsSync(marker)).toBe(false);
  } finally {
    await untrusted.teardown();
    setPikeTrust("full"); // It holds for the whole process.
  }
});

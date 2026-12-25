/**
 * Strings as Pike reads them, and the paths in them (ADR 0066).
 *
 * What a string says is asked of `pike` itself. What a rename makes of each
 * path is in tests/fixtures/file-rename-programs, judged by Pike too.
 */

import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { builtinNames } from "../../server/src/features/builtinNames";
import { dottedPathTo } from "../../server/src/features/modulePathText";
import { FileName, pathsTo, type Reach } from "../../server/src/features/pathsInText";
import { ReceiverSource } from "../../server/src/features/receiverText";
import { mayHide, stringLiterals } from "../../server/src/features/stringLiterals";
import { PIKE_BINARY, pikeAvailable } from "../helpers/pikeAvailable";

function askPike(program: string): string {
  const file = join(mkdtempSync(join(tmpdir(), "literals-")), "ask.pike");
  writeFileSync(file, program);
  return execFileSync(PIKE_BINARY, [file], { encoding: "utf8" });
}

describe.skipIf(!pikeAvailable)("what Pike says too", () => {
  const LITERALS = [
    String.raw`"dog.pike"`, String.raw`"dog\56pike"`, String.raw`"\144og"`, String.raw`"d\x6fg"`, String.raw`"d\d111g"`, String.raw`"d\u006fg"`,
    String.raw`"d\U0000006fg"`, String.raw`"dog" ".pike"`, String.raw`"dog" /* " */ ".pike"`, '"dog" // "\n  ".pike"', '"do\\\ng"', String.raw`"dog" + ".pike"`,
    String.raw`"a\tb\\\"dog\""`, String.raw`#"dog"`, '#"do\ng"', String.raw`"do" #"g"`,
  ];

  test("every way to write a string says the same", () => {
    const said = askPike(`int main() {\n${LITERALS.map(each => `  write("%s\\0",\n${each}\n);`).join("\n")}\n  return 0;\n}\n`).split("\0").slice(0, -1);
    expect(said).toHaveLength(LITERALS.length);
    expect(LITERALS.map(each => [...stringLiterals(new ReceiverSource(each))].map(({ value }) => value).join("|"))).toEqual(said);
    // What a text does not spell it may still hide.
    for (const each of LITERALS) for (const word of ["dog", "dog.pike"]) {
      const says = [...stringLiterals(new ReceiverSource(each))].some(({ value }) => value.includes(word));
      if (says && !each.includes(word)) expect([each, mayHide(each, word)]).toEqual([each, true]);
    }
  });

  test("a builtin comes before a module of its name", () => {
    const names = ["write", "random", "search", "thread_create", "Iterator", "sprintf"];
    const defined = askPike(`int main() { write("%{%d%}", ({ ${names.map(name => `!undefinedp(all_constants()["${name}"])`).join(", ")} })); return 0; }`);
    expect(defined).toBe("1".repeat(names.length));
    expect(names.filter(name => !builtinNames.has(name))).toEqual([]);
  });
});

test("the path that ends in a name, over spaces and lines, and not past a keyword", () => {
  const pathIn = (code: string): string | null => dottedPathTo(code, code.lastIndexOf("Dog"), "Dog");
  expect(["Zoo.Dog", "Zoo . Dog", "Zoo .Sub.\n  Dog", ".Dog", "return .Dog", ". Dog"].map(pathIn)).toEqual(["Zoo.Dog", "Zoo.Dog", "Zoo.Sub.Dog", ".Dog", ".Dog", ".Dog"]);
  expect(["Dog", "x->Dog", "x->y.Dog", "f().Dog", "a[1..Dog]"].map(pathIn).filter(path => path?.includes("."))).toEqual([]);
});

describe("the strings that can be a path of dog.pike", () => {
  const LOADS: Reach = { loads: true, indexesFolder: false, includesMacro: false };
  const found = (text: string, reach: Reach | null = LOADS): string[] =>
    [...pathsTo(new ReceiverSource(text), new FileName("dog", ".pike"), reach)].flatMap(each => each ? [`${each.use} ${each.path} at ${each.at.character}`] : []);

  test.each([
    ['load("dog");', "unknown dog at 6"], ['all = ({ "dog" });', "unknown dog at 10"], ['x = "plugins/dog";', "unknown dog at 13"],
    ['x = "dog cat" / " ";', "unknown dog at 5"], ['write(load("dog"));', "unknown dog at 12"], ['x["dog"] = 1;', "unknown dog at 3"],
    ['write("%O", (program)"dog");', "program dog at 22"], ['x = "see dog.pike?a";', "unknown dog.pike at 9"],
  ])("%s", (text, expected) => { expect(found(text)).toEqual([expected]); });

  test.each([
    ['// "dog"'], ['write("dog");'], ['werror("%s %d", "dog", f(1));'], ['if (x == "dog") f();'], ['if ("dog" != x) f();'], ['switch (x) { case "dog": }'],
    ['y = x["dog"];'], ['has_prefix(x, "dog");'], ['x = "the dog ran";'], ['x = "hotdog";'], ['x = "dogs/cat";'], ['x = "hotdog.pike";'], ["#error the dog.pike is gone"],
    ['import "dog";'],
  ])("not %s", (text) => { expect(found(text)).toEqual([]); });

  test.each([
    ['foreach (get_dir("."), f) if (f == "dog") load(f);', "unknown dog at 36"], ['if (f == "dog.pike") f();', "unknown dog.pike at 10"],
    ['has_value(all, "dog.pike");', "unknown dog.pike at 16"], ['x["dog.pike"]();', "unknown dog.pike at 3"],
  ])("compared with what can be the name of a file: %s", (text, expected) => { expect(found(text)).toEqual([expected]); });

  test("not when nothing in the workspace loads what a string names", () => {
    expect(found('all = ({ "dog" });', { ...LOADS, loads: false })).toEqual([]);
  });

  test("a function of its own by the name of one that shows makes it a doubt again", () => {
    expect(found('void write(string s) { ((program)s)(); }\nint main() { write("dog"); }')).toEqual(["unknown dog at 20"]);
  });

  test("a thousand doubts at most in one file, and still every path that is sure", () => {
    const text = `x = ({ ${'"dog",'.repeat(5_000)} }); inherit "dog.pike";`;
    expect(found(text).filter(each => each.startsWith("unknown"))).toHaveLength(1_000);
    expect(found(text).filter(each => each.startsWith("program"))).toHaveLength(1);
    expect(found(text, null)).toHaveLength(1);
  });
});

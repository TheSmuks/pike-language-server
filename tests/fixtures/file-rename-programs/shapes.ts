/**
 * Small programs that each name a file in one way, and what the server has to
 * make of a rename of that file (ADR 0066). Pike judges them, before the rename
 * and after it: tools/lsp-audit/file-rename-programs.ts. Many are from the
 * review of pull request 403, whose reviewer wrote programs that broke.
 */

import type { Outcomes } from "../../../tools/lsp-audit/file-rename-sweep";

export interface RenameProgram {
  name: string;
  files: Record<string, string>;
  /** Symbolic links, and what each leads to. */
  links?: Record<string, string>;
  renames: Array<[from: string, to: string]>;
  outcome: Outcomes;
}

export const DOG = "int v = 4;\nclass Klass { int k = 5; }\nint f() { return 6; }\n";
export const COW = "int v = 14;\nclass Klass { int k = 15; }\nint f() { return 16; }\n";

/** A program that prints an expression, with what stands before `main`. */
export const prints = (expression: string, top = "", before = ""): string =>
  `${top}\nint main() { ${before} write("%O\\n", ${expression}); return 0; }\n`;

type Rename = [from: string, to: string];
const CAPITAL: Rename = ["Dog.pike", "Cat.pike"];
const LOWER: Rename = ["dog.pike", "cat.pike"];
const PLUGIN: Rename = ["plugins/dog.pike", "plugins/cat.pike"];

/** A `main.pike` beside the file that is renamed. */
function one(outcome: Outcomes, name: string, main: string, rename: Rename = LOWER, more: Record<string, string> = {}): RenameProgram {
  return { outcome, name, files: { [rename[0]]: DOG, "main.pike": main, ...more }, renames: [rename] };
}

function many(outcome: Outcomes, name: string, files: Record<string, string>, ...renames: Rename[]): RenameProgram {
  return { outcome, name, files, renames };
}

const builtin = (name: string, call: string): RenameProgram[] => [
  one("untouched", `builtin ${name}, and a file of that name that nothing names`, prints(call), [`${name}.pike`, "kort.pike"]),
  one("edited", `builtin ${name}, and a file of that name named by its path`, prints(`((program)"${name}.pike")()->f() + sizeof(({ ${call} }))`), [`${name}.pike`, "kort.pike"]),
];

/** A bare name that is not the file, for each thing that it can be instead. */
const MEANT_OTHERWISE: RenameProgram[] = [
  ...builtin("write", 'write("a")'), ...builtin("random", "random(1)"), ...builtin("search", 'search("ab", "b")'), ...builtin("map", "map(({ 1 }), lambda(int x) { return x; })"),
  one("edited", "a builtin, and the file as .random", prints("random(1) + .random()->f()"), ["random.pike", "kort.pike"]),
  one("edited", "a builtin, and a module file as .random", prints("random(1) + .random.f()"), ["random.pmod", "kort.pmod"]),
  one("edited", "a builtin, and a member of a module folder", prints('Zoo.search()->f() + search("ab", "b")'), ["Zoo.pmod/search.pike", "Zoo.pmod/find.pike"]),
  one("edited", "a local variable", prints("Dog", "", 'write("%O\\n", Dog()->f()); int Dog = 3;'), CAPITAL),
  one("edited", "a parameter", prints("g(2) + Dog()->f()", "int g(int Dog) { return Dog; }"), CAPITAL),
  one("edited", "a member", prints("Z()->h() + Dog()->f()", "class Z { int Dog() { return 1; } int h() { return Dog(); } }"), CAPITAL),
  one("edited", "an inherited name", prints("Z()->h() + Dog()->f()", "class Y { int Dog() { return 1; } }\nclass Z { inherit Y; int h() { return Dog(); } }"), CAPITAL),
  one("edited", "a class", prints("Z()->g() + Dog()->f()", "class Z { class Dog { int f() { return 99; } } int g() { return Dog()->f(); } }"), CAPITAL),
  one("edited", "a member of an imported module", prints("g() + .Dog()->f()", 'import "lib";\nint g() { return Dog(); }'), CAPITAL, { "lib/module.pmod": "int Dog() { return 2; }\n" }),
  one("edited", "a module of an imported folder", prints("Dog()->f() + .Dog()->f()", 'import "lib";'), CAPITAL, { "lib/Dog.pike": COW }),
  one("edited", "the parameter of a macro", prints("MK(4) + Dog()->f()", "#define MK(Dog) (Dog + 1)"), CAPITAL),
];

const OTHER = "class A { int f() { return 26; } }\n";
/** An `inherit` gives its program a label for `label::f()`: the module's name, or the string when it is a name, as in `"dog"`. */
const LABELS: RenameProgram[] = [
  one("edited", "label of a path", prints("dog::f()", 'inherit "dog";')),
  one("flagged", "label of a path in pieces", prints("dog::f()", 'inherit "do" "g";')),
  one("edited", "label of a module", prints("Dog::f()", "inherit Dog;"), CAPITAL),
  one("edited", "label of a module beside the file", prints("Dog::f()", "inherit .Dog;"), CAPITAL),
  one("edited", "label of a module folder's member", prints("Dog::f()", "inherit Zoo.Dog;"), ["Zoo.pmod/Dog.pike", "Zoo.pmod/Cat.pike"]),
  one("edited", "label from a class inside", prints("K()->g()", 'inherit "dog";\nclass K { int g() { return dog::f(); } }')),
  one("edited", "label of what a class inherits", prints("B()->g()", 'class A { inherit "dog"; }\nclass B { inherit A; int g() { return dog::f(); } }')),
  one("edited", "label of what a class inherits, by both", prints("B()->g()", "class A { inherit Dog; }\nclass B { inherit A; int g() { return A::Dog::f(); } }"), CAPITAL),
  one("edited", "label of its own", prints("dog::f()", 'inherit "dog" : dog;')),
  one("edited", "label of another program, and the file with its extension", prints("dog::f()", `${OTHER}inherit A : dog;\ninherit "dog.pike";`)),
  one("edited", "label of a constant", prints("P::f()", 'constant P = (program)"dog";\ninherit P;')),
  one("edited", "new name is a label, and the file has none", prints("cat::f()", `${OTHER}inherit A : cat;\ninherit "dog.pike";`)),
  one("edited", "new name is a label, and the file has its own", prints("cat::f()", `${OTHER}inherit A : cat;\ninherit "dog" : d;`)),
  one("declined", "new name is a label, before", prints("cat::f()", `${OTHER}inherit A : cat;\ninherit "dog";`)),
  one("declined", "new name is a label, after", prints("dog::f() + cat::f()", `${OTHER}inherit "dog";\ninherit A : cat;`)),
  one("declined", "new name is a label after that of the file", prints("dog::f()", `${OTHER}inherit "dog";\ninherit A : cat;`)),
  one("declined", "new name is a label after that of a module", prints("Dog::f()", `${OTHER}inherit Dog;\ninherit A : Cat;`), CAPITAL),
  one("edited", "new name is a label, and nothing asks for either", prints("f()", `${OTHER}inherit "dog";\ninherit A : cat;`)),
  one("edited", "label that a later inherit has too", prints("dog::f()", `${OTHER}inherit "dog";\ninherit A : dog;`)),
  one("edited", "label that an earlier inherit has too", prints("dog::f()", `${OTHER}inherit A : dog;\ninherit "dog";`)),
  one("flagged", "label as a string", prints('"dog"::f()', 'inherit "dog";')),
  one("flagged", "label as a string, with the extension", prints('"dog.pike"::f()', 'inherit "dog.pike";')),
  one("edited", "path in a folder has no short label", prints("dog::f()", `${OTHER}inherit A : dog;\ninherit "lib/dog";`), ["lib/dog.pike", "lib/cat.pike"]),
  one("declined", "new name is the label beside a module", prints("Cat::f()", `${OTHER}inherit A : Cat;\ninherit Dog;`), CAPITAL),
  one("declined", "new name is the label of a member of the file", prints("Cat::k", "inherit Dog.Klass : Cat;\ninherit .Dog;"), ["Dog.pmod", "Cat.pmod"]),
  one("declined", "new name is a label of what the file is inherited with", prints("cat::f()", 'inherit "base.pike";\ninherit "dog";'), LOWER, { "base.pike": `${OTHER}inherit A : cat;\n` }),
  one("declined", "new name is a label, and a header inherits the file", prints("cat::f()", `${OTHER}inherit A : cat;\n#include "h.h"`), LOWER, { "h.h": 'inherit "dog";\n' }),
  one("declined", "new name is a class around the only use of the label", prints("cat()->g()", 'inherit "dog";\nclass cat { int f() { return 1; } int g() { return dog::f(); } }')),
  one("declined", "new name is a class around a class with the label", prints("cat()->In()->g()", 'inherit "dog";\nclass cat { int f() { return 1; } class In { int g() { return dog::f(); } } }')),
  // Pike would still find the file: a label is no function. The server refuses more than it has to, and says so.
  one("declined", "new name is a function beside the label", prints("dog::f() + cat()", 'inherit "dog";\nint cat() { return 3; }')),
  ...["global", "local", "predef", "this", "this_program"].map(word =>
    one("declined", `new name is what ${word}:: means`, prints("K()->g()", `int f() { return 9; }\nclass K { inherit "dog"; int f() { return 1; } int g() { return dog::f(); } }`), ["dog.pike", `${word}.pike`])),
  one("declined", "new name is a class around the file's label", prints("cat()->g()", 'class cat { inherit "dog"; int f() { return 1; } int g() { return dog::f() + cat::f(); } }')),
];

/** Paths that are more than one plain string. */
const WRITTEN_OTHERWISE: RenameProgram[] = [
  one("edited", "an escape beside the name", prints("f()", 'inherit "dog\\56pike";')),
  one("flagged", "an escape in the name", prints("f()", 'inherit "d\\157g.pike";')),
  one("flagged", "an escape in the name in a cast", prints('((program)"d\\157g.pike")()->f()')),
  one("flagged", "an escape right before the name", prints("f()", 'inherit "\\56/dog.pike";')),
  one("edited", "two strings, cut beside the name", prints("f()", 'inherit "dog" ".pike";')),
  one("flagged", "two strings, cut in the name", prints("f()", 'inherit "do" "g.pike";')),
  one("edited", "two strings, folder and file", prints("f()", 'inherit "lib/" "dog.pike";'), ["lib/dog.pike", "lib/cat.pike"]),
  one("edited", "two strings on two lines, with a comment", prints("f()", 'inherit "dog" // the dog\n  ".pike";')),
  one("edited", "two strings in a cast", prints('((program)"dog" ".pike")()->f()')),
  one("flagged", "two strings in parentheses in a cast", prints('((program)("dog" ".pike"))()->f()')),
  one("flagged", "a sum in a cast", prints('((program)("dog" + ".pike"))()->f()')),
  one("flagged", "a macro for the path", prints("f()", '#define P "dog"\ninherit P;')),
  one("flagged", "a macro for the folder", prints("f()", '#define LIB "lib/"\ninherit LIB "dog";'), ["lib/dog.pike", "lib/cat.pike"]),
  one("flagged", "a macro that inherits", prints("f()", '#define INH(X) inherit X\nINH("dog");')),
  one("flagged", "a macro that casts", prints('P("dog")()->f()', "#define P(X) ((program)X)")),
  one("flagged", "a macro that makes the string", prints("f()", "#define INH(X) inherit #X\nINH(dog);")),
  one("edited", "a string with a hash", prints("f()", 'inherit #"dog";')),
  one("edited", "an object cast without extension", prints('((object)"dog")->f()')),
  one("edited", "an object cast with a folder", prints('((object)"./dog")->f()')),
  one("flagged", "cast_to_object", prints('master()->cast_to_object("dog", __FILE__)->f()')),
  one("flagged", "cast_to_program", prints('master()->cast_to_program("dog", __FILE__)()->f()')),
  one("flagged", "a macro that joins two halves", prints("MK(Do)()->f()", "#define MK(X) X##g"), CAPITAL),
  one("flagged", "a macro that joins its half and another", prints("MK(og)()->f()", "#define MK(X) D##X"), CAPITAL),
  one("flagged", "a macro that joins two arguments", prints("MK(Do, g)()->f()", "#define MK(X, Y) X##Y"), CAPITAL),
  one("edited", "spaces at the dot", prints("Zoo . Dog()->f() + Zoo .Dog()->v"), ["Zoo.pmod/Dog.pike", "Zoo.pmod/Cat.pike"]),
  // The parser reads no name there, so the server cannot tell what it is.
  one("flagged", "a comment and a new line at the dot", prints("Zoo./* the */\n  Dog()->f()"), ["Zoo.pmod/Dog.pike", "Zoo.pmod/Cat.pike"]),
];

const HEADER = "#define A 1\n";
const HEADERS: RenameProgram[] = [
  many("edited", "a header with an escape", { "dog.h": HEADER, "main.pike": `#include "dog\\56h"\n${prints("A")}` }, ["dog.h", "cat.h"]),
  many("flagged", "a header by a macro", { "dog.h": HEADER, "main.pike": `#define H <dog.h>\n#include H\n${prints("A")}` }, ["dog.h", "cat.h"]),
  many("flagged", "a header by two macros", { "dog.h": HEADER, "main.pike": `#define N dog\n#define H <N.h>\n#include H\n${prints("A")}` }, ["dog.h", "cat.h"]),
  many("edited", "a header with a comment before it", { "dog.h": HEADER, "main.pike": `#include /* x */ "dog.h"\n${prints("A")}` }, ["dog.h", "cat.h"]),
  many("flagged", "a macro of a header, where one file means a variable by the name", {
    "Dog.pike": DOG, "names.h": "#define LOC (Dog()->f())\n", "kid.pike": '#include "names.h"\nint g() { return LOC; }\n',
    "main.pike": prints('LOC + ((program)"kid.pike")()->g()', '#include "names.h"\nclass Cow { int f() { return 1; } }', "program Dog = Cow;"),
  }, CAPITAL),
  many("edited", "a file as text", { "dog.h": "hi", "main.pike": prints("s", 'string s =\n#string "dog.h"\n;') }, ["dog.h", "cat.h"]),
  many("flagged", "a header read as a file", { "dog.h": "hi", "main.pike": prints('Stdio.read_file("dog.h")') }, ["dog.h", "cat.h"]),
];

/** A name that a program puts to use when it runs. */
const AT_RUN_TIME: RenameProgram[] = [
  one("flagged", "a variable that is cast", prints("((program)p)()->f()", "", 'string p = "dog";')),
  one("flagged", "a variable for resolv()", prints("master()->resolv(p)()->f()", "", 'string p = "Dog";'), CAPITAL),
  one("flagged", "a list for resolv()", prints("map(({ \"Dog\" }), master()->resolv)[0]()->f()"), CAPITAL),
  one("flagged", "a loop over a list", prints("0", "", 'foreach (({ "Dog" }), string p) write("%O", master()->resolv(p)()->f());'), CAPITAL),
  one("flagged", "a list in one string", prints("0", "", 'foreach ("dog main" / " ", string p) if (p != "main") write("%O", ((program)p)()->f());')),
  one("flagged", "folder, name and extension", prints('((program)(__DIR__ + "/" + n + ".pike"))()->f()', "", 'string n = "dog";')),
  one("flagged", "sprintf()", prints('((program)sprintf("%s.pike", "dog"))()->f()')),
  one("flagged", "compile_file()", prints('compile_file(combine_path(__DIR__, n + ".pike"))()->f()', "", 'string n = "dog";')),
  one("flagged", "a function that loads", prints('load("dog")->f()', 'object load(string n) { return ((program)("plugins/" + n + ".pike"))(); }'), ["plugins/dog.pike", "plugins/cat.pike"]),
  one("flagged", "a list for a loader", prints("0", "", 'foreach (({ "dog" }), string n) write("%O", ((program)combine_path(__DIR__, "plugins", n))()->f());'), ["plugins/dog.pike", "plugins/cat.pike"]),
  one("flagged", "a constant that is cast", prints("((program)P)()->f()", 'constant P = "dog";')),
  one("flagged", "a loader in another file", prints('((program)"load.pike")()->load("dog")->f()'), LOWER, { "load.pike": "object load(string n) { return ((program)n)(); }\n" }),
  one("flagged", "a name that another file returns", prints('((program)((program)"pick.pike")()->pick())()->f()'), LOWER, { "pick.pike": 'string pick() { return "dog"; }\n' }),
  one("flagged", "a file found by its name", prints("0", "", 'foreach (sort(get_dir(__DIR__)), string f) if (f == "dog.pike") write("%O", ((program)f)()->f());')),
  one("flagged", "a file found by its name without extension", prints("0", "", 'foreach (sort(get_dir(__DIR__)), string f) if (f - ".pike" == "dog") write("%O", ((program)f)()->f());')),
  one("flagged", "a member found by its name", prints("0", "", 'foreach (sort(indices(Zoo)), string n) if (n == "Dog") write("%O", Zoo[n]()->f());'), ["Zoo.pmod/Dog.pike", "Zoo.pmod/Cat.pike"]),
  one("flagged", "a member by a string", prints("Zoo[k]()->f()", "", 'string k = "Dog";'), ["Zoo.pmod/Dog.pike", "Zoo.pmod/Cat.pike"]),
  one("flagged", "a member by a string there", prints('Zoo["Dog"]()->f()'), ["Zoo.pmod/Dog.pike", "Zoo.pmod/Cat.pike"]),
  one("edited", "a member of what a variable holds", prints("z->Dog()->f()", "", "mixed z = Zoo;"), ["Zoo.pmod/Dog.pike", "Zoo.pmod/Cat.pike"]),
  // #409: the name stands in no path, and what makes one of it does not say "program".
  one("flagged", "a file asked for by its name", prints('!!file_stat("plugins/" + n + ".pike")', "", 'string n = "dog";'), PLUGIN),
  one("flagged", "a file read by its name", prints('sizeof(Stdio.read_file("plugins/" + n + ".pike"))', "", 'string n = "dog";'), PLUGIN),
  one("flagged", "a file read by its name and compiled", prints('compile(cpp(Stdio.read_file("plugins/" + n + ".pike")))()->f()', "", 'string n = "dog";'), PLUGIN),
  one("flagged", "a header read by its name", prints('sizeof(Stdio.read_file("tpl/" + n + ".h"))', "", 'string n = "dog";'), ["tpl/dog.h", "tpl/cat.h"]),
  one("flagged", "a file run by its name", prints('Process.run(({ "pike", n + ".pike" }))->stdout', "", 'string n = "tool";'), ["tool.pike", "cat.pike"], { "tool.pike": 'int main() { write("hi"); return 0; }\n' }),
  one("flagged", "low_cast_to_program", prints('master()->low_cast_to_program("dog", __FILE__)()->f()')),
  one("flagged", "root_module[]", prints('master()->root_module["Dog"]()->f()'), CAPITAL),
  one("flagged", "a list in one string, split elsewhere", prints("0", 'constant PLUGINS = "main, dog";', 'foreach (PLUGINS / ", ", string p) if (p != "main") write("%O", ((program)p)()->f());')),
  one("flagged", "a macro that joins its argument between two parts", prints("MK(o)()->f()", "#define MK(X) D##X##g"), CAPITAL),
  one("flagged", "the sure edits, and a list beside them", prints("Dog()->f() + master()->resolv(all[0])()->f()", 'constant all = ({ "Dog" });'), CAPITAL),
  one("edited", "strings that are no path, in a program that loads", prints('((program)p)()->f() + f() + (p == "dog" ? 1 : 2)', 'inherit "dog.pike";', 'string p = "main2.pike"; write("dog"); write("%s of dog.pike", "dog"); werror("dog"); // dog\n'),
    LOWER, { "main2.pike": COW }),
];

/** The name in a string that holds Pike code. */
const IN_COMPILED_STRINGS: RenameProgram[] = [
  ...([
    ["the type of a variable", "Dog d;"], ["the type of an argument", "int g(Dog d) { return d->v; }"], ["a part of a type", "array(Dog) d = ({});"],
    ["a value", "program p = Dog;"], ["an element", "mixed q = ({ Dog, 1 });"], ["a result", "program g() { return Dog; }"], ["an inherit", "inherit Dog;"],
    ["a call", "object o = Dog();"], ["the module of a class", "Dog.Klass k;"], ["a constant", "constant x = Dog;"],
    ["what a program is compared with", "int g(object o) { return object_program(o) == Dog; }"], ["a condition", "#if constant(Dog)\\nint a;\\n#else\\n#error no\\n#endif"],
  ] as const).map(([what, code]) => one("flagged", `${what}, in a string that is compiled`, prints(`!!compile_string("${code}")`), CAPITAL)),
  one("flagged", "a variable for compile()", prints("!!compile(code)", "", 'string code = "Dog d;";'), CAPITAL),
  one("flagged", "sprintf() for compile_string()", prints('!!compile_string(sprintf("%s d;", "Dog"))'), CAPITAL),
  one("flagged", "a generated file", prints("!!compile_string(code, __FILE__)", "", 'string code = "class X { Dog pet; }";'), CAPITAL),
];

/** What the new name would mean where it stands already. */
const NEW_NAME_IN_USE: RenameProgram[] = [
  one("declined", "asked for with a dot", prints("a", "#if constant(.Lynx)\nint a = 1;\n#else\nint a = 2;\n#endif"), ["Dog.pike", "Lynx.pike"]),
  one("declined", "asked for by resolv()", prints('!!master()->resolv("Lynx")'), ["Dog.pike", "Lynx.pike"]),
  one("declined", "asked for with a dot, off the module path", prints('((program)"lib/ask.pike")()->a'), ["lib/Dog.pike", "lib/Lynx.pike"],
    { "lib/ask.pike": "#if constant(.Lynx)\nint a = 1;\n#else\nint a = 2;\n#endif\n" }),
  one("declined", "asked for in the module folder", prints("Zoo.Kid()->a"), ["Zoo.pmod/Dog.pike", "Zoo.pmod/Lynx.pike"],
    { "Zoo.pmod/Kid.pike": "#if constant(.Lynx)\nint a = 1;\n#else\nint a = 2;\n#endif\n" }),
  one("declined", "asked for as a member", prints("a", "#if constant(Zoo.Lynx)\nint a = 1;\n#else\nint a = 2;\n#endif"), ["Zoo.pmod/Dog.pike", "Zoo.pmod/Lynx.pike"]),
  one("declined", "a module, where the folder is imported", prints("Cat()->f()", 'import "lib";'), ["lib/Dog.pike", "lib/Cat.pike"], { "Cat.pike": COW }),
  one("declined", "a builtin, where the folder is imported", prints("random(1)", 'import "lib";'), ["lib/Dog.pike", "lib/random.pike"]),
  one("declined", "a builtin, where a macro imports the folder", prints("random(1)", '#define LIB "lib"\nimport LIB;'), ["lib/Dog.pike", "lib/random.pike"]),
  one("declined", "a builtin, where the module folder is imported", prints("random(1)", "import Lib;"), ["Lib.pmod/Dog.pike", "Lib.pmod/random.pike"]),
  one("declined", "a builtin, in a header where the folder is imported", prints("g()", 'import "lib";\n#include "g.h"'), ["lib/Dog.pike", "lib/random.pike"], { "g.h": "int g() { return random(1); }\n" }),
  one("declined", "a module of Pike, where the folder is imported", prints("!!Stdio.File", 'import "lib";'), ["lib/Dog.pmod", "lib/Stdio.pmod"]),
  one("declined", "a class of the module folder itself", prints("Zoo.Dog()->f()"), ["Zoo.pmod/Dog.pike", "Zoo.pmod/Lynx.pike"], { "Zoo.pmod/module.pmod": "class Lynx { int f() { return 1; } }\n" }),
  one("untouched", "a parameter", prints("g(3)", "int g(int Cat) { return Cat; }"), CAPITAL),
  one("declined", "a path without extension, and a name that ends in .pike", prints("f()", 'inherit "Dog";'), ["Dog.pike", "Cat.pike.pike"]),
  one("declined", "a path without extension, and a name that ends in .so", prints("f()", 'inherit "Dog";'), ["Dog.pike", "Cat.so.pike"]),
  one("edited", "a path without extension, and a name with a dot", prints("f()", 'inherit "Dog";'), ["Dog.pike", "Dog.v2.pike"]),
  one("edited", "a path with its extension, and a name that ends in .pike", prints("f()", 'inherit "Dog.pike";'), ["Dog.pike", "Cat.pike.pike"]),
];

const FOLDERS: RenameProgram[] = [
  many("declined", "a folder that only its own files name", { "Zoo.pmod/Dog.pike": DOG, "Zoo.pmod/Kid.pike": "inherit Zoo.Dog;\n", "main.pike": prints("1") }, ["Zoo.pmod", "Ark.pmod"]),
  many("declined", "a folder that only code in it names", { "Zoo.pmod/Dog.pike": DOG, "Zoo.pmod/Kid.pike": "int g() { return Zoo.Dog()->f(); }\n" }, ["Zoo.pmod", "Ark.pmod"]),
  many("declined", "a module.pmod that only its folder names", { "Zoo.pmod/module.pmod": "int q() { return 7; }\n", "Zoo.pmod/Kid.pike": "int g() { return Zoo.q(); }\n" }, ["Zoo.pmod/module.pmod", "Zoo.pmod/other.pmod"]),
  many("declined", "a module.pmod by .module", { "Zoo.pmod/module.pmod": "int q() { return 7; }\n", "Zoo.pmod/Kid.pike": "int g() { return .module.q(); }\n" }, ["Zoo.pmod/module.pmod", "Zoo.pmod/other.pmod"]),
  many("declined", "a folder in a folder", { "Zoo.pmod/Sub.pmod/Dog.pike": DOG, "Zoo.pmod/Sub.pmod/Kid.pike": "inherit Zoo.Sub.Dog;\n" }, ["Zoo.pmod/Sub.pmod", "Zoo.pmod/Under.pmod"]),
  many("declined", "a folder in the path of a header", { "Zoo.pmod/defs.h": HEADER, "main.pike": `#include "Zoo.pmod/defs.h"\n${prints("A")}` }, ["Zoo.pmod", "Ark.pmod"]),
  many("untouched", "a folder that nothing names", { "Zoo.pmod/Dog.pike": DOG, "main.pike": prints("1") }, ["Zoo.pmod", "Ark.pmod"]),
];

const LINKS: RenameProgram[] = [
  { outcome: "edited", name: "the link to a file", files: { "real/Dog.pike": DOG, "main.pike": prints("Dog()->f()") }, links: { "Dog.pike": "real/Dog.pike" }, renames: [CAPITAL] },
  { outcome: "flagged", name: "a file that a link leads to", files: { "real/Dog.pike": DOG, "main.pike": prints("Dog()->f()") }, links: { "Dog.pike": "real/Dog.pike" }, renames: [["real/Dog.pike", "real/Cat.pike"]] },
  { outcome: "edited", name: "a link by its path", files: { "store/x/Lib.pike": DOG, "main.pike": prints("f()", 'inherit "Lib.pike";') }, links: { "Lib.pike": "store/x/Lib.pike" }, renames: [["Lib.pike", "Bib.pike"]] },
  { outcome: "flagged", name: "a file that a link leads to, by the path of the link", files: { "store/x/Lib.pike": DOG, "main.pike": prints("f()", 'inherit "Lib.pike";') }, links: { "Lib.pike": "store/x/Lib.pike" }, renames: [["store/x/Lib.pike", "store/x/Bib.pike"]] },
  { outcome: "edited", name: "a file in a folder with a link to it", files: { "real/Dog.pike": DOG, "main.pike": prints('((program)"lnk/Dog.pike")()->f()') }, links: { lnk: "real" }, renames: [["real/Dog.pike", "real/Cat.pike"]] },
];

/** Renames for which there are no edits: moves, other extensions, several files. */
const MOVES: RenameProgram[] = [
  many("declined", "a move onto a module of Pike", { "lib/Gmp.pmod": "int x;\n", "main.pike": prints("Gmp.mpz(4)") }, ["lib/Gmp.pmod", "Gmp.pmod"]),
  many("declined", "a move onto a name that is asked for", { "lib/Dog.pmod": "int x;\n", "main.pike": prints("a", "#if constant(.Dog)\nint a = 1;\n#else\nint a = 2;\n#endif") }, ["lib/Dog.pmod", "Dog.pmod"]),
  many("declined", "a move in front of what a path leads to", { "a/dog.pike": COW, "b/main.pike": prints("f()", 'inherit "dog.pike";'), "dog.pike": DOG }, ["a/dog.pike", "b/dog.pike"]),
  many("declined", "two files, of which one gets the name of a module", { "Dog.pike": DOG, "Cow.pike": DOG, "main.pike": prints("Gmp.mpz(3)") }, ["Dog.pike", "Gmp.pike"], ["Cow.pike", "Ox.pike"]),
  many("declined", "two files, of which the second is named", { "Dog.pike": DOG, "Cow.pike": DOG, "main.pike": prints("Cow()->f()") }, CAPITAL, ["Cow.pike", "Ox.pike"]),
  many("declined", "a header that becomes a program", { "Dog.h": DOG, "main.pike": prints("a", "#if constant(Dog)\nint a = 1;\n#else\nint a = 2;\n#endif") }, ["Dog.h", "Dog.pike"]),
  many("declined", "a folder with a path out of it", { "Zoo.pmod/Kid.pike": 'inherit "../base.pike";\n', "base.pike": DOG }, ["Zoo.pmod", "lib/Zoo.pmod"]),
  many("declined", "a file that becomes the module of its folder", { "Zoo.pmod/Extra.pmod": COW, "Zoo.pmod/f.pmod": "int z = 1;\n", "main.pike": prints("Zoo.f") }, ["Zoo.pmod/Extra.pmod", "Zoo.pmod/module.pmod"]),
  many("untouched", "a move that nobody notices", { "lib/Dog.pike": DOG, "main.pike": prints("1") }, ["lib/Dog.pike", "pets/Dog.pike"]),
  many("untouched", "two files that nobody names", { "Dog.pike": DOG, "Cow.pike": COW, "main.pike": prints("1") }, CAPITAL, ["Cow.pike", "Ox.pike"]),
];

export const RENAME_PROGRAMS: readonly RenameProgram[] = [
  ...MEANT_OTHERWISE, ...LABELS, ...WRITTEN_OTHERWISE, ...HEADERS, ...AT_RUN_TIME, ...IN_COMPILED_STRINGS, ...NEW_NAME_IN_USE, ...FOLDERS, ...LINKS, ...MOVES,
];

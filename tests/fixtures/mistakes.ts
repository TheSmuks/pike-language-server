/**
 * Small programs with mistakes: those that showed a defect of the published
 * diagnostics in review, and their neighbours. No expectation is written
 * down here. The tests ask `pike` what it says about each.
 */

export interface Mistake {
  name: string;
  source: string;
  /** Files beside the program, by name. */
  files?: Record<string, string>;
}

const lines = (...text: string[]): string => text.join("\n") + "\n";
const main = (...body: string[]): string => lines("int main() {", ...body.map(line => `  ${line}`), "  return 0;", "}");
const of = (name: string, source: string, files?: Record<string, string>): Mistake => ({ name, source, files });

/** Messages of several lines, and messages that follow from another, by what they are about. */
const ELSEWHERE: Record<string, string> = {
  "a block left open": lines("int f() {", "  return 1;"),
  "a type that does not fit": lines("int f() {", '  int n = "x";', "  return n;", "}"),
  "a member that is not there": lines("int f() { return Stdio.nosuch(); }"),
  "an illegal character": lines("int f() { int a = 1 $ 2; }"),
  "one argument twice": lines("int f(int a, int a) { return a; }"),
  "a constant that divides by zero": lines("constant x = 1/0;"),
  "warnings in the words of the compiler": lines("#warning first", "#warning Function type: use foo()", "#warning Expected: int.",
    "#warning Got     : int.", "#warning Opening '{' was here.", "#warning Index   : it", "#warning Compilation failed.", "int f() { return 1; }"),
};
/** The same mistakes in another file: one that is inherited, one that is included, and a module. */
const IN_ANOTHER_FILE: Mistake[] = Object.entries(ELSEWHERE).flatMap(([name, source]) => [
  of(`${name}, in a file that is inherited`, lines('inherit "other.pike";', "int main() { return 0; }"), { "other.pike": source }),
  of(`${name}, in a header`, lines('#include "other.h"', "int main() { return 0; }"), { "other.h": source }),
  of(`${name}, in a module`, lines("int main() { return .Other.f(); }"), { "Other.pmod": source }),
]);

export const MISTAKES: readonly Mistake[] = [
  // One token missing, once and on lines that follow each other
  of("three arrays without a brace", main("array a = ({ 1, 2 );", "array b = ({ 3, 4 );", "array c = ({ 5, 6 );")),
  of("two mappings without a bracket", main('mapping m = ([ "a": 1 );', 'mapping n = ([ "b": 2 );', "sizeof(m) + sizeof(n);")),
  of("three mappings without a bracket", main('mapping m = ([ "a": 1 );', 'mapping n = ([ "b": 2 );', 'mapping o = ([ "c": 3 );')),
  of("two arrays without a brace on one line", main("array a = ({ 1 ); array b = ({ 2 );")),
  of("a reserved word, then a missing brace", lines("int main() {", "  int class = 1;", "  array b = ({ 3, 4 );", "  return sizeof(b);", "}")),
  of("else without if, then a missing brace", main("int x = 1;", "else x = 2;", "array b = ({ 3, 4 );")),
  of("a missing semicolon", main("int a = 1", "int b = 2;", "a + b;")),
  of("a missing parenthesis", main("return (1;")),
  of("a missing parenthesis of a condition", main("while (1 { }")),
  of("a missing brace at the end", lines("int main() {", "  if (1) {", "    return 1;", "  return 0;", "}")),
  of("three blocks left open", lines("int main() {", "  {", "    {", "      return 0;")),
  of("the file ends in a call", lines("int main() {", "  return sizeof((")),
  of("a semicolon too many in a list", main("array a = ({ 1; 2 });")),
  of("two illegal characters", main("int a = 1 $ 2;", "int b = 3 § 4;")),
  of("two reserved words", main("int class = 1; int return = 2;")),

  // A name that is not there, and another mistake beside it
  of("a void call beside an unknown name", lines("void nothing() { }", ...main("bar(); nothing()();").split("\n").slice(0, -1))),
  of("a void condition beside an unknown name", lines("void nothing() { }", ...main("if (baz) { } if (nothing()) { }").split("\n").slice(0, -1))),
  of("a void assignment beside an unknown name", lines("void nothing() { }", ...main("foo(); int v = nothing();", "v;").split("\n").slice(0, -1))),
  of("one unknown name twice", main("nope(); nope();")),
  of("one unknown name twice, called and not", main("nope(); int n = nope; n;")),
  of("two unknown names", main("foo(); bar();")),
  // Pike stops after 21 errors.
  of("an unknown name in every condition", main(
    "if (nope) { }", "while (nope) { }", "do { } while (nope);", "for (; nope; ) { }", "switch (nope) { case 1: break; }",
    "int a = nope ? 1 : 2;", "if (nope && 1) { }", "a;")),
  of("an unknown name in every role", main(
    "nope(1);", "int a = nope;", "foreach (nope, int z) { z; }", "mixed b = nope[1];", "mixed c = nope->x;",
    "nope->call(1);", "write(nope);", "nope d;", "a; b; c; d;")),
  of("the result of an unknown name", main(
    "foreach (nope(), int z) { z; }", "nope()();", "nope()->x(1);", "mixed a = (int)nope;", "mixed b = (1, nope);", "a; b;")),
  of("an unknown name twice in one call", lines("int add(int a, int b) { return a + b; }", ...main("add(nope, nope);").split("\n").slice(0, -1))),
  of("a member of an unknown module", main("a.b.c();", "Stdio.no.b();", "Stdio.File.nosuch();")),
  of("a member of a missing module as argument", main("sizeof(@Stdio.nosuch);", "Stdio.nosuch[1..2];")),
  of("an unknown member in every role", main(
    "Stdio.nosuch();", "Stdio.nosuch(1);", "int a = Stdio.nosuch;", "foreach (Stdio.nosuch, int z) { z; }",
    "mixed b = Stdio.nosuch[1];", "Stdio.nosuch d;", "a; b; d;")),
  of("two unknown members with arguments", main("mixed v = Array.nosuch(1) + String.nosuch(2); v;")),
  of("two unknown members of one name", main("Array.nosuch(); String.nosuch();")),
  of("an unknown name beside operators", main("int a = nope && 1; int b = !nope;", "mapping m = ([ nope: 1 ]);", "a; b; m;")),
  of("a default without a colon", main("switch (1) { default 2; }")),
  of("an enum that divides by zero", lines("enum E { A = 1/0 }", "int main() { return 0; }")),
  of("a directive that is a sign", lines("#%", "int main() { return 0; }")),
  of("a quote that ends nowhere in a condition", lines("#if 'a", "#endif", "int main() { return 0; }")),
  of("an unknown name in a loop", main("foreach (missing; int i; int v) { i + v; }")),
  of("a member not in local scope", lines("int f() { return local::nope() + ::nada(); }")),

  // Two of a kind on one line
  of("two bad arguments of two calls", lines("int add(int a, int b) { return a + b; }", ...main('int c = add("p", 1); int d = add(2, "q"); c + d;').split("\n").slice(0, -1))),
  of("a bad argument in a nested call", lines("int add(int a, int b) { return a + b; }", ...main('add(add(1, "inner"), 2);').split("\n").slice(0, -1))),
  of("three bad arguments in nested calls", lines("int add(int a, int b) { return a + b; }", ...main('add(add("x", 1), add(2, add(3, "z")));').split("\n").slice(0, -1))),
  of("the same bad argument twice", lines("int one(int a) { return a; }", ...main('one("x"); one("x");').split("\n").slice(0, -1))),
  of("two equal assignments", main('int c = "x"; int d = "x"; c + d;')),
  of("a strict assignment beside a deprecated one", lines("#pragma strict_types", "__deprecated__ int old() { return 1; }", "mixed m;", "int f() { int b = old(); int c = m; return b + c; }")),
  of("two octal numbers", main("int n = 019 + 08; n;")),
  of("a bad format beside a good one", main('string s = sprintf("%d", 1) + sprintf("%z", 2); s;')),
  of("one call of four without a function", main("int n = 1; string s = \"a\"; sizeof(s); n(); write(s); sizeof(s);")),
  of("one case twice", main("switch (random(3)) {", "case 1: return 1; case 1: return 2;", "}")),

  // Messages that name what they are about
  of("one local twice", main("int a = 1;", "int a = 2;", "a;")),
  of("one argument twice", lines("int f(int a, int a) { return a; }")),
  of("a case outside a switch", main("case 1: ;")),
  of("two defaults", main("switch (1) { default: break; default: break; }")),
  of("a break outside a loop", main("break;")),
  of("an enum that is not constant", lines("enum E { A = random(3), B }")),
  of("a soft cast that cannot be", lines("#pragma strict_types", "int f(int n) { return sizeof([string]n); }")),
  of("a string added to a number", main("int n = 1;", 'n += "more";', "n;")),
  of("a character that is too large", main('string s = "\\xfffffffffff"; s;')),
  of("a macro with too many arguments", lines("#define ADD(A, B) A + B", "int n = ADD(1, 2, 3);")),
  of("a macro with too few arguments", lines("#define ADD(A, B) A + B", "int n = ADD(1);")),
  of("a macro call that does not end", lines("#define ADD(A, B) A + B", "int n = ADD(1, 2;")),
  of("a bad argument on a line of its own", main("array a = Array.map(", '  "text",', "  1);", "a;")),
  of("a mistake inside a macro", lines("#define BROKEN(X) nosuchname(X)", ...main("int a = 1; BROKEN(a);", "BROKEN(a) + BROKEN(a);").split("\n").slice(0, -1))),
  of("a bad argument inside a macro", lines("int add(int a, int b) { return a + b; }", '#define JOIN(X) add(X, "b")', ...main("  int n = JOIN(1); n;").split("\n").slice(0, -1))),
  of("a comment that does not end", lines("int main() {", "  return 0;", "} /* never", "closed", "")),
  of("a comment that does not end after one that does", lines("/* fine */ int a; /* never", "int main() { return 0; }")),
  of("a string that does not end", main('string s = "open;', "s;")),
  of("a string that does not end, CRLF", main('string s = "open;', "s;").replaceAll("\n", "\r\n")),
  of("an unknown name in a CRLF file", main("nope();").replaceAll("\n", "\r\n")),
  of("sscanf without a format", main('int n; sscanf("12", "%!", n);')),
  of("sscanf with a format that does not end", main('int n; sscanf("12", "%[", n);')),
  of("sprintf without a format", main('string s = sprintf("%z", 1); s;')),

  // Unused and deprecated names
  of("unused names", lines("class A {", "  private int hidden;", "  private int other() { return 1; }", "}", "int main() {", "  int a, b; string c;", "  return 0;", "}")),
  of("unused names with letters beyond ASCII", lines("#charset utf-8", "int main() {", "  int räksmörgås;", "  return 0;", "}", "class A {", "  private int oanvänd;", "}")),
  of("an unknown name with letters beyond ASCII", lines("#charset utf-8", "int main() {", "  odefinierad_ö();", "  return 0;", "}")),
  of("deprecated names", lines(
    "__deprecated__ int old_fn() { return 1; }", "__deprecated__ int old_value = 1;", "//! @deprecated", "int documented_old() { return 1; }",
    "int f() { return old_fn() + documented_old() + old_value; }", "int g() { return documented_old(); }", "int h() { old_fn(); old_fn(); return old_value + old_value; }")),
  of("a deprecated member behind a call", lines("class K {", "  //! @deprecated", "  int km() { return 1; }", "}", "int f() { return K()->km(); }")),

  // Other files
  of("inheriting a file with an error", lines('inherit "broken_lib.pike";', "int main() { return 0; }"), { "broken_lib.pike": "int f() { return nope; }\n" }),
  of("inheriting two files, one with two errors", lines('inherit "good_lib.pike";', 'inherit "broken_lib.pike";', "int main() { return f(); }"),
    { "good_lib.pike": "int f() { return 1; }\n", "broken_lib.pike": "int g() { return nope; }\nint h() { return nada; }\n" }),
  of("using a module with an error", lines("int main() { return .Broken.f(); }"), { "Broken.pmod": "int f() { return nope; }\n" }),
  of("including a file with an error", lines('#include "broken.h"', "int main() { return f(); }"), { "broken.h": "int f() { return nope; }\n" }),
  of("inheriting two files of which none compiles", lines('inherit "stopped_lib.pike";', 'inherit "broken_lib.pike";', "int main() { return 0; }"),
    { "stopped_lib.pike": '#error "stop here"\n', "broken_lib.pike": "int f() { return nope; }\n" }),
  of("a header with an error, then inheriting a file with another", lines('#include "broken.h"', 'inherit "broken_lib.pike";', "int main() { return 0; }"),
    { "broken.h": "array x = ({ 1, 2 );\n", "broken_lib.pike": "int f() { return nope; }\n" }),
  ...IN_ANOTHER_FILE,
  of("inheriting from a class that is not there", lines("inherit Stdio.Nope.Foo;", "int main() { return 0; }")),
  of("inheriting a file that is not there", lines('inherit "nope.pike"; inherit "nada.pike";', "int main() { return 0; }")),
  of("inheriting an unknown name", lines("inherit Foo.Bar;", "inherit nope;", "import .Nada;")),
];

/**
 * A rename keeps the program doing what it did, or it is refused (#282, #244).
 *
 * Each case is a small program. `§` marks the name to rename; only the file it
 * is in is open. Pike runs `main.pike` before and after the edits, and Find
 * References at the same place must list exactly what was edited. A refused
 * rename must say why, in prepareRename too, and change nothing.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createTestServer, type TestServer } from "./helpers";
import { PIKE_BINARY, pikeAvailable } from "../helpers/pikeAvailable";

type Files = Record<string, string>;
interface Position { line: number; character: number }
interface Edit { range: { start: Position; end: Position }; newText: string }

const NEW_NAME = "zqRenamed";
const main = (body: string): string => `int main() { ${body} return 0; }\n`;

const SHAPES = `int count(array(mixed) xs) { return sizeof(xs); }
class Box { int width; void create(int w) { width = w; } int grow(int by) { return width += by; } }
`;

/** Programs that must run the same after the rename, with the number of places edited. */
const KEPT: Array<[name: string, places: number, files: Files]> = [
  ["a class with an inherit clause in the same file", 4, {
    "main.pike": `class §Base { int f() { return 1; } }\nclass Kid { inherit Base; }\n${main("Base b = Base(); write(\"%d\", Kid()->f() + b->f());")}` }],
  ["a class, from the inherit clause", 2, {
    "main.pike": `class Base { int f() { return 1; } }\nclass Kid { inherit §Base; }\n${main("write(\"%d\", Kid()->f());")}` }],
  ["a class named before ::", 4, {
    "main.pike": `class §A { int v() { return 1; } }\nclass B { int v() { return 2; } }\nclass C { inherit A; inherit B; int sum() { return A::v() + B::v() + A::v(); } }\n${main("write(\"%d\", C()->sum());")}` }],
  ["a class of another file, in a path over two lines", 3, {
    "Shapes.pmod": SHAPES.replace("class Box", "class §Box"),
    "main.pike": `class Big { inherit Shapes.\n  Box; }\n${main("Shapes.Box b = Big(3); write(\"%d\", b->grow(2));")}` }],
  ["a class that a class inherits through a named parent", 2, {
    "main.pike": `class Base { class §Frame { string f() { return "f"; } } }\nclass K { inherit Base : parent; class F { inherit parent::Frame; } string g() { return F()->f(); } }\n${main("write(K()->g());")}` }],
  ["the name of an inherit", 4, {
    "main.pike": `class Base { class Frame { string f() { return "f"; } } string s() { return "s"; } }\nclass K { inherit Base : §parent; class F { inherit parent::Frame; } string s() { return parent::s() + parent::s(); } }\n${main("write(K()->s() + K()->F()->f());")}` }],
  ["the name of an inherit, used in a file that inherits its file", 4, {
    "base.pike": "int rate() { return 4; }\nclass Part { int size = 7; }\n",
    "mid.pike": "inherit \"base.pike\" : §low;\n",
    "main.pike": `inherit "mid.pike";\nclass Whole { inherit low::Part; int ask() { return low::rate(); } }\n${main("write(\"%d%d%d\", low::rate(), Whole()->ask(), Whole()->size);")}` }],
  ["a variable of a header that a class includes in its body", 4, {
    "val.h": "int §val = 3;\n",
    "one.pike": "class One {\n#include \"val.h\"\n  int own() { return val; }\n}\n",
    "main.pike": `inherit "one.pike";\nclass Two { inherit One; int sum() { return val; } }\n${main("One one = One(); write(\"%d%d%d\", one->val, one->own(), Two()->sum());")}` }],
  ["a class whose inherit has the same name", 2, {
    "main.pike": `class §Logger { string a() { return "a"; } }\nclass X { inherit Logger : Logger; string b() { return Logger::a(); } }\n${main("write(X()->b());")}` }],
  ["a module function called through the module", 4, {
    "Shapes.pmod": SHAPES.replace("count", "§count"),
    "dot.pike": "int twice() { if (0) return 0; else return .Shapes.count(({ 1, 2 })); }\n",
    "imp.pike": "import Shapes;\nint own() { return count(({ 1 })); }\n",
    "main.pike": main("write(\"%d\", Shapes.count(({ 1, 2 })) + ((program)\"dot.pike\")()->twice() + ((program)\"imp.pike\")()->own());") }],
  ["a module function, from a use in another file", 2, {
    "Shapes.pmod": SHAPES, "main.pike": main("write(\"%d\", Shapes.§count(({ 1, 2 })));") }],
  ["a function that a library module also has", 2, {
    "Text.pmod": "string §capitalize(string s) { return String.capitalize(s); }\n", "main.pike": main("write(Text.capitalize(\"a\"));") }],
  ["a function that a subclass overrides", 4, {
    "main.pike": `class Base { string §label() { return "base"; } string show() { return label(); } }\nclass Mid { inherit Base; }\nclass Leaf { inherit Mid; string label() { return "leaf"; } }\n${main("write(Leaf()->show() + Leaf()->label());")}` }],
  ["a function that overrides, across files", 5, {
    "base.pike": "string label() { return \"base\"; }\nstring show() { return label(); }\n",
    "main.pike": `inherit "base.pike";\nstring §label() { return "own" + ::label(); }\n${main("write(show() + label());")}` }],
  ["a private function that overrides", 3, {
    "main.pike": `class A { string §p() { return "A"; } string q() { return p(); } }\nclass B { inherit A; private string p() { return "B"; } }\n${main("write(B()->q());")}` }],
  ["a private function, which nothing overrides", 2, {
    "main.pike": `class A { private string §p() { return "A"; } string q() { return p(); } }\nclass B { inherit A; string p() { return "B"; } }\n${main("write(B()->q() + B()->p());")}` }],
  ["a constant that a subclass overrides", 3, {
    "main.pike": `class A { constant §K = 1; int k() { return K; } }\nclass B { inherit A; constant K = 2; }\n${main("write(\"%d\", B()->k());")}` }],
  ["a class that a subclass replaces", 4, {
    "main.pike": `class A { class §X { string n() { return "AX"; } } string q() { return X()->n(); } }\nclass B { inherit A; class X { string n() { return "BX"; } } }\n${main("write(B()->q() + A()->X()->n());")}` }],
  ["variants of a function", 4, {
    "main.pike": `variant string §f(int x) { return "int"; }\nvariant string f(string x) { return "str"; }\n${main("write(f(1) + f(\"\"));")}` }],
  ["a function with a prototype", 3, {
    "main.pike": `string §f();\nstring h() { return f(); }\nstring f() { return "ff"; }\n${main("write(h());")}` }],
  ["a member of a class that is not the first in the file", 2, {
    "main.pike": `class First { int other; }\nclass Dog { string §speak() { return "woof"; } }\n${main("Dog d = Dog(); write(d->speak());")}` }],
  ["a member with the name of a key", 2, {
    "main.pike": `class A { string §f() { return "a"; } }\n${main("mapping m = ([ ]); /* a[\"f\"] */ write(\"%d\", m[\"f\"]); write(A()->f());")}` }],
  ["an argument of a macro", 2, {
    "main.pike": `#define TWICE(x) ((x) * 2)\nint §f = 3;\n${main("write(\"%d\", TWICE((1, f)));")}` }],
  ["a member used on locals that only their values describe", 4, {
    "Shapes.pmod": SHAPES.replace("grow", "§grow"),
    "main.pike": `int main() {\n  object b = Shapes.Box(3); mixed total = b->grow(1);\n  foreach (({ 1 }); int i; int by) { object c = b; total += c->grow(by); }\n  write("%d", total + ((object)b)->width + Shapes.Box(1)->grow(2));\n  return 0;\n}\n` }],
  ["a member used on a subclass", 2, {
    "main.pike": `class Base { string §info() { return "base"; } }\nclass Leaf { inherit Base; }\n${main("Leaf leaf = Leaf(); write(leaf->info());")}` }],
  ["a member next to one of the same name", 2, {
    "main.pike": `class Dog { string §speak() { return "woof"; } }\nclass Cat { string speak() { return "meow"; } }\n${main("Dog d = Dog(); Cat c = Cat(); write(d->speak() + c->speak());")}` }],
  ["a parameter next to the member it is assigned to", 2, {
    "main.pike": `class Dog { string name; void create(string §name) { this.name = name; } }\n${main("write(Dog(\"rex\")->name);")}` }],
  ["a member that a nested class gets from elsewhere (#244)", 1, {
    "base.pike": "class Base { int flags = 1; }\n",
    "main.pike": `inherit "base.pike";\nclass Outer {\n  int §flags = 2;\n  class Inner { inherit Base; int f() { return flags; } }\n}\n${main("write(\"%d\", Outer()->Inner()->f());")}` }],
  ["a local, whatever other files do with the name", 3, {
    "other.pike": "mixed ask(mixed x) { return x->tally; }\n",
    "main.pike": main("int §tally = 1; tally += 1; write(\"%d\", tally);").replace("tally += 1", "tally++") }],
  ["a private member, whatever other files do with the name", 2, {
    "other.pike": "mixed ask(mixed x) { return x->tally; }\n",
    "main.pike": `class A { private int §tally = 1; int get() { return tally; } }\n${main("write(\"%d\", A()->get());")}` }],
  ["a function of a header", 2, {
    "lib.h": "int helper() { return 7; }\n", "main.pike": `#include "lib.h"\n${main("write(\"%d\", §helper());")}` }],
  ["a getter and its setter, also in a subclass, from a use", 7, {
    "main.pike": `class A { int cents = 2; int \`size() { return cents; } void \`size=(int v) { cents = v; } }\nclass B { inherit A; int \`size() { return ::cents * 2; } }\n${main("A a = A(); a->size = a->size + 4; write(\"%d%d\", a->§size, B()->size);")}` }],
  ["a function with the name of a builtin", 3, {
    "base.pike": "string §reverse(string s) { return predef::reverse(s) + \"!\"; }\n",
    "main.pike": `inherit "base.pike";\nclass C { string f() { return reverse("b"); } }\n${main("write(reverse(\"ab\") + C()->f());")}` }],
  ["a variable whose initial value is an outer one of that name", 2, {
    "main.pike": `int x = 3;\n${main("int §x = x + 1; write(\"%d\", x);")}` }],
  ["a member with the name of a key of mappings", 2, {
    "main.pike": `class A { string §f() { return "a"; } }\nmixed g(mapping m) { return m["f"]; }\n${main("mapping m = ([ ]); write(\"%O%O\", m[\"f\"], g(m)); write(A()->f());")}` }],
  ["a member of the values of a mapping, by name and by index", 3, {
    "main.pike": `class Shape { int §side = 2; }\n${main("mapping(string:Shape) named = ([ \"a\": Shape() ]); write(\"%d%d\", named->a->side, named[\"a\"]->side);")}` }],
  ["a member of what a typedef contains", 3, {
    "main.pike": `class Point { int §x = 1; }\ntypedef array(Point) Spots;\ntypedef mapping(string:Point) Table;\n${main("Spots list = ({ Point() }); Table table = ([ \"a\": Point() ]); write(\"%d%d\", list[0]->x, table->a->x);")}` }],
  ["a member of a class that a subclass replaces", 4, {
    "main.pike": `class Base { class Row { int §width = 1; } int measure() { return Row()->width; } }\nclass Wide { inherit Base; class Row { int width = 5; } }\n${main("write(\"%d%d\", Base()->measure(), Wide()->measure() + Wide()->Row()->width);")}` }],
  ["a private variable of a header", 3, {
    "priv.h": "private int §hidden = 3;\nprivate int seen() { return hidden; }\n",
    "main.pike": `#include "priv.h"\n${main("write(\"%d%d\", hidden, seen());")}` }],
  ["a parameter next to a macro of a header that reads another of that name", 2, {
    "log.h": "#define REPORT(msg) write(\"%s %d\", msg, id)\n",
    "main.pike": `#include "log.h"\nvoid handle(int id) { REPORT("got"); }\nvoid other(int §id) { write("%d", id); }\n${main("handle(7); other(8);")}` }],
  ["a member whose name has letters beyond ASCII", 3, {
    "main.pike": `#charset utf-8\nclass Maß { int §größe = 3; int groß = 4; }\n${main("Maß m = Maß(); write(\"%d%d\", Maß()->größe, m->größe);")}` }],
  ["a member, not a prefix that the class looks for", 2, {
    "main.pike": `class Tags { string §plain() { return "p"; } string tag_a() { return "a"; }\n  int found() { return sizeof(glob("tag_*", indices(this_object()))); } }\n${main("write(\"%d%s\", Tags()->found(), Tags()->plain());")}` }],
  ["a variable, spelled like a member that a macro names far after its arrow", 3, {
    "main.pike": `class Box { int age = 7; }\nint §age = 4;\n#define SPACES(o) o->${" ".repeat(600)}age\n#define LINES(o) o-> \\\n  age\n#define COMMENTS(o) o /* a */ -> /* b */ \\\n /* c */ age\n#define OWN(n) (n + /* no arrow -> */ age)\n${main("Box b = Box(); write(\"%d%d%d%d%d\", SPACES(b), LINES(b), COMMENTS(b), OWN(1), age);")}` }],
];

/** Renames that would leave a use behind, or might. */
const REFUSED: Array<[name: string, reason: RegExp, files: Files]> = [
  ["a constructor", /Pike itself calls "create"/, {
    "main.pike": `class A { int n; void §create(int x) { n = x; } }\n${main("write(\"%d\", A(3)->n);")}` }],
  ["main", /Pike itself calls "main"/, { "main.pike": "int §main() { return 0; }\n" }],
  ["a member that overrides a library's", /"read" overrides the one in .*Stdio\.pmod/, {
    "main.pike": `class F { inherit Stdio.File; string §read(int|void n) { return "x"; } }\n${main("write(F()->read());")}` }],
  ["a member of an unknown receiver", /main\.pike:2:\d+ may name this "speak" too: the type/, {
    "main.pike": `class Dog { string §speak() { return "woof"; } }\nstring ask(mixed pet) { return pet->speak(); }\n${main("write(ask(Dog()));")}` }],
  ["a member that only a subclass has, used on the base class", /main\.pike:4:\d+ may name this "only" too/, {
    "main.pike": `class Base { }\nclass Kid { inherit Base; string §only() { return "only"; } }\nBase make() { return Kid(); }\nstring ask() { return make()->only(); }\n${main("write(ask());")}` }],
  ["a member of one of two classes a value can have", /it can also reach a member of another class/, {
    "main.pike": `class Dog { string §speak() { return "woof"; } }\nclass Cat { string speak() { return "meow"; } }\nstring ask(Dog|Cat pet) { return pet->speak(); }\n${main("write(ask(Dog()) + ask(Cat()));")}` }],
  ["a member of a local that gets another value", /type of what/, {
    "main.pike": `class A { string f() { return "a"; } }\nclass B { string §g() { return "b"; } }\n${main("object d = A(); write(d->f()); d = B(); write(d->g());")}` }],
  ["a member of a local that a list assigns", /type of what/, {
    "main.pike": `class A { string f() { return "a"; } }\nclass B { string §f() { return "b"; } }\n${main("object d = A(); int i; write(d->f()); [i, d] = ({ 1, B() }); write(d->f());")}` }],
  ["a member of a local that a loop assigns", /type of what/, {
    "main.pike": `class A { string f() { return "a"; } }\nclass B { string §f() { return "b"; } }\n${main("object d = A(); foreach (({ B() }), d) write(d->f());")}` }],
  ["a member of the first value of a local", /type of what/, {
    "main.pike": `class A { string §f() { return "a"; } }\nclass B { string f() { return "b"; } }\n${main("object d = A(); if (1) d = B(); write(d->f());")}` }],
  ["a member of a variable that another place sets", /type of what/, {
    "main.pike": `class A { string f() { return "a"; } }\nclass B { string §f() { return "b"; } }\nclass H { object d = A(); string g() { return d->f(); } }\n${main("H h = H(); h->d = B(); write(h->g());")}` }],
  ["a member of one of two values, one of them unknown", /type of what/, {
    "main.pike": `class A { string f() { return "a"; } }\nclass B { string §f() { return "b"; } }\nmixed pick() { return B(); }\n${main("write((sizeof(({})) ? A() : pick())->f());")}` }],
  ["a function that another header uses without including it", /second\.h:1:\d+ .* the file that includes/, {
    "first.h": "int §f() { return 4; }\n", "second.h": "int g() { return f(); }\n",
    "main.pike": `#include "first.h"\n#include "second.h"\n${main("write(\"%d\", g());")}` }],
  ["a member named in a string", /main\.pike:2:\d+ .* in a string/, {
    "main.pike": `class A { string §f() { return "a"; } }\n${main("mapping m = ([ \"f\": 1 ]); A a = A(); write(\"%d\", m[\"f\"]); write(a[\"f\"]());")}` }],
  ["a member that a macro uses", /a macro/, {
    "main.pike": `#define DOUBLE (value * 2)\nclass A { int §value = 2; int d() { return DOUBLE; } }\n${main("write(\"%d\", A()->d());")}` }],
  ["a member named in the call of a macro", /main\.pike:3:\d+ .*a macro/, {
    "main.pike": `#define GET(o, n) ((o)->n)\nclass A { int §v = 3; }\n${main("A a = A(); write(\"%d\", GET(a, v));")}` }],
  ["a name that a macro turns into a string", /main\.pike:3:\d+ .*a macro/, {
    "main.pike": `#define S(x) #x\nint §f = 3;\n${main("write(\"%s%d\", S(f), f);")}` }],
  ["a name that a macro makes another name of", /main\.pike:4:\d+ .*a macro/, {
    "main.pike": `#define G(n) get_ ## n()\nint get_a() { return 1; }\nint §a = 3;\n${main("write(\"%d%d\", G(a), a);")}` }],
  ["a macro used as a member", /a macro/, {
    "main.pike": `#define §VAL real\nclass A { int real = 3; }\n${main("A a = A(); write(\"%d\", a->VAL);")}` }],
  ["a function in code the parser cannot read", /main\.pike:3:\d+ .* could not be read/, {
    "main.pike": `int §tally() { return 1; }\n#if 0\n  )) = tally ( ((\n#endif\n${main("write(\"%d\", tally());")}` }],
  ["a module file", /"Shapes" is the name of a file/, {
    "Shapes.pmod": SHAPES, "main.pike": main("write(\"%d\", §Shapes.count(({ 1 })));") }],
  ["a member that map() is told the name of", /main\.pike:2:\d+ .* in a string/, {
    "main.pike": `class Item { int §cost() { return 3; } }\n${main("array items = ({ Item() }); write(\"%d\", map(items, \"cost\")[0]);")}` }],
  ["a member that map() in another file is told the name of", /sum\.pike:1:\d+ .* in a string/, {
    "sum.pike": "int total(array items) { return `+(@map(items, \"cost\")); }\n",
    "shop.pike": "class Item { int §cost() { return 3; } }\narray stock() { return ({ Item() }); }\n",
    "main.pike": main("write(\"%d\", ((program)\"sum.pike\")()->total(((program)\"shop.pike\")()->stock()));") }],
  ["a member that a function form of -> is told the name of", /main\.pike:2:\d+ .* in a string/, {
    "main.pike": `class Item { int §weight = 3; }\n${main("Item one = Item(); write(\"%d%d\", \`->(one, \"weight\"), has_index(one, \"weight\"));")}` }],
  ["a member named in a list of strings", /main\.pike:2:\d+ .* in a string/, {
    "main.pike": `class Item { int §cost = 3; }\n${main("Item i = Item(); foreach (({ \"cost\" }), string field) write(\"%d\", i[field]);")}` }],
  ["a function that a string of code calls", /main\.pike:2:\d+ .* in a string/, {
    "main.pike": `int §helper() { return 5; }\n${main("write(\"%d\", compile_string(\"inherit \\\"main.pike\\\"; int g() { return helper(); }\", \"x.pike\")()->g());").replace("inherit \\\\\\\"main.pike\\\\\\\"; int g() { return helper(); }", "int g() { return helper(); } int helper() { return 5; }")}` }],
  ["a function in a path given to resolv()", /main\.pike:1:\d+ .* in a string/, {
    "Shapes.pmod": "int §count() { return 4; }\n",
    "main.pike": main("write(\"%d\", master()->resolv(\"Shapes.count\")());") }],
  ["what foreach() calls on an iterator", /Pike itself calls "index"/, {
    "main.pike": `class Walker { int at = 2; int \`!() { return at <= 0; } int §index() { return at; } int value() { return at * 2; } int next() { return --at > 0; } void \`+=(int n) { at -= n; } }\nclass Down { Walker _get_iterator() { return Walker(); } }\n${main("foreach (Down(); int i; int v) write(\"%d:%d \", i, v);")}` }],
  ["what Standards.JSON.encode() calls", /Pike itself calls "encode_json"/, {
    "main.pike": `class Coin { string §encode_json() { return "7"; } }\n${main("write(Standards.JSON.encode(Coin()));")}` }],
  ["what a codec is asked", /Pike itself calls "nameof"/, {
    "main.pike": `class Stamp { }\nclass Codec { string §nameof(mixed x) { return x == Stamp ? "S" : UNDEFINED; } program programof(string s) { return Stamp; } }\n${main("write(\"%d\", decode_value(encode_value(Stamp, Codec()), Codec()) == Stamp);")}` }],
  ["what a compile handler is told", /Pike itself calls "compile_error"/, {
    "main.pike": `class Handler { int n; void §compile_error(string f, int l, string m) { n++; } void compile_warning(string f, int l, string m) { } }\n${main("Handler h = Handler(); catch { compile_string(\"int f( {\", \"x\", h); }; write(\"%d\", h->n > 0);")}` }],
  ["a member that the class finds by its prefix", /main\.pike:1:\d+ looks its members up by name, and "tag_a"/, {
    "main.pike": `class Tags { array found() { return map(glob("tag_*", sort(indices(this_object()))), lambda(string n) { return this_object()[n](); }); } }\nclass Mine { inherit Tags; string §tag_a() { return "a"; } string tag_b() { return "b"; } }\n${main("write(Mine()->found() * \"\");")}` }],
  ["a member that a subclass finds by its prefix", /main\.pike:2:\d+ looks its members up by name, and "tag_a"/, {
    "main.pike": `class Mine { string §tag_a() { return "a"; } }\nclass Tags { inherit Mine; string found() { string all = ""; foreach (indices(this), string n) if (has_prefix(n, "tag_")) all += this[n](); return all; } }\n${main("write(Tags()->found());")}` }],
  ["a member when the class calls any name it is given", /main\.pike:1:\d+ looks its members up by name/, {
    "main.pike": `class Page { string §start() { return "s"; } string show(string what) { return this[what](); } }\n${main("string s = \"st\" + \"art\"; write(Page()->show(s));")}` }],
  ["a local that a macro of a header reads", /log\.h:1:\d+ .* a macro/, {
    "log.h": "#define REPORT(msg) write(\"%s %d\", msg, id)\n",
    "main.pike": `#include "log.h"\nvoid handle(int §id) { REPORT("got"); }\n${main("handle(7);")}` }],
  ["a private member that a macro of a header reads", /log\.h:1:\d+ .* a macro/, {
    "log.h": "#define REPORT(msg) write(\"%s %d\", msg, id)\n",
    "main.pike": `#include "log.h"\nclass A { private int §id = 4; void f() { REPORT("got"); } }\n${main("A()->f();")}` }],
  ["a member below more inherits than are followed", /up to "C6" in .*main\.pike is too deep to follow/, {
    "main.pike": `class C0 { int deep() { return 1; } }\n${Array.from({ length: 70 }, (_, i) => `class C${i + 1} { inherit C${i}; }\n`).join("")}class Last { inherit C70; int §deep() { return ::deep() + 1; } }\n${main("write(\"%d\", Last()->deep());")}` }],
  ["a use of an unknown receiver", /What "speak" is a member of has a type that is not known\. Declaring the type/, {
    "main.pike": `class Dog { string speak() { return "woof"; } }\nstring ask(mixed pet) { return pet->§speak(); }\n${main("write(ask(Dog()));")}` }],
  ["a builtin", /"write" is a builtin of Pike/, { "main.pike": main("§write(\"x\");") }],
  ["a keyword", /"this" is a keyword of Pike/, { "main.pike": `class A { int v = 2; int f() { return §this->v; } }\n${main("write(\"%d\", A()->f());")}` }],
  ["a use of a class that an inherit names and nothing declares", /The workspace declares no "Nowhere"/, {
    "broken.pike": "inherit Nowhere;\nobject make() { return §Nowhere(); }\n", "main.pike": main("write(\"x\");") }],
  ["a name that nothing declares", /The workspace declares no "NOWHERE"/, { "main.pike": `#ifdef NOWHERE\n#endif\n#if constant(§NOWHERE)\n#endif\n${main("write(\"x\");")}` }],
  ["a member with doubts in many places, which are listed", new RegExp("main\\.pike:2:\\d+ .* not known\\. So may (?:main\\.pike:\\d+:\\d+(?:, )?){9} and 3 more\\. Declaring the type of that variable makes"), {
    "main.pike": `class Dog { string §speak() { return "w"; } }\n${Array.from({ length: 13 }, (_, i) => `string ask${i}(mixed pet) { return pet->speak(); }\n`).join("")}${main("write(ask1(Dog()));")}` }],
];

const scratch: string[] = [];
let workspace: { root: string; server: TestServer };

/** The files on disk, the one with the mark open, and where the mark is. */
async function start(files: Files): Promise<{ uri: string; position: Position; texts: Files }> {
  const root = mkdtempSync(join(tmpdir(), "pike-rename-keeps-"));
  scratch.push(root);
  const texts: Files = {};
  let marked = { uri: "", position: { line: 0, character: 0 } };
  for (const [file, text] of Object.entries(files)) {
    const at = text.indexOf("§");
    texts[file] = text.replace("§", "");
    if (at >= 0) {
      const before = text.slice(0, at).split("\n");
      marked = {
        uri: pathToFileURL(join(root, file)).href,
        position: { line: before.length - 1, character: before[before.length - 1].length },
      };
    }
  }
  writeAll(root, texts);
  workspace = { root, server: await createTestServer({ rootUri: pathToFileURL(root).href }) };
  const name = marked.uri.split("/").pop()!;
  workspace.server.openDoc(marked.uri, texts[name]);
  return { ...marked, texts };
}

function writeAll(root: string, texts: Files): void {
  for (const [file, text] of Object.entries(texts)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
}

function run(root: string): string {
  return execFileSync(PIKE_BINARY, [`-M${root}`, join(root, "main.pike")], { cwd: root, encoding: "utf8" });
}

function applied(text: string, edits: Edit[]): string {
  const lines = text.split("\n");
  const lastFirst = [...edits].sort((a, b) =>
    b.range.start.line - a.range.start.line || b.range.start.character - a.range.start.character);
  for (const { range: { start, end }, newText } of lastFirst) {
    const line = lines[start.line];
    lines[start.line] = line.slice(0, start.character) + newText + line.slice(end.character);
  }
  return lines.join("\n");
}

const place = (uri: string, { line, character }: Position): string => `${uri.split("/").pop()}:${line + 1}:${character + 1}`;

afterAll(() => { for (const root of scratch) rmSync(root, { recursive: true, force: true }); });

describe("a rename keeps the program working", () => {
  beforeAll(() => { expect(KEPT.length).toBeGreaterThan(0); });

  for (const [name, places, files] of KEPT) {
    test(name, async () => {
      const { uri, position, texts } = await start(files);
      const { root, server } = workspace;
      try {
        const textDocument = { uri };
        const before = pikeAvailable ? run(root) : "";
        if (pikeAvailable) expect(before).not.toBe("");
        const result = await server.client.sendRequest("textDocument/rename", {
          textDocument, position, newName: NEW_NAME,
        }) as { changes: Record<string, Edit[]> };
        const listed = await server.client.sendRequest("textDocument/references", {
          textDocument, position, context: { includeDeclaration: true },
        }) as Array<{ uri: string; range: Edit["range"] }>;
        const edited = Object.entries(result.changes).flatMap(([at, edits]) => edits.map(edit => place(at, edit.range.start)));
        expect(edited.sort()).toEqual(listed.map(location => place(location.uri, location.range.start)).sort());

        for (const [at, edits] of Object.entries(result.changes)) {
          const file = fileURLToPath(at).slice(root.length + 1);
          texts[file] = applied(texts[file], edits);
        }
        writeAll(root, texts);
        if (pikeAvailable) expect(run(root)).toBe(before);
        expect(edited).toHaveLength(places);
      } finally {
        await server.teardown();
      }
    });
  }
});

describe("a rename that could miss a use is refused", () => {
  for (const [name, reason, files] of REFUSED) {
    test(name, async () => {
      const { uri, position } = await start(files);
      const { root, server } = workspace;
      try {
        // Pike accepts the program: what is refused is the rename.
        if (pikeAvailable) run(root);
        const textDocument = { uri };
        const prepare = server.client.sendRequest("textDocument/prepareRename", { textDocument, position });
        const rename = server.client.sendRequest("textDocument/rename", { textDocument, position, newName: NEW_NAME });
        const said = (request: Promise<unknown>): Promise<string> =>
          request.then(answer => `not refused: ${JSON.stringify(answer)}`, (error: Error) => error.message);
        const [prepared, renamed] = await Promise.all([said(prepare), said(rename)]);
        expect(prepared).toMatch(reason);
        expect(renamed).toBe(prepared);
      } finally {
        await server.teardown();
      }
    });
  }
});

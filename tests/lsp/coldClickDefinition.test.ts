/**
 * The first Ctrl+click in a project, on names that live in other files.
 *
 * Each case starts a server, opens one file and clicks at once. Every fixture
 * was compiled, and where it prints something run, with Pike 8.0.1116; what a
 * click must not find is an error there (`Undefined identifier …`).
 */

import { describe, test, expect, beforeAll } from "bun:test";
import { clicksWhileIndexing, coldClick, writeProject } from "../helpers/definitionClicks";
import { pikeAvailable } from "../helpers/pikeAvailable";

describe("typed receivers", () => {
  let root: string;
  beforeAll(() => {
    root = writeProject({
      "lib.pike": [
        "class Conf { string host() { return \"h\"; } }",
        "class Request { Conf conf = Conf(); string url; array(Conf) all; Request next() { return this; } }",
        "typedef Request Req;",
        "Request make() { return Request(); }",
      ].join("\n"),
      "Mod.pmod/module.pmod": "class Type { int size() { return 1; } }\nprotected program Own;\n",
      "Mod.pmod/Own.pike": "int own() { return 2; }\n",
      "use.pike": [
        'inherit "lib.pike";',
        "int host;",
        "#define CURRENT make()",
        "void f(Request id, mapping m, object o, Mod.Type t, Req r) {",
        "  id->conf->host(); // chain",
        "  id->next()->url; // call",
        "  id->all[0]->host(); // index",
        "  ([object(Conf)]o)->host(); // cast",
        "  mixed made = make(); made->url; // initializer",
        "  (id || r)->url; // either",
        "  t->size(); // module type",
        "  r->url; // typedef",
        "  CURRENT->url; // macro",
        "  Mod.Own()->own(); // file beside module.pmod",
        "  foreach (({ id }), Request each) each->url; // loop",
        "  foreach (id->next()->all, mixed found) found->host(); // loop over a member",
        "  id->next()->all[0]->host(); // index of a member",
        "  mixed some = id->all[0]; some->host(); // initialized by index",
        "  m->host; // mapping",
        "  o->host(); // untyped",
        "}",
      ].join("\n"),
    });
  });

  const conf = 'lib.pike: class Conf { string host() { return "h"; } }';
  const request =
    "lib.pike: class Request { Conf conf = Conf(); string url; array(Conf) all; Request next() { return this; } }";
  test.each([
    ["// chain", "conf", request], ["// chain", "host", conf], ["// call", "url", request],
    ["// index", "host", conf], ["// cast", "host", conf], ["// initializer", "url", request],
    ["// either", "url", request], ["// module type", "size", "Mod.pmod/module.pmod: class Type { int size() { return 1; } }"],
    ["// typedef", "url", request], ["// macro", "url", request], ["// loop", "url", request],
    ["// loop over", "host", conf], ["// index of", "host", conf], ["// initialized by", "host", conf],
    ["// file beside", "Own", "Mod.pmod/Own.pike"], ["// file beside", "own", "Mod.pmod/Own.pike: int own() { return 2; }"],
    ["void f(", "Type", "Mod.pmod/module.pmod: class Type { int size() { return 1; } }"],
  ])("%s %s", async (marker, name, expected) => {
    expect(await coldClick(root, "use.pike", marker, name)).toBe(expected);
  });

  // `int host` in the same file has the name and is not what either means.
  test.each(["// mapping", "// untyped"])("%s answers nothing", async (marker) => {
    expect(await coldClick(root, "use.pike", marker, "host")).toBeNull();
  });
});

describe("headers and inherited files", () => {
  let root: string;
  beforeAll(() => {
    root = writeProject({
      "inner.h": "#define INNER 1\nconstant FROM_HEADER = 2;\n",
      "outer.h": '#include "inner.h"\n#define OUTER 3\n',
      "base.pike": '#include "outer.h"\nint own = OUTER;\n',
      "direct.pike": '#include "outer.h"\nint a = INNER + OUTER;\n',
      "kid.pike": 'inherit "base.pike";\nint c = FROM_HEADER;\nint d = OUTER;\n',
    });
  });

  test("a macro of a header included by the header", async () => {
    expect(await coldClick(root, "direct.pike", "int a", "INNER")).toBe("inner.h: #define INNER 1");
  });
  test("a constant the inherited file has from a header", async () => {
    expect(await coldClick(root, "kid.pike", "int c", "FROM_HEADER")).toBe("inner.h: constant FROM_HEADER = 2;");
  });
  // Pike: `Undefined identifier OUTER.`
  test("a macro of the inherited file's header is not inherited", async () => {
    expect(await coldClick(root, "kid.pike", "int d", "OUTER")).toBeNull();
  });
});

describe("a class inside a class", () => {
  // What Inner inherits hides Outer's own member; the fixture prints "1 3".
  const files = {
    "base.pike": "class Base { int flags = 1; }\n",
    "use.pike": [
      'inherit "base.pike";',
      "class Outer {",
      "  int flags = 2;",
      "  int other = 3;",
      "  class Inner { inherit Base; int f() { return flags; } int g() { return other; } }",
      "}",
      "int main() { object o = Outer()->Inner(); write(\"%d %d\\n\", o->f(), o->g()); return 0; }",
    ].join("\n"),
  };

  test("an inherited name hides the outer class's", async () => {
    expect(await coldClick(writeProject(files), "use.pike", "class Inner", "flags"))
      .toBe("base.pike: class Base { int flags = 1; }");
  });
  test("a name the inner class does not inherit is the outer class's", async () => {
    expect(await coldClick(writeProject(files), "use.pike", "class Inner", "other")).toBe("use.pike: int other = 3;");
  });
  // Roxen's `class Frame { inherit FrameIf; … content_type … }` inside a tag
  // that inherits a `content_type` of its own. Prints 1; the table knows what
  // Case inherits, and not what Frame gets through its base's base.
  test("a name inherited through another class hides what the outer class inherits", async () => {
    const root = writeProject({
      "M.pmod": "class Tag { int kind = 2; }\nclass Frame { int kind = 1; }\n",
      "use.pike": [
        "class Base { inherit M.Frame; }",
        "class Case {",
        "  inherit M.Tag;",
        "  class Inner { inherit Base; int f() { return kind; } }",
        "}",
        "int main() { write(\"%d\\n\", Case()->Inner()->f()); return 0; }",
      ].join("\n"),
    });
    const clicks = await clicksWhileIndexing(root, "use.pike", "class Inner", "kind");
    expect(clicks).toEqual(["M.pmod: class Frame { int kind = 1; }"]);
  });
});

// Pike 8.0.1116 compiles this and prints 1: `Var` is the module, whatever the
// inherited class inherits under that name.
test("the name of an inherit inside an inherited class is not a member", async () => {
  const root = writeProject({
    "Var.pmod/module.pmod": "class Var { int v = 1; }\nclass Choice { inherit Var; }\n",
    "use.pike": "class Inner {\n  inherit Var.Choice;\n  int get(Var.Var arg) { return arg->v; }\n}\n"
      + 'int main() { write("%d\\n", Inner()->get(Var.Var())); }\n',
  });
  const clicks = await clicksWhileIndexing(root, "use.pike", "int get", "Var");
  expect(clicks).toEqual(["Var.pmod/module.pmod"]);
});

// Pike 8.0.1116 compiles this and prints TT.
describe("members of a file's object", () => {
  let root: string;
  beforeAll(() => {
    root = writeProject({
      "part.pike": 'class Tag { string name() { return "T"; } }\nTag shared = Tag();\n',
      "lib.pike": [
        "int a;",
        "#define joined other",
        "Mod.Tag built() { return Mod.Tag(); }", // tree-sitter-pike before 1.5.1 read `Mod` and `.Tag`.
        '#include "part.pike"',
        "",
      ].join("\n"),
      "Mod.pmod/module.pmod": 'class Tag { string name() { return "T"; } }\n',
      "use.pike": [
        "int main() {",
        "  .lib typed = .lib();",
        "  string first = typed->shared->name();",
        '  write("%s\\n", first + typed->built()->name());',
        "}",
      ].join("\n"),
    });
  });
  test("an included file's variable is a member of the file that includes it", async () => {
    expect(await coldClick(root, "use.pike", "typed->shared", "shared")).toBe("part.pike: Tag shared = Tag();");
  });
  test("a function's qualified return type keeps its module", async () => {
    expect(await coldClick(root, "use.pike", "typed->built", "name"))
      .toBe('Mod.pmod/module.pmod: class Tag { string name() { return "T"; } }');
  });
});

describe("names declared inside an expression or a class head", () => {
  let root: string;
  beforeAll(() => {
    root = writeProject({
      "inline.pike": [
        "class Where(string column) { string q() { return column; } }",
        "int main() {",
        '  sscanf("7", "%d", int got);',
        "  got;",
        '  [string text, int number] = ({ "a", 1 });',
        "  number;",
        '  if (sscanf("7", "%d", int inner) == 1)',
        "    inner;",
        "  catch (map(({ 1 }), lambda(int arg) { return arg; }));",
        "  return 0;",
        "}",
        "int after() { return 1; }",
      ].join("\n"),
    });
  });

  test.each([
    ["class Where", "column", 1, "class Where(string column) { string q() { return column; } }"],
    ["  got;", "got", 0, 'sscanf("7", "%d", int got);'],
    ["  number;", "number", 0, '[string text, int number] = ({ "a", 1 });'],
    ["    inner;", "inner", 0, 'if (sscanf("7", "%d", int inner) == 1)'],
    ["lambda(int arg)", "arg", 1, "catch (map(({ 1 }), lambda(int arg) { return arg; }));"],
  ])("%s", async (marker, name, occurrence, expected) => {
    expect(await coldClick(root, "inline.pike", marker, name, occurrence)).toBe(`inline.pike: ${expected}`);
  });
});

describe("macro bodies", () => {
  let root: string;
  beforeAll(() => {
    root = writeProject({
      "Mod.pmod/module.pmod": "class Type { int size() { return 1; } }\n",
      "macros.pike": [
        "class Type { }",
        "int size;",
        "#define MAKE() Mod.Type()",
        "#define SIZE(x) x->size()",
        "#define FIELD(m, key) m->key",
        "#define OWN() this_object()->size",
        "int main() { return SIZE(MAKE()) + OWN() + FIELD(([]), x); }",
      ].join("\n"),
      "receivers.pike": [
        "class Type { }",
        "int size;",
        "#define INNER(x) x->size()",
        "#define OUTER(text, y) (sizeof(text) + INNER(y))",
        "#define KEY(m) m->size",
        "int use(Mod.Type known) {",
        "#define LOCAL() do { if (known) known->size(); } while (0)",
        "  LOCAL();",
        "  return OUTER(\"a,b\", known) + KEY(([ \"size\": 1 ]));",
        "}",
        "int main() { write(\"%d\\n\", use(Mod.Type())); return 0; }",
      ].join("\n"),
    });
  });

  test("a module's class, not this file's", async () => {
    expect(await coldClick(root, "macros.pike", "MAKE() Mod", "Type"))
      .toBe("Mod.pmod/module.pmod: class Type { int size() { return 1; } }");
  });
  test.each([
    ["define FIELD", "key", 1, "#define FIELD(m, key) m->key"], ["define OWN", "size", 0, "int size;"],
  ])("%s", async (marker, name, occurrence, expected) => {
    expect(await coldClick(root, "macros.pike", marker, name, occurrence)).toBe(`macros.pike: ${expected}`);
  });
  // The calls say what a parameter is, through other macros too.
  test.each(["define INNER", "define LOCAL"])("a member in %s, by the receiver's type", async (marker) => {
    expect(await coldClick(root, "receivers.pike", marker, "size"))
      .toBe("Mod.pmod/module.pmod: class Type { int size() { return 1; } }");
  });
  test("a key of a mapping passed to a macro answers nothing", async () => {
    expect(await coldClick(root, "receivers.pike", "define KEY", "size")).toBeNull();
  });
  test("a member of a macro argument is not this file's variable", async () => {
    expect(await coldClick(root, "macros.pike", "define SIZE", "size")).toBeNull();
  });
});

describe("the file itself, Pike's master and the module path", () => {
  let root: string;
  beforeAll(() => {
    root = writeProject({
      "plain.pike": [
        "import Standards.PKCS;",
        'string a = "x";',
        "private Thread.Fifo queue;", // tree-sitter-pike before 1.5.1 read `Thread` and `.Fifo`.
        "void put() { queue->write(1); }",
        "private mapping(string:int) counts = ([]);",
        "object self() { return this_object(); }",
        "class Inner { object self() { return this; } }",
        "class Outer { int val;",
        "  class Within { int val; object up() { return Outer::this; } object all() { return global::this; } }",
        "}",
        'void fail() { error("no"); }',
        "void paths() { master()->add_module_path(\".\"); }",
        "program key() { return RSA.parse_private_key; }",
        "void c_code() { destruct(this); map(({}), 0); }",
      ].join("\n"),
      "boss.pike": 'inherit "/master";\nstring where() { return trim_file_name("x"); }\n',
      "other.pike": "void destruct() { }\nint map;\n",
    });
  });

  test("this_object() outside every class is the whole file", async () => {
    expect(await coldClick(root, "plain.pike", "this_object", "this_object")).toBe("plain.pike");
  });
  test("this in a class is that class", async () => {
    expect(await coldClick(root, "plain.pike", "class Inner", "this"))
      .toBe("plain.pike: class Inner { object self() { return this; } }");
  });
  test("Outer::this is the surrounding class, global::this the file", async () => {
    expect(await coldClick(root, "plain.pike", "class Within", "this")).toBe("plain.pike: class Outer { int val;");
    expect(await coldClick(root, "plain.pike", "class Within", "this", 1)).toBe("plain.pike");
  });
  test.skipIf(!pikeAvailable).each([
    ["error(", "error", "/lib/master.pike: "], ["master()", "add_module_path", "/lib/master.pike: "],
    ["RSA", "RSA", "/PKCS.pmod/RSA.pmod"], ["queue", "Fifo", "/Thread.pmod: "],
    ["queue->write", "write", "/Thread.pmod: "], ["private Thread", "Thread", "/Thread.pmod"],
  ])("%s", async (marker, name, expected) => {
    expect(await coldClick(root, "plain.pike", marker, name)).toContain(expected);
  });
  test.skipIf(!pikeAvailable)("a member of the master a file inherits", async () => {
    expect(await coldClick(root, "boss.pike", "where", "trim_file_name")).toContain("/lib/master.pike: ");
  });
  // Both are C code, with a page (ADR 0064); other.pike's namesakes have nothing to do with them.
  test.each(["destruct", "map"])("%s is Pike's own", async (name) => {
    expect(await coldClick(root, "plain.pike", "c_code", name)).toEndWith(`/${name}.md`);
  });
});

describe("a typedef of a module file", () => {
  // Protocols.HTTP.Session.URL in Roxen's HTTPClient.pmod. 0.9.3 opened a use
  // of the name inside Session.pike, and a later build the file of the class
  // the typedef names first.
  const files = {
    "Web.pmod/module.pmod": "class Address { string host; }\n",
    "Web.pmod/Session.pike": [
      "typedef string|Web.Address|SessionAddress URL;",
      "class SessionAddress { inherit Web.Address; URL referer; }",
      "int get(URL url) { return stringp(url); }",
    ].join("\n"),
    "use.pike": 'int f(Web.Session.URL url) { return 1; }\nint main() { write("%d\\n", f("x")); return 0; }\n',
  };

  test("opens the typedef, not a use of it or the class it names", async () => {
    expect(await coldClick(writeProject(files), "use.pike", "int f(", "URL"))
      .toBe("Web.pmod/Session.pike: typedef string|Web.Address|SessionAddress URL;");
  });

  test.skipIf(!pikeAvailable)("opens the typedef of Pike's own Protocols.HTTP.Session", async () => {
    const root = writeProject({ "use.pike": "void f(Protocols.HTTP.Session.URL url) {}\n" });
    expect(await coldClick(root, "use.pike", "void f(", "URL"))
      .toEndWith("/Protocols.pmod/HTTP.pmod/Session.pike: typedef string|Standards.URI|SessionURL URL;");
  });
});

// Pike 8.0.1116 prints `inherited b`, `real`, `real` for main() below: an
// `alias::` is the inherit whatever else has the name, and a prototype in a
// later inherit does not hide the function an earlier one defines.
describe("inherits that share a name with something else", () => {
  let root: string;
  beforeAll(() => {
    root = writeProject({
      "real.pike": 'mixed query() { return "real"; }\n',
      "proto.pike": "mixed query();\n",
      "both.pike": 'inherit "real";\ninherit "proto";\n',
      "protos.h": "mixed query();\n",
      "header.pike": '#include "protos.h"\n',
      "mixed.pike": 'inherit "real";\ninherit "header";\nint main() { write("%s\\n", query()); }\n', // Prints `real`.
      "outer.pike": 'inherit "real";\nclass Inner { inherit "proto"; mixed ask() { return query(); } }\n',
      "use.pike": [
        'inherit "real";',
        'inherit "proto";',
        'class Doc(string text) { string show() { return "inherited " + text; } }',
        'class Other { inherit "real" : doc; mixed f() { return doc::query(); } }',
        "class Page {",
        "  inherit Doc : doc;",
        '  void create(string doc) { doc::create(doc); write(doc::show() + "\\n"); }',
        "}",
        "int main() {",
        '  Page("b");',
        '  write("%s\\n", query());',
        '  write("%s\\n", ((program) "both")()->query());',
        "}",
      ].join("\n"),
      "member.pike": 'class Both { inherit "both"; }\nmixed f(Both both) { return both->query(); }\n',
    });
  });

  test("alias:: is the inherit, not the parameter with its name", async () => {
    expect(await coldClick(root, "use.pike", "doc::create", "doc", 1)).toBe("use.pike: inherit Doc : doc;");
  });
  test("a bare call goes to the definition, not a later prototype", async () => {
    expect(await coldClick(root, "use.pike", 'write("%s\\n", query', "query"))
      .toBe('real.pike: mixed query() { return "real"; }');
  });
  test("a member call goes to the definition, not a later prototype", async () => {
    expect(await coldClick(root, "member.pike", "both->query", "query"))
      .toBe('real.pike: mixed query() { return "real"; }');
  });
  test("a prototype from an included header gives way too", async () => {
    expect(await coldClick(root, "mixed.pike", "int main", "query"))
      .toBe('real.pike: mixed query() { return "real"; }');
  });
  // Pike 8.0.1116 stops with `Calling undefined function.`
  test("a prototype a class inherits still hides the outer program's function", async () => {
    expect(await coldClick(root, "outer.pike", "ask()", "query")).toBe("proto.pike: mixed query();");
  });
});

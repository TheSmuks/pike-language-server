/**
 * Regression: Go to Definition on an inherit binds its name as Pike does.
 *
 * Goal: the first name of an inherit path is bound from the program's own
 * inherits and imports before the module path is asked, the last import wins,
 * `import "dir";` counts, a path in an `#include`d header counts where the
 * header is included, a file inside a module tree finds that tree, and a bare
 * name or `Klass::` after an inherit leads to the inherited class.
 *
 * Method: every candidate target returns its own token from `hello()`. Each
 * case runs the file with `pike -M <module root>`, reads the token Pike
 * prints, and expects Go to Definition to land on the candidate carrying that
 * token. Pike decides the expectation, never this file. The server sees one
 * open file and default settings, as in an editor.
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { createTestServer, type TestServer } from "./helpers";
import { pikeAvailable, PIKE_BINARY } from "../helpers/pikeAvailable";

interface Location { uri: string; range: { start: { line: number; character: number } } }

const hello = (token: string): string => `string hello() { return "${token}"; }\n`;
const klass = (name: string, token: string): string => `class ${name} { ${hello(token).trim()} }\n`;
const MAIN = `int main() { write(hello() + "\\n"); return 0; }\n`;

/** Every file of the workspace. A token names the file, and the line, that returns it. */
const FILES: Record<string, string> = {
  // Decoys on the module path (the workspace root) and beside the files.
  "Thing.pike": hello("root-thing"),
  "Path.pmod/Thing.pike": hello("root-path-thing"),
  "Some.pmod/Path.pmod/Thing.pike": hello("some-path-thing"),
  "Some.pmod/Path.pmod/module.pmod": `// Members of Some.Path.\n${klass("Klass", "some-path-klass")}`,
  "Some.pmod/Deep.pmod/More.pmod/Leaf.pike": hello("leaf"),
  "Some.pmod/Deep.pmod/More.pmod/Bag.pmod": `// A file module.\n${klass("Inner", "inner")}`,
  "DirLib.pmod/Base.pike": hello("dirlib-base"),
  "FileLib.pmod": `// A file module.\n${klass("Base", "filelib-base")}`,
  "Mod.pmod": `// A file module.\n${klass("Frame", "mod-frame")}`,
  "frames.pike": `// A program with a class.\n${klass("Frame", "frames-frame")}`,
  "lib/Thing.pike": hello("lib-thing"),
  "lib/LibMod.pmod": `// A file module.\n${klass("Klass", "lib-klass")}`,
  "nested/dir/up.pike": `import "../../lib";\ninherit Thing;\n${MAIN}`,
  "import_over_path.pike": `import Some.Path;\ninherit Thing;\n${MAIN}`,
  "dotted_over_path.pike": `import Some;\ninherit Path.Thing;\n${MAIN}`,
  "dotted_class.pike": `import Some;\ninherit Path.Klass;\n${MAIN}`,
  "dotted_directory.pike": `import Some.Deep;\ninherit More.Bag.Inner;\n${MAIN}`,
  "last_import_dir.pike": `import FileLib;\nimport DirLib;\ninherit Base;\n${MAIN}`,
  "last_import_file.pike": `import DirLib;\nimport FileLib;\ninherit Base;\n${MAIN}`,
  "list_directory.pike": `import Some.Deep.More;\ninherit Leaf;\n${MAIN}`,
  "string_import.pike": `import "lib";\ninherit Thing;\n${MAIN}`,
  "string_import_dotted.pike": `import "lib";\ninherit LibMod.Klass;\n${MAIN}`,
  "inherit_over_import.pike":
    `import Mod;\ninherit "frames.pike";\nclass K {\n  inherit Frame;\n}\nint main() { write(K()->hello() + "\\n"); return 0; }\n`,
  "bare_name.pike":
    `import Some.Path;\nclass Mine {\n  inherit Klass;\n  Klass other = Klass();\n}\n` +
    `int main() { write(Mine()->other->hello() + "\\n"); return 0; }\n`,
  // A module tree below the workspace root: only `-M sub/lib` reaches it.
  "sub/lib/Tree.pmod/Other.pmod": `// A file module.\n${klass("Widget", "tree-widget")}`,
  "sub/lib/Tree.pmod/Path.pmod/User.pike": `import Tree.Other;\ninherit Widget;\n`,
  // Headers with a path or a class of their own.
  "hdr/import.h": "#define X 1\nimport Some.Path;\n",
  "hdr/nested.h": `#include "import.h"\n`,
  "hdr/inherit.h": `inherit "../frames.pike";\n`,
  "hdr/klass.h": `// A header with a class.\n${klass("HeaderKlass", "header-klass")}`,
  "header_import.pike": `#include "hdr/import.h"\ninherit Thing;\n${MAIN}`,
  "header_nested.pike": `#include "hdr/nested.h"\ninherit Klass;\n${MAIN}`,
  "header_dotted.pike": `#include "hdr/import.h"\nBag.Inner obj = Bag.Inner();\nint main() { write(obj->hello() + "\\n"); return 0; }\n`,
  "Bag.pmod": klass("Inner", "root-bag-inner"),
  "Some.pmod/Path.pmod/Bag.pmod": `// A file module.\n${klass("Inner", "some-path-bag-inner")}`,
  "header_hidden.pike": `#include "hdr/import.h"\nimport DirLib;\ninherit Thing;\n${MAIN}`,
  "DirLib.pmod/Thing.pike": hello("dirlib-thing"),
  "header_hides.pike": `import DirLib;\n#include "hdr/import.h"\ninherit Thing;\n${MAIN}`,
  "header_inherit.pike": `import Mod;\n#include "hdr/inherit.h"\ninherit Frame;\n${MAIN}`,
  "header_klass.pike": `#include "hdr/klass.h"\ninherit HeaderKlass;\n${MAIN}`,
  // The order of the text decides, and an import stays in its own file.
  "import_below.pike": `inherit Thing;\nimport Some.Path;\n${MAIN}`,
  "importer.pike": "import Some.Path;\n",
  "import_elsewhere.pike": `inherit "importer.pike";\ninherit Thing;\n${MAIN}`,
  "import_inner.pike":
    `inherit "frames.pike";\nclass K {\n  import Mod;\n  inherit Frame;\n}\nint main() { write(K()->hello() + "\\n"); return 0; }\n`,
  "inherit_between.pike":
    `class Frame { ${hello("own-frame").trim()} }\nclass O {\n  inherit "frames.pike";\n  class I { inherit Frame; }\n}\n` +
    `int main() { write(O()->I()->hello() + "\\n"); return 0; }\n`,
  // A directory in one import, a class of that name in another.
  "BagA.pmod": `class Box { ${klass("Item", "baga-item").trim()} }\n`,
  "BagB.pmod/Box.pmod/Item.pike": hello("bagb-item"),
  "last_import_nested.pike": `import BagA;\nimport BagB;\ninherit Box.Item;\n${MAIN}`,
  "last_import_member.pike":
    `import FileLib;\nimport DirLib;\nclass Q {\n  inherit Base;\n  string q() { return ::hello(); }\n}\n` +
    `int main() { write(Q()->q() + "\\n"); return 0; }\n`,
  "last_import_object.pike":
    `import FileLib;\nimport DirLib;\nBase obj = Base();\nint main() { write(obj->hello() + "\\n"); return 0; }\n`,
  // The part before \`::\`, with another Klass on the module path.
  "Klass.pike": hello("root-klass"),
  "qualifier.pike": `inherit Some.Path.Klass;\nint main() { write(Klass::hello() + "\\n"); return 0; }\n`,
  // A string is the label as it stands, so only \`"lib"\` would take \`lib::\` from the first inherit.
  "labelled.pike": hello("labelled"),
  "lib.pike": hello("lib"),
  "string_label.pike": `inherit "labelled.pike" : lib;\ninherit "lib.pike";\nint main() { write(lib::hello() + "\\n"); return 0; }\n`,
  "string_label_short.pike": `inherit "labelled.pike" : lib;\ninherit "lib";\nint main() { write(lib::hello() + "\\n"); return 0; }\n`,
  "spaces.pike": `import Some . Path;\ninherit Klass;\n${MAIN}`,
  // Only a file called module.pmod has the files beside it as members.
  "Some.pmod/mymodule.pmod": klass("Unused", "unused"),
  "Some.pmod/Thing.pike": hello("some-thing"),
  "file_module.pike": `import Some.mymodule;\ninherit Thing;\n${MAIN}`,
  // Pike looks for a bare name on the module path, not beside the file.
  "nested/Thing.pike": hello("nested-thing"),
  "nested/beside.pike": `inherit Thing;\n${MAIN}`,
  "both/empty.txt": "",
  "both.pike": hello("both-file"),
  "directory_and_file.pike": `inherit "both";\n${MAIN}`,
  "Guarded.pmod/module.pmod": `protected ${klass("Hidden", "guarded-class")}`,
  "Guarded.pmod/Hidden.pike": hello("guarded-file"),
  "import_protected.pike": `import Guarded;\ninherit Hidden;\n${MAIN}`,
  "usage.pike": `import Some;\nimport Mod;\nPath.Thing thing;\nMod.Frame frame;\n`,
  "members.pike": `class Q {\n  inherit Some.Path.Thing;\n  string q() { return ::hello(); }\n}\n`,
  "Aliases.pmod": "// A file module.\nconstant Alias = Some.Path.Klass;\nint hidden;\n",
  "Alias.pike": hello("root-alias"),
  "constant.pike": `import Aliases;\ninherit Alias;\nint use() { return hidden; }\n`,
  "full_path.pike": `inherit Some.Path.Thing;\n${MAIN}`,
  // Names Pike rejects: they must not lead to the import that has them.
  "Offers.pmod": "// A file module.\nclass Low { int q; }\nint offered() { return 1; }\n",
  "below.pike": "inherit Low;\nimport Offers;\n",
  "offers_importer.pike": "import Offers;\n",
  "leak.pike": `inherit "offers_importer.pike";\nint z() { return offered(); }\n`,
  "scoped.pike": "import Offers;\nint z() { return ::offered(); }\n",
  // Directories imported by a string, with a module.pmod of their own.
  "quoted/module.pmod":
    `// Members of the directory.\n${klass("Y", "quoted-y")}${klass("Both", "quoted-both")}protected ${klass("Prot", "quoted-prot")}`,
  "quoted/Both.pike": hello("quoted-both-file"),
  "quoted/Prot.pike": hello("quoted-prot-file"),
  "Quoted.pmod/module.pmod": `// Members of the directory.\n${klass("Y", "quoted-pmod-y")}`,
  "beside/module.pmod": `// Members of the directory.\n${klass("Y", "beside-y")}`,
  "beside/main.pike": `import ".";\ninherit Y;\n${MAIN}`,
  "quoted_class.pike":
    `import "quoted";\ninherit Y;\nY val = Y();\nint main() { write(val->hello() + "\\n"); return hello() == ""; }\n`,
  "quoted_both.pike": `import "quoted";\ninherit Both;\n${MAIN}`,
  "quoted_protected.pike": `import "quoted";\ninherit Prot;\n${MAIN}`,
  "quoted_pmod.pike": `import "Quoted.pmod";\ninherit Y;\n${MAIN}`,
  "quoted_relative.pike": `import "./Quoted.pmod";\ninherit Y;\n${MAIN}`,
  // A renamed inherit declares its new name only.
  "renamed.pike": `import Mod;\ninherit Frame : f;\nFrame val = Frame();\nint main() { write(val->hello() + "\\n"); return 0; }\n`,
  "renamed_later.pike":
    `import Mod;\ninherit Frame : f;\nimport LaterMod;\nFrame val = Frame();\nint main() { write(val->hello() + "\\n"); return 0; }\n`,
  "LaterMod.pmod": `// A file module.\n${klass("Frame", "later-frame")}`,
  "later_import.pike":
    `import Mod;\ninherit Frame;\nFrame val = Frame();\nimport LaterMod;\nFrame last = Frame();\n` +
    `int main(int argc) { write((argc > 1 ? last : val)->hello() + "\\n"); return 0; }\n`,
  "later_import_only.pike":
    `import Mod;\nstring early() { return Frame()->hello(); }\nimport LaterMod;\nint main() { write(early() + "\\n"); return 0; }\n`,
  "later_import_macro.pike":
    `#define MAKE Frame()\nimport LaterMod;\nint main() { write(MAKE->hello() + "\\n"); return 0; }\n`,
  "later_import_macro_member.pike":
    `#define MAKE Path.Thing()\nimport Some;\nint main() { write(MAKE->hello() + "\\n"); return 0; }\n`,
  "later_import_header.pike":
    `import DirLib;\nstring early() { return Thing()->hello(); }\n#include "hdr/import.h"\nint main() { write(early() + "\\n"); return 0; }\n`,
  // `hello` stands at the same line and column in both files.
  "Twin.pmod": `// A file module.\nclass Twin {\n               ${hello("twin").trim()}\n}\n`,
  "twin.pike": `class Q {\n  inherit Twin.Twin;\n  string q() { return hello(); }\n}\nint main() { write(Q()->q() + "\\n"); return 0; }\n`,
  "stdlib_module.pike": "inherit Image.Dims;\n",
  // Classes of one name at several places of a file.
  "Nest.pmod":
    `// A file module.\nclass Z {\n  ${klass("Y", "nest-z-y")}}\nclass A {\n  ${klass("Y", "nest-a-y")}}\n`,
  "nested_class.pike": `inherit Nest.A.Y;\n${MAIN}`,
  "nested_relative.pike": `inherit .Nest.A.Y;\n${MAIN}`,
  "nested_in_class.pike": `class Q {\n  inherit Nest.A.Y;\n  string q() { return hello(); }\n}\nint main() { write(Q()->q() + "\\n"); return 0; }\n`,
  "Same.pmod": `${hello("same-file")}${klass("Same", "same-class")}`,
  "same_name.pike": `inherit Same;\n${MAIN}`,
  "same_name_relative.pike": `inherit .Same;\n${MAIN}`,
  "same_name_class.pike": `inherit Same.Same;\n${MAIN}`,
  "same_name_in_class.pike": `class Q {\n  inherit Same;\n  string q() { return hello(); }\n}\nint main() { write(Q()->q() + "\\n"); return 0; }\n`,
  "Dir.pmod/Leaf.pike": `${hello("leaf-file")}${klass("Leaf", "leaf-class")}`,
  "same_name_leaf.pike": `inherit Dir.Leaf;\n${MAIN}`,
  "same_name_alias.pike": `inherit Dir.Leaf : Leaf;\n${MAIN}`,
  // A path may go on in the next line.
  "split_inherit.pike": `inherit Nest.\n  A.\n  Y;\n${MAIN}`,
  "split_import.pike": `import Some.\n  Path;\ninherit Klass;\n${MAIN}`,
  "Outer.pmod/Middle.pmod/Deepest.pike": hello("deepest"),
  "outer_type.pike": "Outer.Middle.Deepest val;\n",
  "outer.pike": `import Outer.Middle;\ninherit Deepest;\n${MAIN}`,
  "tree_main.pike": `int main() { write(Tree.Path.User()->hello() + "\\n"); return 0; }\n`,
};

/** token → where its declaration is: the class line, or the top of a program file. */
const TOKEN_TARGETS: Record<string, [file: string, line: number]> = {
  "labelled": ["labelled.pike", 0],
  "lib": ["lib.pike", 0],
  "root-thing": ["Thing.pike", 0],
  "root-path-thing": ["Path.pmod/Thing.pike", 0],
  "some-path-thing": ["Some.pmod/Path.pmod/Thing.pike", 0],
  "some-path-klass": ["Some.pmod/Path.pmod/module.pmod", 1],
  "leaf": ["Some.pmod/Deep.pmod/More.pmod/Leaf.pike", 0],
  "inner": ["Some.pmod/Deep.pmod/More.pmod/Bag.pmod", 1],
  "dirlib-base": ["DirLib.pmod/Base.pike", 0],
  "filelib-base": ["FileLib.pmod", 1],
  "mod-frame": ["Mod.pmod", 1],
  "frames-frame": ["frames.pike", 1],
  "lib-thing": ["lib/Thing.pike", 0],
  "lib-klass": ["lib/LibMod.pmod", 1],
  "header-klass": ["hdr/klass.h", 1],
  "root-bag-inner": ["Bag.pmod", 0],
  "some-path-bag-inner": ["Some.pmod/Path.pmod/Bag.pmod", 1],
  "dirlib-thing": ["DirLib.pmod/Thing.pike", 0],
  "own-frame": ["inherit_between.pike", 0],
  "baga-item": ["BagA.pmod", 0],
  "bagb-item": ["BagB.pmod/Box.pmod/Item.pike", 0],
  "root-klass": ["Klass.pike", 0],
  "some-thing": ["Some.pmod/Thing.pike", 0],
  "nested-thing": ["nested/Thing.pike", 0],
  "both-file": ["both.pike", 0],
  "guarded-class": ["Guarded.pmod/module.pmod", 0],
  "guarded-file": ["Guarded.pmod/Hidden.pike", 0],
  "quoted-y": ["quoted/module.pmod", 1],
  "quoted-both": ["quoted/module.pmod", 2],
  "quoted-prot-file": ["quoted/Prot.pike", 0],
  "quoted-pmod-y": ["Quoted.pmod/module.pmod", 1],
  "beside-y": ["beside/module.pmod", 1],
  "later-frame": ["LaterMod.pmod", 1],
  "nest-a-y": ["Nest.pmod", 5],
  "same-file": ["Same.pmod", 0],
  "same-class": ["Same.pmod", 1],
  "leaf-file": ["Dir.pmod/Leaf.pike", 0],
  "tree-widget": ["sub/lib/Tree.pmod/Other.pmod", 1],
};

interface Case {
  title: string;
  /** The file opened and clicked in. */
  file: string;
  /** The click: the n-th occurrence (0-based) of `name` on `line`. */
  line: number; name: string; occurrence?: number;
  /** What Pike runs, and its `-M` directory, when the clicked file has no main(). */
  run?: string; modulePath?: string; args?: string[];
}

const CASES: Case[] = [
  { title: "an import hides a program on the module path", file: "import_over_path.pike", line: 1, name: "Thing" },
  { title: "an import hides a module on the module path", file: "dotted_over_path.pike", line: 1, name: "Thing" },
  { title: "a dotted path through an import lands on the class", file: "dotted_class.pike", line: 1, name: "Klass" },
  { title: "a dotted path through an imported directory", file: "dotted_directory.pike", line: 1, name: "Inner" },
  { title: "the last import wins: a directory module", file: "last_import_dir.pike", line: 2, name: "Base" },
  { title: "the last import wins: a file module", file: "last_import_file.pike", line: 2, name: "Base" },
  { title: 'import "dir" gives its program files', file: "string_import.pike", line: 1, name: "Thing" },
  { title: 'import "dir" gives its modules', file: "string_import_dotted.pike", line: 1, name: "Klass" },
  { title: 'import "../dir" resolves from the importing file', file: "nested/dir/up.pike", line: 1, name: "Thing" },
  { title: "an inherited class hides an imported one", file: "inherit_over_import.pike", line: 3, name: "Frame" },
  { title: "a bare type name after `inherit Klass;` is the class", file: "bare_name.pike", line: 3, name: "Klass" },
  { title: "a bare call after `inherit Klass;` is the class", file: "bare_name.pike", line: 3, name: "Klass", occurrence: 1 },
  {
    title: "a file inside a module tree below the root finds the tree",
    file: "sub/lib/Tree.pmod/Path.pmod/User.pike", line: 1, name: "Widget", run: "tree_main.pike", modulePath: "sub/lib",
  },
  { title: "an import in a header counts", file: "header_import.pike", line: 1, name: "Thing" },
  { title: "an import in a header counts for what comes through it", file: "header_import.pike", line: 2, name: "hello" },
  { title: "an import in a header of a header counts", file: "header_nested.pike", line: 1, name: "Klass" },
  { title: "an import in a header counts for a type", file: "header_dotted.pike", line: 1, name: "Inner" },
  { title: "an import in a header counts for a constructor", file: "header_dotted.pike", line: 1, name: "Inner", occurrence: 1 },
  { title: "an import in a header counts for a member", file: "header_dotted.pike", line: 2, name: "hello" },
  { title: "an import below the header hides the header's", file: "header_hidden.pike", line: 2, name: "Thing" },
  { title: "an import in a header hides the one above it", file: "header_hides.pike", line: 2, name: "Thing" },
  { title: "an inherit in a header hides an import", file: "header_inherit.pike", line: 2, name: "Frame" },
  { title: "a member of a class from a header", file: "header_klass.pike", line: 2, name: "hello" },
  { title: "an import below an inherit does not count", file: "import_below.pike", line: 0, name: "Thing" },
  { title: "an import of an inherited file does not count", file: "import_elsewhere.pike", line: 1, name: "Thing" },
  { title: "an import inside the class hides an inherit outside", file: "import_inner.pike", line: 3, name: "Frame" },
  { title: "an inherit around the class hides a class further out", file: "inherit_between.pike", line: 3, name: "Frame" },
  { title: "the last import wins: a class, then a directory", file: "last_import_nested.pike", line: 2, name: "Item" },
  { title: "the last import wins for a member after ::", file: "last_import_member.pike", line: 4, name: "hello" },
  { title: "the last import wins for a member of an object", file: "last_import_object.pike", line: 3, name: "hello" },
  { title: "`Klass::` is the class of the dotted inherit", file: "qualifier.pike", line: 1, name: "Klass" },
  { title: 'inherit "lib.pike" does not give the label lib', file: "string_label.pike", line: 2, name: "hello" },
  { title: 'inherit "lib" gives the label lib', file: "string_label_short.pike", line: 2, name: "hello" },
  { title: "a path may have spaces around its dots", file: "spaces.pike", line: 1, name: "Klass" },
  { title: "a file module has no files beside it as members", file: "file_module.pike", line: 1, name: "Thing" },
  { title: "the module path comes before the file's directory", file: "nested/beside.pike", line: 0, name: "Thing" },
  { title: "a string inherit names a file, not a directory", file: "directory_and_file.pike", line: 1, name: "hello" },
  { title: "an import does not give a protected class", file: "import_protected.pike", line: 1, name: "Hidden" },
  { title: 'import "dir" gives the classes of its module.pmod', file: "quoted_class.pike", line: 1, name: "Y" },
  { title: 'import "dir" gives a type of its module.pmod', file: "quoted_class.pike", line: 2, name: "Y" },
  { title: 'import "dir" gives a constructor of its module.pmod', file: "quoted_class.pike", line: 2, name: "Y", occurrence: 1 },
  { title: 'a member of a class import "dir" gives', file: "quoted_class.pike", line: 3, name: "hello" },
  { title: "a member inherited from a class import \"dir\" gives", file: "quoted_class.pike", line: 3, name: "hello", occurrence: 1 },
  { title: 'import "dir": a class of module.pmod hides a file', file: "quoted_both.pike", line: 1, name: "Both" },
  { title: 'import "dir": a protected class does not', file: "quoted_protected.pike", line: 1, name: "Prot" },
  { title: 'import "X.pmod" of a directory', file: "quoted_pmod.pike", line: 1, name: "Y" },
  { title: 'import "./X.pmod" of a directory', file: "quoted_relative.pike", line: 1, name: "Y" },
  { title: 'import "." gives the module.pmod beside the file', file: "beside/main.pike", line: 1, name: "Y" },
  { title: "a type after a renamed inherit is the class", file: "renamed.pike", line: 2, name: "Frame" },
  { title: "a constructor after a renamed inherit is the class", file: "renamed.pike", line: 2, name: "Frame", occurrence: 1 },
  { title: "a renamed inherit does not hide a later import", file: "renamed_later.pike", line: 3, name: "Frame" },
  { title: "a later import does not count for a type above it", file: "later_import.pike", line: 2, name: "Frame" },
  { title: "a later import counts for a type below it", file: "later_import.pike", line: 4, name: "Frame", args: ["last"] },
  { title: "a later import does not count above it, without an inherit", file: "later_import_only.pike", line: 1, name: "Frame" },
  { title: "an import below a #define counts in the macro", file: "later_import_macro.pike", line: 0, name: "Frame" },
  { title: "and for a module path in the macro", file: "later_import_macro_member.pike", line: 0, name: "Thing" },
  { title: "a header's import does not count above the #include", file: "later_import_header.pike", line: 1, name: "Thing" },
  { title: "a dotted path takes the class on the path", file: "nested_class.pike", line: 0, name: "Y" },
  { title: "a relative dotted path takes the class on the path", file: "nested_relative.pike", line: 0, name: "Y" },
  { title: "a member through the class on the path", file: "nested_class.pike", line: 1, name: "hello" },
  { title: "a member through the class on the path, inside a class", file: "nested_in_class.pike", line: 2, name: "hello" },
  { title: "a file module is not its class of the same name", file: "same_name.pike", line: 0, name: "Same" },
  { title: "a relative file module is not its class of the same name", file: "same_name_relative.pike", line: 0, name: "Same" },
  { title: "a class with the name of its file module", file: "same_name_class.pike", line: 0, name: "Same", occurrence: 1 },
  { title: "a member through a file module with such a class", file: "same_name.pike", line: 1, name: "hello" },
  { title: "the same inside a class", file: "same_name_in_class.pike", line: 2, name: "hello" },
  { title: "a program file is not its class of the same name", file: "same_name_leaf.pike", line: 0, name: "Leaf" },
  { title: "nor when the inherit is renamed to it", file: "same_name_alias.pike", line: 0, name: "Leaf" },
  { title: "a path that goes on in the next line", file: "split_inherit.pike", line: 2, name: "Y" },
];

/** Clicks go inside a name, not on its edge; a name of one letter has only that. */
const clickOffset = (name: string): number => name.length > 1 ? 1 : 0;

describe.skipIf(!pikeAvailable)("inherit names bound through inherits and imports", () => {
  let server: TestServer;
  let root: string;
  const uri = (file: string): string => pathToFileURL(join(root, file)).href;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "pike-inherit-binding-"));
    for (const [file, text] of Object.entries(FILES)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    }
    server = await createTestServer({ rootUri: pathToFileURL(root).href });
  });

  afterAll(async () => {
    await server.teardown();
    rmSync(root, { recursive: true, force: true });
  });

  /** The token Pike prints: the candidate the real compiler binds. */
  function pikeToken(c: Case): string {
    const args = ["-M", join(root, c.modulePath ?? "."), join(root, c.run ?? c.file), ...c.args ?? []];
    return execFileSync(PIKE_BINARY, args, { encoding: "utf8", timeout: 30_000 }).trim();
  }

  function column(c: Case): number {
    const text = FILES[c.file].split("\n")[c.line];
    let at = -1;
    for (let n = 0; n <= (c.occurrence ?? 0); n++) at = text.indexOf(c.name, at + 1);
    expect(at).toBeGreaterThanOrEqual(0);
    return at + clickOffset(c.name);
  }

  for (const c of CASES) {
    test(c.title, async () => {
      const token = pikeToken(c);
      const expected = TOKEN_TARGETS[token];
      expect(expected).toBeDefined();
      server.openDoc(uri(c.file), FILES[c.file]);
      const result = await server.client.sendRequest("textDocument/definition", {
        textDocument: { uri: uri(c.file) }, position: { line: c.line, character: column(c) },
      }) as Location | Location[] | null;
      const [target] = [result].flat();
      expect([target?.uri, target?.range.start.line]).toEqual([uri(expected[0]), expected[1]]);
    });
  }

  async function targetsOf(file: string, line: number, name: string): Promise<string[]> {
    server.openDoc(uri(file), FILES[file]);
    const character = FILES[file].split("\n")[line].indexOf(name) + clickOffset(name);
    const result = await server.client.sendRequest("textDocument/definition", {
      textDocument: { uri: uri(file) }, position: { line, character },
    }) as Location | Location[] | null;
    return result === null ? [] : [result].flat().map(target => target.uri);
  }

  // A module is an object Pike prints no source for; the expectation in the
  // tests below is the module's file or, without one, its directory's contents.
  test("an import of a directory module without module.pmod lists its files", async () => {
    expect(await targetsOf("list_directory.pike", 0, "More")).toEqual([
      uri("Some.pmod/Deep.pmod/More.pmod/Bag.pmod"), uri("Some.pmod/Deep.pmod/More.pmod/Leaf.pike"),
    ]);
  });

  test("a name inside an inherit path is that module, not the program at the end", async () => {
    expect(await targetsOf("full_path.pike", 0, "Path")).toEqual([uri("Some.pmod/Path.pmod/module.pmod")]);
  });

  test("a module in a path written over several lines is that module", async () => {
    expect(await targetsOf("split_import.pike", 0, "Some")).toEqual([
      uri("Some.pmod/Thing.pike"), uri("Some.pmod/mymodule.pmod"), uri("Some.pmod/Path.pmod/module.pmod"),
    ].sort());
    expect(await targetsOf("split_import.pike", 1, "Path")).toEqual([uri("Some.pmod/Path.pmod/module.pmod")]);
    expect(await targetsOf("spaces.pike", 0, "Some")).toEqual(await targetsOf("split_import.pike", 0, "Some"));
  });

  test('a string import opens the module.pmod of its directory', async () => {
    expect(await targetsOf("quoted_class.pike", 0, "quoted")).toEqual([uri("quoted/module.pmod")]);
  });

  test("a directory module that only holds another lists that one's files", async () => {
    expect(await targetsOf("outer.pike", 0, "Outer")).toEqual([uri("Outer.pmod/Middle.pmod/Deepest.pike")]);
    expect(await targetsOf("outer_type.pike", 0, "Outer")).toEqual([uri("Outer.pmod/Middle.pmod/Deepest.pike")]);
  });

  test("a module behind a module written in C opens where Pike has it", async () => {
    const script = "write(Program.defined(object_program(Image.Dims)))";
    const defined = execFileSync(PIKE_BINARY, ["-e", script], { encoding: "utf8", timeout: 30_000 });
    expect(await targetsOf("stdlib_module.pike", 0, "Dims")).toEqual([pathToFileURL(defined.replace(/:\d+$/, "")).href]);
  });

  test("a member written at the same place of its own file is not taken for the click", async () => {
    // Read first, so that the table of twin.pike has a copy of `hello`.
    expect(await targetsOf("Twin.pmod", 1, "Twin")).not.toEqual([]);
    expect(pikeToken({ title: "", file: "twin.pike", line: 2, name: "hello" })).toBe("twin");
    expect(await targetsOf("twin.pike", 2, "hello")).toEqual([uri("Twin.pmod")]);
  });

  test("the new name of a renamed inherit stays on the inherit", async () => {
    expect(await targetsOf("renamed.pike", 1, " f;")).toEqual([uri("renamed.pike")]);
  });

  const REJECTED = [
    { title: "an import below the inherit", file: "below.pike", line: 0, name: "Low" },
    { title: "an import of an inherited file", file: "leak.pike", line: 1, name: "offered" },
    { title: "an import, for a name after ::", file: "scoped.pike", line: 1, name: "offered" },
  ];
  for (const { title, file, line, name } of REJECTED) {
    test(`a name Pike rejects is not found through ${title}`, async () => {
      const compiled = spawnSync(PIKE_BINARY, ["-M", root, join(root, file)], { encoding: "utf8", timeout: 30_000 });
      expect(compiled.stderr).toContain(`${file}:${line + 1}:Undefined identifier`);
      expect(await targetsOf(file, line, name)).not.toContain(uri("Offers.pmod"));
    });
  }

  test("a module named after its import is the module, not the import line", async () => {
    expect(await targetsOf("usage.pike", 3, "Mod")).toEqual([uri("Mod.pmod")]);
  });

  test("an inherit of a constant opens the constant, and nothing else of its module", async () => {
    // Pike 8.0.1116 inherits Some.Path.Klass here, not the Alias.pike beside the file.
    expect(await targetsOf("constant.pike", 1, "Alias")).toEqual([uri("Aliases.pmod")]);
  });

  test("completion after :: offers what a dotted inherit brings in", async () => {
    // Its own server: once another test has indexed Thing.pike, the symbol
    // table has the members already and the path is not resolved here.
    const cold = await createTestServer({ rootUri: pathToFileURL(root).href });
    try {
      const file = "members.pike";
      cold.openDoc(uri(file), FILES[file]);
      const character = FILES[file].split("\n")[2].indexOf("::") + 2;
      const result = await cold.client.sendRequest("textDocument/completion", {
        textDocument: { uri: uri(file) }, position: { line: 2, character },
      }) as { items: { label: string }[] } | { label: string }[];
      const items = Array.isArray(result) ? result : result.items;
      expect(items.map(item => item.label)).toContain("hello");
    } finally {
      await cold.teardown();
    }
  });
});

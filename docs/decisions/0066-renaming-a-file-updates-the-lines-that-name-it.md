# ADR 0066: Renaming a file updates the lines that name it, or none of them

**Date**: 2026-12-25
**Status**: Accepted

---

## Context

A Pike file is named by its path (`inherit "dog.pike";`, `#include "defs.h"`, `(program)"dog.pike"`) and, on a module path, by its name (`import Shapes;`, `Shapes.count()`, `Dog()`, `.Near.Box b;`). After a rename in the editor every such line is wrong: each of them was run with Pike 8.0.1116 and 8.0.1956 before the rename, after it, and with the line changed. A rename of the name itself (F2) is refused since ADR 0049, with "Rename the file instead", and that left the lines as they were.

An editor asks before it renames a file: `workspace/willRenameFiles` (LSP 3.17). The edits of the answer are applied first, then the file is renamed. The rename waits for the answer, and the server cannot forbid it. "Clients might drop results if computing the edit took too long."

What others do:

- **rust-analyzer** answers only for renames within one directory, drops `mod.rs`, and runs its rename of the module with the new name. Where that fails, the answer is empty, without a word (`handle_will_rename_files`).
- **TypeScript** resolves every import again with the old path and rewrites those that led to the moved file (`getEditsForFileRename.ts`). The extension of VS Code asks the user first, after the rename. An import that resolved to nothing is left alone.
- **gopls** has no such answer: a package is renamed from the name in its files.
- **Pyright**'s open server registers no file operation (`languageServerBase.ts`).

## Decision

**All or nothing.** Each place that can name the file has one of three outcomes. It leads to the file, and is edited; it leads elsewhere, and is left; or nobody can tell, and then there are no edits at all. The server says in one message which place it was and what was not updated. A workspace of which half was updated would look done.

**The server follows names; it does not match them.** Names in code are found by the search that rename and references use (`occurrences.ts`), with the file as its target. Paths in strings go through the resolver that Go to Definition uses, and count when they lead to the renamed file. A string or comment that only contains the name is not edited.

**What a string means at run time is not known.** `({ "dog.pike" })`, `compile_file(dir + "/dog.pike")`, `resolv("Shapes")` and a path put together from pieces can each be the file. In code that is not `inherit`, a cast to `program`, `#include` or `#string`, a string that ends in the file's name is a reason to decline. So is a string with the name in a file that compiles or resolves strings.

**Plain renames only.** The file keeps its directory and its extension. Declined, when something names the file:

- several files at once, another directory, another extension;
- a module folder `Foo.pmod/`, and `module.pmod`, whose name is that of its folder;
- a new name that is no Pike identifier, or is a builtin, where code uses the name;
- a new name that is taken: by a file beside it with the same name before the extension, by a module on the path, Pike's own included, or by something nearer at a place that would get the name. `Gmp.pmod` in a workspace breaks Pike's own modules, so this holds also when no code names the file;
- a name that programs of two workspace folders take for two files (ADR 0062);
- a place in a file that is not the workspace's, or that the exclusion settings leave out.

When nothing names the file, there is nothing to update and nothing is said.

**Only for a client that asks.** The server offers `willRename` to a client that announces it. For that client the refusal of F2 on such a name says that the lines follow the file. Any other client gets the text and the capabilities it had.

**A limit on the time.** The rename waits, so the search stops after a fixed time and declines. The numbers are below.

**No Pike process.** Everything is read from the files, so `trust: "syntaxOnly"` changes nothing.

**After the rename** `didRenameFiles` is handled as before: the old file leaves the index, its diagnostics go, and what names the new one is read again. What "Check Workspace" listed for the old file goes with it and comes back with the next check, as after any change on disk (ADR 0065).

## Alternatives

- **Edit what is sure and list the rest.** The user would have to compare a message with a diff. The rename of a name refuses for the same reasons (ADR 0049).
- **Work out moves to another directory.** The file's own relative lines change too, and a module can stop being on the path. A step of its own.
- **Let F2 on the name rename the file** with a `RenameFile` in the edit, as rust-analyzer does. It needs another capability and the same search. It can be built on this.
- **Pike as the judge of the answer.** Compiling the edited workspace would find every mistake, take seconds and run code of the workspace. The sweep does that instead, offline.

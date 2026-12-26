# ADR 0066: Renaming a file updates the lines that name it, and names the places in doubt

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

**Edit what is sure, name what is in doubt, and say why when nothing is done.** Each place that can name the file leads to it, and is edited; or leads elsewhere, and is left; or nobody can tell. What the server cannot tell is never silent, and the message begins with what happened:

| Outcome | Edits | Message |
|---|---|---|
| Edited | every line | none |
| Flagged: some place is in doubt | the lines that are sure, if there are any | "Lines that may name dog.pike too were not updated.", the first place with the reason, up to nine more places with file and line, and a count of the rest |
| Declined: the new name, or the rename itself, is the problem | none | "The lines that name dog.pike were not updated." and the reason; "Renaming My.pmod can break programs." when nothing names the file |
| Nothing names the file | none | none |

The first version was all or nothing: one place in doubt, and no line was edited. The review of #403 showed what that costs. To be safe for `"dog"` in a variable, the server has to doubt the word `dog` in strings, and in Roxen 6.1 more than half of the renames then have a doubt (below). Refusing them all would make the feature say no most of the time, over lines that are mostly not about the file. The sure lines are right whatever the other place means, so they are edited. A problem with the new name still cancels everything: there, the edits themselves would lead to another file.

**The server follows names; it does not match them.** Names in code are found by the search that rename and references use (`occurrences.ts`), with the file as its target. A name that a local, a parameter, a member, an inherited name or another import takes is not the file's. Neither is that of a builtin: Pike reads `write` as its function, also beside a `write.pike`, and only `.write` or a path as the file. Which names are builtins comes from the index of Pike's own globals (`builtinNames.ts`).

**An `inherit` gives a label.** After `inherit Dog;` or `inherit "dog";` a program writes `Dog::f()` or `dog::f()`, also in what inherits it. These names are edited with the line. `inherit "dog.pike";` and `inherit "lib/dog";` give no such label, and the server believed that they do (`scopeQualifier.ts`). Of two inherits with one label Pike takes the last, so a new name that is the label of another inherit is declined where a program asks for one of the two.

**A path is what Pike reads, not how it is written.** `"d\157g.pike"`, `"do" "g.pike"` and `#"dog.pike"` are decoded (`stringLiterals.ts`) and resolved as Go to Definition does. One whose name stands in the text letter by letter is edited. One that leads to the file and is written in another way is flagged. A symbolic link has a name of its own: when the link is renamed, the lines with its name are edited; when the file behind it is renamed, a line that goes through the link is flagged.

**What a string means at run time is not known.** `({ "dog.pike" })`, `compile_file(dir + "/dog.pike")`, `load("dog")` with a cast in `load`, `Zoo["Dog"]`, `#define PARENT "dog"` and `do##g` in a macro can each be the file. A string is a doubt when

- it has the whole name with its extension, `dog.pike`; or
- it has the name without one, and something in the workspace makes programs of strings that are not written there (`(program)name`, `resolv(name)`, a macro with an `inherit`), or takes members of the module folder by a string; or
- it has the name as a word, and is part of what is compiled or resolved, `compile_string("Dog d;")`, or stands in a file that compiles strings. Code can name a module anywhere, as in `array(Dog) all;`, and the code can be in a variable.

The second rule asks the whole workspace, because the string and the cast can be in two files. A header needs its extension: nothing finds `defs.h` as `defs`.

**Some strings are certainly no path**, or every rename of `log.pike` would be a doubt:

- comments, and the text of `#error`, `#pragma` and the like;
- what is printed in the call itself: `write`, `werror`, `error`, `report_error` and its kind, unless the file declares such a function;
- of a name without extension, also what is only compared, looked up or searched for: `x == "log"`, `case "log":`, `m["log"]`, `has_value(a, "log")`. In a file that lists files (`get_dir`, `basename`, `glob`, `__FILE__`) or a folder that is indexed by strings, these are doubts too, since there the other side can be the file's name.

**Some names are not followed, and nothing is said of them.** Each of these breaks the program without a word. They are defects of the server, not limits of this decision, and `docs/plans/2026-12-24-production-backlog.md` keeps a program for each. Without the server's answer to a rename, as before this decision, the same programs break in the same way.

- *The program finds the file by a name that it makes or looks up while it runs:* `registry["dog"]`, filled from `get_dir()`; `compile(cpp(Stdio.read_file("plugins/" + n + ".pike")))`; one string with several names, `constant PLUGINS = "cow dog"`; `low_cast_to_program("dog")`; `master()->root_module["Dog"]`; a file that is read, or a process that is started, by such a name.
- *The module folder is a link to a folder outside the workspace.* `w/m.pmod` leads to `../real`, and `real/kid.pike` has `inherit "Dog.pike";`.
- *A macro joins three parts* (`D##X##gBig`), or two arguments that do not stand next to each other.
- *What looks printed is loaded:* `write("dog.pike")`, where the file inherits a `write` of the workspace that loads its argument. One that the file declares itself is seen.

And one that is said, but not well: from the eleventh doubtful place on the message only counts, so the line that breaks can be one of "and 2 more".

**An undeclared name in code is a doubt.** `#if constant(Shapes)` and a name that only a running program provides are spelled like the file, and nothing shows where they lead.

**Plain renames only.** Declined, when something names the file:

- several files at once, another directory, another extension. Before it says nothing about one of these, the server also looks whether the file would be found by a name that leads nowhere or elsewhere today, from its new place;
- a module folder `Foo.pmod/`, and `module.pmod`, whose name is that of its folder. A line inside the folder counts;
- a new name that is no Pike identifier, or is a builtin, where code uses the name;
- a new name such as `Cat.pike.pike` or `Cat.so.pike`: Pike takes `"Cat.pike"` for a file with that extension and does not add another. `Cat.x.pike` works and is edited;
- a new name that Pike cannot read in every line that names the file. A quote, a backslash or a line break breaks the path, and `>` the one in `<>`. Letters outside ASCII are found only after the right `#charset`, and in a cast only without it (both Pike versions);
- a new name that is in use: by a file beside it with the same name before the extension, by a module on the path, Pike's own included, by something nearer at a place that would get the name, or by a line that asks for it already and finds another file or none, `inherit "lynx"` and `resolv("Lynx")` included. `Gmp.pmod` in a workspace breaks Pike's own modules, and a `this.pike` on the module path every program that says `this`, so this holds also when nothing names the file;
- a name that programs of two workspace folders take for two files (ADR 0062);
- a place in a file that is not the workspace's, or that the exclusion settings leave out. The server knows those that are open; closed ones it never searches, by the user's wish.

**Only for a client that asks.** The server offers `willRename` to a client that announces it. For that client the refusal of F2 on such a name says that the lines follow the file. Any other client gets the text and the capabilities it had.

**15 seconds at most.** The rename waits, so the search then stops, and the server declines. For the limit to fire, the search gives way to other events between files and within a long line, and what it does per string and per file is bounded: in the first version one line of 800 KB held the server for more than a minute, and in the second a long run of white space after a string did, in any file. The limit could not fire. So every pattern that runs over the text of a file reads a character a fixed number of times, whatever the text. `tests/lsp/fileRenameWorstText.test.ts` gives each of them its worst 300 KB, asks for something else meanwhile, and sets off the limit itself; other tests stop the search at a chosen step of a long line. None depends on how fast the machine is. What remains is not the search's: the parser needs minutes for a file of many comments that nothing ends, and the resolver for one of thousands of imports, for any request. The slowest answer measured took 5.8 s (below), and a slower machine should still get its edits.

**No Pike process.** Everything is read from the files, so `trust: "syntaxOnly"` changes nothing.

**After the rename** `didRenameFiles` is handled as before: the old file leaves the index, its diagnostics go, and what names the new one is read again. One thing was missing: Pike's master lists a module folder once, so the worker knew the old module and not the new one until it was restarted, and an edited line was "undefined". The worker now lists the folders again when a file has appeared or gone, and open files that name the module in code are compiled again. What "Check Workspace" listed for the old file goes with it and comes back with the next check, as after any change on disk (ADR 0065).

## Measured

`bun run audit:file-rename` renames every file to a new name in its place and compares what the programs do. `bun run audit:file-rename-programs` does it for 162 small programs, each with one way to name a file or one new name that is in use, and an outcome that it must have. Pike 8.0.1116 and 8.0.1956.

| Workspace | Renames | Broken without the server | Broken without a word | Edited, flagged, declined, untouched |
|---|---|---|---|---|
| `corpus/files` | 87 | 13 | 0 | 11, 0, 2, 74 |
| `tests/fixtures/rename`, two folders among them | 118 | 68 | 0 | 55, 6, 7, 50 |
| `tests/fixtures/file-rename` | 29 | 18 | 0 | 15, 6, 1, 7 |
| `tests/fixtures/file-rename-programs` | 162 | 152 | 0 (first version: 83 of 147) | 50, 59, 45, 8 |

The flagged and declined ones can break programs all the same, since the editor renames the file; the user has been told. Each rename of the workspaces is asked in four states, with every file open, one open without a cache, one open with a cache, and none open, and the answers are the same.

**How often the message comes**, for a new name that nothing uses, every file renamed once:

| | Renames | Edits only | Edits and message | Message only | Nothing to say |
|---|---|---|---|---|---|
| Corpus, first version | 87 | 11 | 0 | 2 | 74 |
| Corpus | 87 | 11 | 0 | 2 | 74 |
| Roxen 6.1, first version | 463 | 53 | 0 | 111 | 299 |
| Roxen 6.1 | 463 | 35 | 76 | 194 | 158 |

In Roxen 58 % of the renames now come with a message, against 24 %. Where anything is at stake, 194 of 305 renames (64 %) still get a message and no edit; before it was 111 of 164 (68 %). Three of the 194 are declined (`module.pmod`); for the others the server found no line that is sure. Twice as many renames get edits, 111 against 53, because a doubt no longer cancels them. Roxen loads its modules by strings (`dump("base_server/x.pike")`, `(program)name`), so its short file names, `cache.pike`, `config.h`, are doubts wherever the word is a string. In 45 of these messages, drawn at random and read by hand, the first place named the file in 21. So about half of the messages on Roxen point at a line that is about something else. In a workspace that loads nothing by a string, like the corpus, the word alone is never a doubt.

Time to the answer: the corpus 40 ms (median) and 96 ms at most. Roxen: 655 ms, 95 % within 1,018 ms, and 5.8 s at most, soon after the start of a server without a cache.

## Alternatives

- **All or nothing**, as the rename of a name does (ADR 0049). It was the first version. A half updated workspace looks done, which is why the message now names the places that are left. A rename of a name can be refused and nothing has happened; a file is renamed in any case, so refusing leaves the sure lines broken too.
- **Doubt only strings with the extension.** Few messages, and 9 of 9 programs with `load("dog")` broke without a word.
- **Follow the string through the program** to see whether it reaches a cast. It needs the values of variables across files, mappings and calls. It would take away most of the needless messages on Roxen, and could be built on this rule.
- **Work out moves to another directory.** The file's own relative lines change too, and a module can stop being on the path. A step of its own.
- **Let F2 on the name rename the file** with a `RenameFile` in the edit, as rust-analyzer does. It needs another capability and the same search. It can be built on this.
- **Pike as the judge of the answer.** Compiling the edited workspace would find every mistake, take seconds and run code of the workspace. The sweep does that instead, offline.

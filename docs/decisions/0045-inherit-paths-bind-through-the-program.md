# ADR 0045: The names of an inherit path bind through the program before the module path

**Date**: 2026-12-23
**Status**: Accepted
**Relates to**: ADR 0044 (Go to Definition binds names by Pike's rules)

---

## Context

Ctrl+click still failed on the most ordinary shape after ADR 0044:

```pike
#include "something.h"
import something.path;
inherit anything;      // from something.path
```

ADR 0044 gave bare names Pike's binding order. The path of an `inherit` did not use it. It asked the module path first, took the first import that had the name, and read an import only as the classes of one file. Paths written in an included header did not count at all.

574 small programs (31 layouts of includes, imports and inherits, 7 ways to use the inherited name) were run with Pike 8.0.1116 and clicked in the built server, each from an empty cache. Pike rejects 20 of them. Of the 1,499 clicks in the others, v0.10.0 answered 649 as Pike binds them. With the order fixed for the inherit path alone it was 1,271. With this decision it is 1,468, and the 31 left are the constant alias under Consequences.

What Pike does, each point checked by running it:

- For each scope from the inside out: the scope's own classes, what it inherits, what it imports. Then `add_constant()` globals and the module path.
- In one scope the last import wins, whether the name is a class in a module file, a program file or a directory.
- Only what stands above an `inherit` counts for it.
- For any other name, an import counts from where it stands and an inherit in the whole program. A name in a macro's body counts as written where the macro expands.
- A renamed inherit declares the new name for `::` only. After `import X; inherit Y : y;`, `Y` is still X's class and a bare `y` is undefined.
- `import "dir";` gives the members of `dir/module.pmod` and the files beside it. A class in module.pmod hides a file of the same name, unless it is protected.
- `inherit X;` is the whole module, also when X.pmod has a `class X`. That class is `X.X`.
- `#include` is text. A path in a header takes effect where the header is included, and resolves relative to the header.
- An import is lexical. A file that inherits the importing file does not get the imported names.
- `::name` never reaches an import.
- A bare module name is never looked up in the directory of the file.

## Decision

**One list of paths, one search.** `programPaths.ts` collects a file's inherits and imports in textual order, with headers expanded in place, once per query. Inherit paths, types, calls, `::` accesses and members of receivers all search that list (`searchPaths` in `workspaceResolution.ts`). `inheritPathBinding.ts` binds the first name of a path through it and follows the rest as members. The module path is asked only when that finds nothing.

**A module tree is a search path for its own files.** A file inside `X.pmod/…` also searches the directory that holds the outermost `.pmod`. Such a file only ever compiles with that directory on the module path, wherever the workspace root is.

**Every name of a path is a member of the one before it.** `followPath` in `nameBinding.ts` walks all paths, also those that start on the module path. No lookup searches a whole file for the last name: that took the first `Y` in the file for `X.A.Y`, and a class for the module of the same name.

**The file's own directory is searched last.** Pike does not search it. It stays as a fallback for a file opened without its project.

**A directory module without a `module.pmod` answers its files.** There is no file to open for `import Some.Dir;`, so the editor gets the list. Inside a path, each name opens its own module.

**A binding the table took from an inherited class is checked again on a click.** The table is built from the files read so far and can pick another file's class.

## Alternatives considered

- **Merge a header's inherits and imports into the symbol table**, as its functions and classes are. Everything that reads a table resolves paths relative to the table's own file, so each reader would need to know about the header. It would also depend on which file was indexed first, the kind of fault ADR 0044 removed.
- **Scan the workspace for module roots**, so that `src/main.pike` finds `lib/Some.pmod` without configuration. Not done: it costs a walk of the workspace, two roots can hold the same module, and Pike rejects the program without `-M lib` too. `pike.languageServer.modulePaths` and `PIKE_MODULE_PATH` name the root.
- **Keep the order and add a case per layout.** The earlier fixes did that. The next layout failed.
- **Accept an import below the inherit.** Pike reports an undefined name, or silently takes another module. The server now shows which.

## Consequences

- `inherit Alias;` where `Alias` is a constant or typedef opens the constant. Its value is not followed, so members that come through it have no answer.
- A program in the file's own directory no longer hides one of the same name on the module path.
- Completion inside a class still reads the table's copy of an inherited class when there is one. That copy follows the order of inherits and imports, but does not know files that only an import's directory holds. With `import First; import Some; class Q { inherit Thing; }`, a class `Thing` in First's module.pmod and a file Some.pmod/Thing.pike, Pike and Go to Definition take the file and completion offers the class's members.
- The index cache format is 9.
- Paths are collected again for every click. At first that made a sweep of 41 Roxen files 12–25% slower, because every header's URL was parsed again each time; `uriToPath` now remembers its answers. With that, 21,353 clicks take 23.1 s in all instead of 22.7 s, both with a median of 0.2 ms, and the slowest takes 522 ms instead of 567 ms (one run each, on a machine with other work).

## Evidence

- Roxen 6.1, every 11th file, `main` and this change compared with `tools/lsp-audit/cold-click-sweep.ts --every 11 --jobs 2`: of 21,353 clicks no answer was lost, 5 were gained and 1 moved, from the import line to the module.
- `tests/lsp/inheritImportBinding.test.ts`: Pike prints which candidate it binds, and the click must land there. `tests/lsp/pikeModulePathEnv.test.ts` compares the detected paths with Pike's own.

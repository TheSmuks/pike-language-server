# Changelog

All notable changes to the Pike Language Server project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html/).



## [Unreleased]

### Fixed

- **Go to Definition respects private and protected members** (#310). On `a->hid` and `this->hid` it no longer opens a private `hid` that Pike cannot reach. The bare name `hid` inside its class still opens the declaration.

## [0.11.1] — 2026-12-26

### Fixed

- **A workspace opened through a symbolic link is one workspace** (#407, ADR 0068). With `~/app` leading to `/data/app`, a rename left uses out without a message, and read files with unsaved changes from the disk. The editor sees its own paths in every answer. The index cache stays where it was. When the link leads elsewhere during the session, as `current` does after a new release, the server follows without a restart.
- **Files and folders that are linked into the workspace are searched.** A rename and Find References left out the uses in a linked module folder.
- **Rename keeps more programs working** (#394, #377, #264). Each of these changed or broke the program without a message.
  - A class that is inherited under another name, `constant Alias = Second; inherit Alias;` or a `typedef`: a method of `Second` is renamed in the class that inherits `Alias` too. Go to Definition and hover know its members there (#264).
  - A header that a macro names: `#define HEAD "names.h"`, then `#include HEAD`.
  - A member that one parent only announces, as a prototype or with `extern`, and another parent defines is one member.
  - A name that the class around the place inherits or imports hides what stands further out; an `import` inside a block counts.
  - A name in a macro is looked up at each use of the macro. When two uses mean two things, the rename is refused.
  - A getter that calls the inherited one, ``::`size()``, is renamed with it.
  - The rename is refused, with the place, when code finds the member by a string that goes through a function of yours (`pick(item, "cost")`), by `indices()` of another object, or by a name that is put together (`thing["get_" + key]`), and also when the new name is such a string.
- **A new name with letters outside ASCII is refused where Pike cannot read it** (#386). Without `#charset utf-8`, `länge` compiles and `größe` does not. The message names the file and the directive. So is a name that two files would read as two.
- **Renaming a file says more about the places it left alone** (#409). The message names up to a hundred places instead of ten and a count, and the log has every one. New among them: a file that is read or run by a name (`file_stat("plugins/" + n + ".pike")`), `low_cast_to_program("dog")`, `root_module["Dog"]`, a constant with several names (`"cow dog"`) that the file splits, and a macro that joins the name between two parts.
- **A file made during the session is found by the files that already named it** (#372), also with an editor that reports no file events, such as Neovim on Linux. `inherit "late.pike";` led nowhere for the rest of the session, and a rename left uses out.
- **Rename and Find References no longer miss uses while a file that was just opened is still being read.** The server reads what an opened file inherits in the background. A search at that moment could leave files out without a message, and a rename then changed the program. It now searches again, and refuses the rename if the files never settle.
- **Rename no longer edits a member that a macro names far after its arrow.** With more than 500 spaces between `->` and the name, or with a comment or the end of a line there, `o->age` counted as the variable `age`. A macro of 300 KB no longer holds a rename for a minute.
- **Rename no longer leaves uses out in a file with more than 500 `inherit` and `import` lines.** The limit of 0.11.0 counted the lines of all classes of a file together. It now counts those of one class, or of the file's top level, and a rename that would need a line after those is refused and names the file.

## [0.11.0] — 2026-12-26

### Added

- **Members of what a variable holds at that place** (#313, ADR 0067). Completion, hover and Go to Definition read the code before the cursor:
  - After `object o = Cat(); o = Dog();`, `o->` offers the members of `Dog` and no longer those of `Cat`. With `Animal o = Puppy();` the members of `Puppy` are there too. Only an assignment that every way to the cursor passes counts. Otherwise the answer is the one from before.
  - After `if (!mappingp(x)) return;`, in `if (objectp(x)) …` and behind `objectp(x) &&`, only the types that pass the check are left. The same for `stringp`, `intp`, `floatp`, `arrayp`, `multisetp`, `functionp`, `programp` and `callablep`.
  - After `args->` and in `args["`, completion offers the string keys that the function already uses on that mapping. Hover on such a key says how often, and links to the first use.
  - Completion also has these answers in a half-typed statement whose brackets the editor has closed, such as `return x ? f(o->)`, and in the head of a `for`, `foreach` or `switch`.
  - Local variables and parameters only. It needs no Pike process, so it works while the compiler is off. Rename and Find References still use declared types only.
- **Renaming a file updates the lines that name it** (ADR 0066): `inherit "dog.pike"`, `inherit Dog`, `import .Shapes`, `#include "defs.h"`, `Shapes.count()`, `Dog()`, `Shapes.Box b`, `(program)"dog.pike"`. It works for a rename in the same folder with the same extension, in VS Code from the Explorer and in every editor that asks before it renames. What a program puts together or loads by a string (`load("dog")`) is not guessed: the sure lines are updated, and a message names the other places. When the new name is taken or the file moves to another folder, nothing is updated and a message says why. Renaming the name itself (F2) now says that the lines follow the file. See [Renaming a file](docs/other-editors.md#renaming-a-file).
- **"Pike: Check Workspace" finds the problems of files that are not open** (ADR 0065). After a change to a base class, the Problems panel lists what broke in every folder of the workspace. The check compiles what is saved, in a process of its own, so hover and completion stay quick. It shows its progress and can be cancelled. What it listed is checked again whenever a Pike file is saved or changes on disk, and goes when it is fixed. The message says what was not checked, and why. In a workspace that is not trusted it looks at the syntax only. Other editors run `pike.checkWorkspace` with `workspace/executeCommand`: see [Commands](docs/other-editors.md#commands).
- **An editor can ask for the diagnostics of a file** (ADR 0065): `textDocument/diagnostic`, for open files. An unchanged file is answered with `unchanged`, and the server says when a change in another file calls for asking again. A file that is asked for is no longer pushed, so no problem is listed twice. Editors that do not ask, or cannot be told to ask again, get what they got before.
- **Go to Definition on what Pike implements in C** (#228, #323, ADR 0064). `_Stdio.Fd`, `Gmp.mpz`, `sizeof`, a method of an `Image.Image` or an operator such as `` predef::`-> `` opens a read-only page with the signature, the documentation and a link to the file and line in Pike's repository for the installed version. Where the exact line is not known, the page says so and links the file. It is a Markdown file in the cache directory, so every editor can open it, and it works with the compiler switched off.
- **A workspace can have several folders** (#291, ADR 0062). Definition, hover, completion and diagnostics find modules, inherited programs and headers of every folder, and workspace symbols, references, rename, call hierarchy and the reference lens search all of them. A folder that is added or removed counts at once, without a restart. When two folders have a module of the same name, a file means the one in its own folder, and a rename is refused where a program of the other folder would mean the other one. Up to 32 folders are searched. A relative path in `modulePaths`, `includePaths` or `programPaths` is looked for in each folder; before, the compiler never found it, and Go to Definition did only when the server was started in the folder.
- **Six commands in VS Code** (ADR 0063).
  - "Run File in Terminal" and "Send Selection to Hilfe" run Pike on your code. File names and code reach Pike as they are, never through a shell. They need a trusted workspace.
  - "Show Server Status" says which Pike is used and where it looks. "Copy Report for an Issue" copies the same without your name and paths.
  - "Restart Server" and "Clear Cache and Restart Server" also work when the server hangs. Only the cache of the open workspace is deleted.
- **Errors of a Pike task can be clicked**: the problem matcher `$pike` puts them into the Problems panel, and the task type `pike` runs a file with arguments.
- **A walkthrough in VS Code**: find or install Pike, open a sample, run it. The message that Pike is missing has the buttons "Set path" and "How to install".
- **Other editors can ask for the status and clear the cache**: `pike.serverStatus` and `pike.clearCache` with `workspace/executeCommand`. The message that Pike is missing opens [the guide](client/walkthrough/install-pike.md), or names its address. A client that shows the message itself sets `pikeNotFoundNotification`. See [Commands](docs/other-editors.md#commands).
- **`pike-language-server check`: the editor's diagnostics for a whole project, on the command line** (ADR 0060). As text, JSON or SARIF, with exit status 0, 1 or 2. What was not checked is listed with the reason, and a file on which Pike failed is never a success. Compiling runs code, so it needs `--trust`. [The guide](docs/check.md) has a pre-commit hook and a GitHub Actions workflow.
- **See what `#pragma strict_types` would report before adding it** (#292, ADR 0061). Set `pike.languageServer.strictTypesPreview` to `hint` or `warning`. What Pike would report more is shown on the right lines, each message beginning with "With strict_types:", beside the file's own problems, which do not change. When there is nothing more to report, the Source Action "Insert #pragma strict_types" adds the pragma. Off by default. When it is on, a file without the pragma is compiled twice.
- **The outline shows types.** Each symbol says its type, a function its return type and parameters, a class its constructor's, a constant its value.
- **Completion after `->` and `.` asks the compiler when the source does not give a type** (ADR 0051). `map(rows, parse)[0]->`, `(a + b)[0]->`, `table->key->`, and a variable or `foreach` value that holds one, offer the members Pike knows. The list waits for the compiler for half a second at most.
- **Hover shows the compiler's type where the source does not say one** (ADR 0051).
  - `mixed conf = make();` also says "Inferred from the initialiser: `Conf`". The same for a bare `object`, `array`, `mapping`, `multiset`, `function` or `program`. A declaration that says what the value is stays as it was.
  - An expression such as `map(rows, parse)[0]->name`, `(a + b)[0]` or `table["x"]` had no hover. Point at a member name, a bracket, an arrow or an operator to see the type up to there.
  - It waits half a second for the compiler at most. Not in Roxen modules, which stock Pike cannot compile, nor while the compiler is off.
- **Each kind of problem can be switched off, or given another severity** (#286, ADR 0054). The setting `pike.languageServer.diagnosticSeverity` maps a [code](docs/diagnostics/README.md) to `off`, `hint`, `information`, `warning` or `error`: `{ "unused-parameter": "off" }`. Other editors send the initialization option `diagnosticSeverity`, or a configuration change, which open files follow at once. A code that does not exist is named in the log.
- **A comment suppresses a problem in one place**: `// pike-lsp: ignore-next-line unused-local` for the next line, `// pike-lsp: ignore-file unused-parameter` for the file. Two quick fixes on every problem write it. A comment that suppresses nothing is faded.
- **Deprecated names look deprecated everywhere** (#286). A declaration with `__deprecated__`, or with `//! @deprecated` directly above it, is struck through in the outline, workspace symbols, completion and semantic highlighting, and so is each use of it, with its name in the message. Each name that Pike warns about is a warning ("Calling a deprecated value." names nothing), and one that only the documentation deprecates is a hint. Names from inherited, included and imported files and from Pike's library count too, and members of what a call returns. Editors that do not show tags get the older `deprecated` field.
- **Every diagnostic has a code that names the problem, with a link to a page about it** (#284, ADR 0052). `undefined-identifier`, `bad-argument-type` or `unused-local` is the same on every line and in every file, for the compiler's messages and the server's own. In VS Code, click the code in the Problems panel or the hover: [the page](docs/diagnostics/README.md) says what the message means, shows a program that causes it, and how to fix it.
  - The compiler's codes used to contain the line number (`P20006`). `P3001` is now `unused-local` or `unused-private`, `P3002` is `unused-parameter`, `P3003` is `unreachable-code` and `P3004` is `missing-return`.
- **Three checks for rename and Find References run in the test suite** (`bun run audit:rename`, `bun run audit:rename-used`, `bun run audit:references`). The first renames every declaration in `corpus/files` and lets Pike judge whether the programs still do the same. The second renames to names the program already uses. The third checks that references contain every use that Go to Definition resolves. What fails today is listed in `tools/lsp-audit/known-failures/`, and the lists may only get shorter.
- **Release files can be checked.** Each release from now on has a `SHA256SUMS` file, and a signed attestation for the VSIX, the standalone programs and the tarball that says which commit and workflow built it (`gh attestation verify <file> --repo TheSmuks/pike-language-server`).
- **An edit fuzzer checks that the server survives editing** (`bun run audit:edit-fuzz`). It edits Pike files at random, asks for things in between, and compares the answers with those of a fresh server. 24 fixed seeds run in the test suite.
- **Quick fixes for seven kinds of compiler message, up from one that worked** (#276, ADR 0048). Each fix is compiled with Pike before it is offered: the message must be gone and no new error may appear.
  - `Undefined identifier write_file.`: add the import that brings the name in, such as `import Stdio;`.
  - `Undefined identifier cuont.`: "Did you mean count?", from the names in scope, the built-in functions and Pike's modules.
  - `Index 'flaten' not present in module Array.`: "Did you mean flatten?"
  - `Too few arguments to add (got 1).`: insert a value of each missing type, to type over. Needs an editor with snippet edits, such as VS Code.
  - `Too many arguments to add (expected 2 arguments).`: remove the extra arguments, when they are literals or plain names.
  - `Keyword static is deprecated in favour of 'protected'.`, and `nomask` to `final`.

### Changed

- **The server needs less memory** (ADR 0059): 24 MB of heap instead of 30 after opening the files of the test corpus. The documentation of Pike's library is no longer a part of `server.mjs`. It is in the JSON files beside it, so keep them together when you copy the standalone server.

### Removed

- **Three settings that did nothing**: `worker.heartbeatIntervalMs`, `worker.watchdogTimeoutMs` and `hibernation.idleThresholdMs`. No release has started what they describe.

### Fixed

- **One file can no longer stop the server for all others** (ADR 0069).
  - An open `/*` above many comments, or a statement with thousands of chained calls, held every answer for up to 26 s. Such a text is now refused after 2 s of work at most. The file then says `file-not-parsed`, with the reason, and the other files keep their answers. No file of Pike's library or of Roxen 6.1 comes near the limits.
  - Some 2,500 `#define` lines in a row, or as many calls inside each other, broke the parser for every file until the server was restarted.
  - Rename is refused, with the name of the file, when a file that the server could not read has the name in it.
  - Completion in a statement with 2,000 chained calls took 1 s longer than the keystroke before it.
  - Completion below thousands of open brackets, and the outline and code actions of a file of 400 KB with an open comment, took up to twice as long as reading the file, or did not end.
  - A rename of a file says when a file that the server could not read may name it.
  - With 3,000 `import` lines in one file, Find References and Go to Definition held the server for up to 14 s. The first 500 `inherit` and `import` lines of a program are followed. The most in one file of Pike or Roxen is 224.
- **A file on which the Pike compiler failed no longer looks clean** (#349). The new notice `file-not-compiled` says that the compiler's messages are missing, and why. Unfinished code such as `class a h` crashes Pike: such a text is not compiled again until it changes (one that Pike had when something else killed it is), and after several crashes in a row the server asks again by itself when the pause of 30 s is over.
- **A file with thousands of compiler messages shows them.** The answer was longer than the server takes, so every message was lost and Pike was started again. Now the first 400 KB are shown, errors before warnings.
- **A Pike process that ignores SIGTERM is ended after 3 s** (#373). It outlived the server before.
- **Completion no longer waits 5 s for a module that hangs while Pike loads it** (#342), such as `Sql.pgsql_util`, in every request again. It waits for half a second and offers what it has. The module is asked for again when a file on disk changes.
- **Hover on a member of Pike's library shows the signature of its source.** `Stdio.File()->close` had `void close()` for `int close(void|string how)`, and `Standards.ASN1.Types.Integer(4)->value` was a `string`. The documentation below it is the same.
- **Completion in deeply nested brackets no longer blocks the server.** The time grew with the square of the depth.
- **A module that is created, renamed or deleted is known to open files at once.** Pike lists a module folder once, so a new `Shapes.pmod` stayed "Undefined identifier" in open files until the server was restarted, and a deleted one stayed defined.
- **A file called like a builtin of Pike does not take its name.** Beside a `write.pike` on the module path, `write("a")` is still Pike's function, and Go to Definition, references and rename took it for the file.
- **`dog::` is no longer taken for the program of `inherit "dog.pike"`.** Pike gives only `inherit "dog"` that label. Go to Definition, hover and rename could answer with the wrong one of two inherits.
- **Hover on what Pike implements in C describes that symbol.** `entry->time` of a `HTTPAccept.LogEntry` showed the global `time()`, and so did a bare `write` in a class that inherits `_Stdio.Fd`. `Gmp`, an operator of a C class and an undocumented member such as `image->blur` had no hover, or only the compiler's type.
- **A changed setting takes effect also when the server hangs.** The extension waited for the old server and never started a new one. It also took its own restart for a crash, and logged one.
- **A class that inherits itself no longer stops the server.** With `class Simple { inherit Lib.Simple; }` in `Lib.pmod`, or `class Item { inherit Item; }` over three files, the server could stop answering, take a whole core and ignore every signal but SIGKILL; `check` over Pike's `lib` never ended. Two classes of one file that inherit each other could leave the file without completion and navigation.
- **A mistake in your program no longer appears in the log as an error of the server** (#348). For an `inherit` of a program that does not exist, or a constant that cannot be computed, Pike printed a backtrace each time the file was compiled.
- **Roxen detection follows the folder on disk** (#321). A plain file beside a Roxen module gets the hover, completion and diagnostics of Roxen names when the module is added, and loses them when it is deleted, without a restart.
- **An unused variable with a value is a warning under `#pragma strict_types`** (#369), as it is for `pike -w`. While the file had an error, it was only faded.
- **Completion offers the modules of an imported folder** (#352): after `import Shapes;`, `Circle` for `Shapes.pmod/Circle.pike`, also when the folder has a `module.pmod`.
- **Hover describes an operator function** such as ``predef::`->`` or `` `+(a, b) `` (#323). Go to Definition still has no answer for one.
- **Hover shows the type of a variable declared in a `foreach`, a destructuring or an `sscanf`** (#340): `string s`, where it showed `s`.
- **Hover shows an initialiser as it is written** (#341). `mixed y = map(({ "a" }), f);` was cut at its first brace, and `string url = "http://…"` at the slashes. A value over several lines is still cut there, now with a `…`. The same for a macro.
- **The server no longer exits when the Pike worker dies with a request still in the pipe** (#381). The request gets an error, and the next one a fresh worker.
- **"Diagnostics are being updated…" no longer stays in place of the compiler's messages.** It did after two saves in a row, or a save together with a changed setting, when Pike was slow. A document now has one compile at a time. One that is closed and opened again no longer gets the messages of its earlier text.
- **Rename keeps programs working, or says why it cannot** (ADR 0049, #282, #244). It edits every use or nothing. On the test corpus, 88 of 957 renames broke or changed a program; now none does.
  - The class name in `inherit X;`, `inherit M.X;` and `X::f()` is renamed with the class, and a rename can start there.
  - `Module.name` and `.Module.name` in other files are renamed with the function. A function of your own called `capitalize` no longer takes `String.capitalize` with it.
  - A function, variable, constant or class that a subclass replaces is renamed together with its replacements.
  - A member of a nested class is renamed together with that of a class that replaces it in a subclass.
  - When a place may be a use and nothing settles it (`mixed x; x->name`, a macro, code that could not be read), the rename is refused. The message lists the places, up to ten, and says when declaring a variable's type makes the rename possible.
  - A name in a string is such a place when it can be the member: `x["name"]`, `map(items, "name")`, `compile_string("… name() …")`, a path given to `master()->resolv()`, or the name alone in a string of a file that uses the program. A string that reaches the member through other code is not seen (#377).
  - Headers are searched: those a file includes, and the files that include a header. Names used in a header's macro are renamed too.
  - The names of a header that a class includes in its body are members of that class, for Go to Definition and Find References too.
  - The name of an inherit (`inherit "base.pike" : low;`) is renamed in the files that inherit its file, and `low::rate()` there leads to `rate`.
  - `a->size` is a doubt when the declared type of `a` has no `size`: the object can be of a subclass that has it from another parent.
  - Names that Pike calls itself, such as `create`, `main` and `_iterator_next`, are refused, and so are members of a class that finds its own members by name (`indices(this)`), as Roxen modules do for `tag_…` and `simpletag_…`, and the names Roxen's loader registers with `add_constant()`, such as `report_debug`.
  - The answer is the same in a later session. With an index cache from an earlier session, a rename skipped files that were not open: 52 renames of a set of 61 test programs broke one only then.
  - **A new name that is already in use is refused** (#301), with the place: `"count" is already used at add.pike:2:29, and would come to mean this "n" there. Choose another name.` The program would compile and do something else. A name that the renamed code does not reach, such as a global that a function does not use, is accepted.
  - Names with letters beyond ASCII, such as `länge`, can be renamed, and used as a new name. A rename also starts with the caret right after the name, and at a getter (`` `size ``) or setter.
- **A long Find References or rename no longer holds up the server.** Other requests are answered while it runs, and a cancelled one stops. With all 463 files of Roxen 6.1 open the median answer takes 5 ms instead of 17 ms.
- **A file you opened while the workspace was being scanned keeps your unsaved text.** The scan put the text from disk in its place.
- **`array values = values(m);` uses the function `values`, not the new variable.** Go to Definition went to the variable, and the hint that the variable is unused was missing. Pike declares a variable after its value.
- **Headers count when they change on disk.** The server asked the editor to report changes to `.pike` and `.pmod` files only; now also `.h` and `.inc`.
- **Find References lists what Go to Definition resolves, from wherever it is asked** (#272, #252, #250). Uses of a class in files that import and inherit it, uses of an inherited function, and members used through a variable of another file's class were left out. A function of an included header was listed at a line of the including file. References and rename now give the same places. The places come in one order; it used to depend on which file was read first.
- **Go to Definition no longer guesses the member of an unknown receiver** (#283, #312). On `x->name`, where the type of `x` says nothing, it opened a `name` that the file happens to inherit, or a module file called `name`. For `misc->host` on a mapping that was the `host` of an unrelated class. On Roxen 6.1 this takes away 404 of 9,824 answers after `->`; of 60 of them read by hand, 50 were wrong.
  - **Declaring the type brings an answer back:** `Connection c` instead of `object c`.
  - Without that, a variable declared `object` or `mixed` now counts as what was assigned to it last above in the same function, or as what its documentation says (`@decl Connection c`). `object_program(x)` is the program of `x`. Hover, completion and references know the same.
- **Go to Definition on a declaration's own name lists its uses, and the editor highlights them, exactly as Find References does** (#283). Both left out uses, such as those in an `inherit` clause, and highlighted names that only looked alike.
- **Find References works on the names Roxen's loader gives a value in place** (#283), such as `add_constant("roxenp", lambda() …)`: the same list from a use and from the registration.
- **Settings work however your editor sends them** (#288, ADR 0058): in `initializationOptions`, pushed after a change, or when the server asks for them, which it now does. Of the 29 settings, 3 worked from `settings` in Neovim.
  - A misspelt name or a wrong value is written to the editor's log once, with what is accepted.
  - A change takes effect without a restart, also for `modulePaths` and the other paths.
  - `indexing.ignoreGlobs` also counts for the search that Find References and workspace symbols do in the default indexing mode.
  - `indexing.fullScanFileLimit`, `indexing.dependencyClosureDepth` and `indexing.dependencyClosureCount` can be set in VS Code.
- **Compiler messages no longer appear on text they are not about.** While a file compiled and you typed on, the answer about the older text was shown on the newer one until the next compile. An editor that supports it is also told which version of the file the messages are about.
- **A header changed outside the editor is noticed.** After a `git checkout` or an edit in another program, names from a `.h` or `.inc` file kept their old place, and hover showed an empty box (#285).
  - Files that include it through another header follow too, also when the header is edited in the editor (#251).
  - So do the files that include a header you had open and closed (#248), and those that named it before it existed (#247).
  - Renaming a header or a module folder in the editor is followed as renaming a `.pike` file was.
  - Neovim on Linux reports no changes on disk unless told to: see [Other editors](./docs/other-editors.md#files-changed-outside-neovim).
- **The server says that positions count UTF-16 code units** (#287, ADR 0057). They always did; an editor that offers other encodings had to assume it.
- **Editors get only what they said they support** (#287, ADR 0056). In Neovim without a snippet plugin, completion inserted text such as `write(${1:fmt}, ${2:args})`. It inserts the name now. An editor that shows no markdown gets plain text, one without a symbol tree gets a flat outline, and progress, refreshes, commit characters, preselection and newer symbol kinds go only to those that announced them. An editor that relied on more than it announces has to announce it.
- **A client that sends only `workspaceFolders` has a workspace.** The server read `rootUri` and `rootPath`, which LSP has deprecated, so such a client got no workspace symbols and no references outside its open files. The first folder is used now; more than one folder is still to come (#291).
- **What you ask for no longer waits behind queued compiles.** Requests to Pike were handed over all at once, in the order they came, so a hover waited for every compile before it and a cancelled request was compiled anyway.
  - Errors still appear while the pointer moves: what you point at holds diagnostics back for 50 ms at most, plus the compile that runs then. With compiles of 150 ms an error shows about 0.6 s after the edit, half a second of which is the pause after typing.
  - "Compilation timed out" now means that the file took 5 seconds to compile, not that it waited for others. Only that file is given up on.
  - The Pike process is still replaced after 100 requests, but no request gets lost with it: a hover or a completion could be empty for that reason.
- What an editor asks while the server is still starting gets its answer. With a slow start, folding failed
  with "Parser not initialized", and the outline, definition and references came back empty.
- **Hover, Go to Definition and signature help no longer compile a file to learn nothing** (#233, ADR 0051). The request that asked Pike for a variable's type answered `mixed` every time. A new one gives the type the compiler sees at a place, locals and parameters included.
- **A compiler message is marked on what it is about, not on the first word of the line** (#230). "Bad type in assignment." is on the assignment, "Bad argument 2 to f." on the second argument, "Wrong return type." on the returned value, a syntax error on the token Pike names, "Couldn't read include file" on the file name. An error at the end of the file is on the last token instead of on an empty line. Pike 8.0.1956 says only "syntax error", without the token; it is then marked where the server's own parser met the error. Two messages about two things on one line stand on one each. An error in the text of a macro is on the name of the macro, and a comment without an end is marked where it starts.
- **One mistake is one entry in the Problems panel** (ADR 0053). A call of an unknown function used to give "Undefined identifier foo." and "Calling a void expression." What the compiler adds about the same mistake is now related information of the first message, or more lines of it in an editor that does not show related information. Two mistakes stay two, also on one line: a message is joined to another only when it is certain that both are about the same one. "Opening '{' was here." links to the brace; the compiler names a wrong line.
- **When an inherited file does not compile, the message names it and links to its errors.** It used to say "Error finding program", "Compilation failed." and "Illegal program pointer."
- **An error in an included file says which types it is about.** "other.h:2: Bad type in assignment." came without the "Expected" and "Got" that Pike prints.
- **An unused name is marked once, on the name, and faded** (#286). The compiler's "Unused local variable x." used to stand at the start of the line and to replace the server's more precise message. "x is private but not used anywhere." stood on the closing brace of the class, beside a second message on the name. Both are now on the declared name.
- **Hover keeps showing your own doc comments while you edit and after you save.** The documentation of an open file disappeared from hover after its second change, and again when the editor reported a save, until the next save.
- **Members of a library object no longer go missing now and then** (#337). The server restarts its Pike process after 100 requests, and the restart threw away whatever Pike was still answering: completion after `Crypto.SHA1.` then offered 1 member of 16. The restart now waits until nothing is under way.
- **`worker.maxRequestsBeforeRestart` and `worker.maxActiveMinutes` set to `0` keep the Pike process running**, as the README says. `0` restarted it before every request.
- **A file with half of an emoji keeps its diagnostics.** An edit that cuts an emoji in two leaves half of it in the text. Pike could not read the request, so the file showed no compiler message until that half was gone.
- **Compiler messages arrive when they quote a name in another alphabet.** In a file with a `#charset` line, one message about a name such as `число` or `漢字` made all messages of the file disappear.
- **The "Add import" and wrong-argument-count quick fixes never appeared** (#276). They looked for messages Pike does not print.
- **Compiler messages no longer stay behind the text.** When a file changed while the compiler was still busy with an older version, the new version was never compiled, so messages about the old text stayed until the next edit.
- **Completion after `->` and `.` knows the types that Go to Definition and hover know** (#280, ADR 0047).
  - `mixed a = make();`, an element of an `array(Dog)`, a `foreach` value, `make()->pup()->` and `object g = Dog();` offer the members of `Dog`. They offered nothing.
  - `mixed f = Stdio.File();` offers the members of a file, not the functions of the module `Stdio`.
  - It works while a condition or a call is still open, as in `if (id->`.
  - A class that inherits `Stdio.File` or another library class also offers the members that come from C code.
  - `Nest.A.Y y; y->` offers the members of the `Y` in `A`, not of the first class called `Y` in the file (#270).
  - Library modules that are objects, such as `Crypto.SHA1`, offer their members from C code.
  - Macros and the names of inherits are no longer offered as members: Pike cannot reach them with `->`.
  - Measured over the accesses whose member Go to Definition finds: completion lacked it at 28 of 110 in the test corpus, now 0, and at 575 of 1,014 in a sample of Roxen 6.1, now 32. In 30 of those 32 the type of the receiver is not known, or its class does not declare the name, and Go to Definition answers with something else of that name (#312).
- **Importing a folder module without a `module.pmod` no longer logs an `EISDIR` error** each time completion runs in the file.
- **"Refactor…" offers Extract to variable, and "Source Action…" offers Organize imports** (#278). Code action kinds are hierarchical, and the server compared them as exact strings, so a request for `refactor` or `source` found nothing. The getter, setter and AutoDoc actions no longer appear in the quick fix and source menus.
- **"Extract to variable" no longer breaks the program** (#277). It worked on one line of text; it now works on the syntax tree, and every edit it offers on the test corpus compiles and leaves the program's output as it was.
  - It works in calls that span lines, in one-line functions, and in the body of an `if`, `else` or loop without braces, which gets them.
  - It is not offered where the expression would run at another time or another number of times: a loop condition or increment, the right side of `&&`, `||` or `?:`, inside `catch(…)` or a macro's argument, or behind a call that could change its value.
  - The variable gets the expression's declared type when it is known, else `mixed`, and a name that the file does not use yet.
- **What an edit makes a file inherit is known at once.** After typing `inherit Stdio.File;` into an open file, or typing before the server had read a file just opened, names such as `::close` had no colour, and completion could lack inherited names, until the file was closed and opened again.
- **A burst of edits in a large file no longer blocks the server.** It parsed the file once for each edit, 160 ms for the 8,000 lines of Roxen's `roxen.pike`, so 64 quick edits held up the outline for ten seconds. Now it parses only the last text of a burst.
- **Clicking "2 references" above a function opens the references** (#279). In VS Code the click did nothing: it asked for the list and dropped it.
  - Other editors do not have the command behind the lens, so there it is now plain text instead of a button that fails. An editor that has the command says so with the initialization option `showReferencesCommand`; see [Other editors](./docs/other-editors.md#reference-counts-code-lens).
  - A lens that says "0 references" is plain text: there is nothing to open.
- **A Roxen module no longer hides the compiler errors of the plain Pike files around it** (#281, ADR 0050). One Roxen file switched the compiler off for its folder and every folder below it, and nothing said so.
  - Only a file that is Roxen code itself, or lies in a Roxen installation, is not compiled. A comment that mentions Roxen, or `inherit "module"` of your own `module.pike`, no longer counts.
  - In any other file, a line that uses a name only Roxen provides gets a note ("status is provided by Roxen when the module runs") instead of errors. All other compiler errors are shown.
  - When a file is not compiled, the VS Code status bar says "Roxen file: compiler checks off". Other editors get a message once per session and a log line per file.
  - `pike.roxen.mode: "off"` now compiles every file.
- **`--help` and `--version` work however the server is started** (#294): `node server.mjs`, the tarball and the standalone programs print the text and exit. They started a server, or exited without a word.
- **Pike 9 is no longer reported as older than 8.0** in the server's log (#289).
- **The editor instructions match the server** (#295).
  - [Other editors](./docs/other-editors.md) starts from `npm install -g pike-language-server` and the release programs, instead of a clone and Bun. It covers Neovim 0.10 and 0.11, Helix, Emacs, Kate and Sublime Text, says which of them were run, and lists every feature the server announces.
  - The [Helix guide](./docs/helix-installation.md) no longer links a download that does not exist, and says that highlighting needs Helix 25.07 or newer (read from its source, not run).
  - The settings `indexing.mode` `full` and `auto` say what they do: `full` stops at 500 files, and `auto` indexes only a workspace of at most 500 files.
  - [Known limitations](./docs/known-limitations.md) lists open issues only. CI checks that a pull request which closes one removes its line, and asks GitHub daily about the rest.

### Security

- **The compiler can be kept off for code you do not trust** (ADR 0046). Compiling Pike runs code from the workspace, and the server compiles a file when it is opened. The README now says so.
  - VS Code: in Restricted Mode the extension now works without starting Pike and ignores the workspace's path settings, instead of being disabled. The status bar says "compiler checks off: workspace not trusted". Trusting the workspace switches the compiler on.
  - Other editors: the new initialization option `trust: "syntaxOnly"` does the same. The default, `"full"`, changes nothing. It is read at the top of `initializationOptions` only: a `trust` among the `pike` settings can switch the compiler off, never on.

## [0.10.2] — 2026-12-23

### Fixed

- **Go to Definition on more `import` and `inherit` shapes lands where Pike binds the name** (ADR 0045). Each was checked against Pike 8.0.1116.
  - `import "lib";` and `import ".";` give the classes and functions of the directory's `module.pmod`, not only its files.
  - After `import X; inherit Y : y;`, `Y` opens the class instead of the `inherit` line.
  - An import counts only for what is written below it. With `import X;` at the top and `import Z;` further down, a `Y` between them is X's.
  - `inherit X.A.Y;` opens the `Y` of `A`, not the first class called `Y` in the file. `inherit X;` opens the module even when it has a class `X`.
  - A path written over several lines can be clicked, and in `Some . Path` each name opens its own module.
  - A directory module that holds nothing but other directory modules lists their files.
  - `inherit Image.Dims;` and other Pike modules behind a module written in C open their source.

## [0.10.1] — 2026-12-23

### Changed

- **Runtime dependencies updated:** web-tree-sitter 0.27.3 and minimatch 11.0.22.

### Fixed

- **Go to Definition follows `import Some.Path;` and `inherit Something;` the way Pike does** (ADR 0045). 574 small programs were run with Pike 8.0.1116 and clicked in the server. Of 1,499 clicks, 1,468 land where Pike binds the name instead of 649. The other 31 are all `inherit Alias;` where `Alias` is a constant that holds a class. On 41 files of Roxen 6.1 (21,353 clicks) no answer was lost.
  - The first name of an inherit path is looked up in the surrounding classes, then the file's inherits, then its imports, then the module path. Before, a module of the same name anywhere on the module path came first.
  - When two imports have the name, the last one wins. An import gives the files of its directory as well as the classes in its `module.pmod`, and `import "dir";` works.
  - An import or inherit written in an `#include`d header counts in the file that includes it, and is resolved from the header.
  - Only what is written above an `inherit` counts for it.
  - In `inherit Some.Path.Thing;`, `Some` and `Path` open their own module. A directory without a `module.pmod` lists its files.
  - `Thing::name` works after `inherit Some.Path.Thing;`, and `inherit Some . Path . Thing;` with spaces does too.
  - A name imported by an inherited file is no longer found through that file, and `::name` no longer reaches an import. Pike rejects both.
- **A module tree below the workspace root resolves its own modules.** A file in `lib/Some.pmod/` finds `Some.Other` without `lib` being configured.
- **Modules of Pike's own library resolve when `PIKE_MODULE_PATH` is set.** Only the first directory `pike --show-paths` lists was read, so the variable replaced the library instead of adding to it.
- **A file no longer hides a module of the same name on the module path.** Pike does not search the directory of the file, so it is now searched last.
- **`inherit "name";` finds the members of `name.pike` when a directory called `name` stands beside it.** The directory was taken for the program.
- **The index cache format is bumped (9)**, so the first start after updating rebuilds it.
- **A release that does not reach the Marketplace or npm now fails by name.** The release workflow asks both what version they offer and fails if it is not the released one. v0.9.0 and v0.9.1 never reached the Marketplace, and npm stayed at 0.8.65 until 0.10.0 was published on 23 December.
- **How to get automatic updates back is documented.** VS Code never auto-updates an extension that was installed from a `.vsix` file, even after an update by hand. The README says how to undo that, and `scripts/install-extension.sh` warns about it.
- **The README is rewritten for people choosing an editor extension.** It no longer lists quick fixes and settings counts that were out of date; build commands moved to `CONTRIBUTING.md`.
- **The README names the VS Code version the extension needs**, 1.91 instead of 1.85.
- **Helix and Neovim colour `#if`, `#ifdef`, `#undef` and `#endif` again.** The shipped `queries/highlights.scm` lagged behind the grammar; it is now the query file of tree-sitter-pike v1.5.1.

## [0.10.0] — 2026-12-20

### Changed

- **Opening and editing large files uses about a fifth of the CPU.** A scripted session on Roxen 6.1 (open eight files, ask for what an editor asks for, type one character in each) takes 7.8–9.1 s of server CPU instead of 35.8–39.7 s, and peak memory is 425–448 MB instead of 561–648 MB. Memory after 30 s idle is about 90 MB higher (276–279 MB instead of 183–194 MB). Slowest of the eight files, over three alternating runs:

  | Request | Before | After |
  |---|---|---|
  | Outline after a keystroke | 3,137 ms | 370 ms |
  | Outline after opening | 4,742 ms | 388 ms |
  | Code lens | 2,884 ms | 207 ms |
  | Completion | 2,607 ms | 319 ms |
  | Hover | 805 ms | 79 ms |
  | Semantic tokens | 1,170 ms | 431 ms |
  | Folding | 2,268 ms | 179 ms |

  With the server idle between keystrokes, the outline takes 35–179 ms instead of 123–1,583 ms in five of those files, and hover in another open file right behind the keystroke 67–318 ms instead of 131–1,156 ms. The first Go to Definition in a file just opened takes at most 188 ms in 90% of 141 files (1,025 ms before).

  - A symbol table is rebuilt only when something it was built from has changed (ADR 0041). Before, every indexed file emptied the tables of all its dependents, and a file was built up to 14 times per session. Typing inside a function body now rebuilds one table.
  - Building a table, the lint rules and the reference walk no longer get slower with declarations × references; one build is about three times faster.
  - Requests are answered before background indexing continues.
- **The first implementations, subtypes or incoming-calls request no longer indexes the whole workspace** (#236). It prepares only files that spell the name, as references and rename do. Implementations asked for on something that is not a class went from 11.7 s to 0.05 s on Roxen 6.1 with an empty cache; on one of its classes, at most 2.7 s instead of 12 s. Outgoing calls and workspace symbol still need every file and take about 5 s instead of 10 s the first time (#246).
- **`tools/perf/session-probe.mjs`** replays the session above and prints CPU, memory and latencies, so the numbers can be read again.
- **An unused symbol is a Warning only where `pike -w` warns about it.** Every unused parameter, and every unused variable Pike is silent about (`int v = f();`, foreach, `sscanf` and destructured variables), is now a Hint: the editor fades the name and the Problems list stays clean. Parameters of prototypes, members of a class that are not `private`, variables used in another branch of an `#ifdef` and names used in a `#define` of the file are not reported at all. On Roxen 6.1, the problems shown over all 442 files went from 2,672 in 303 files to 44 in 26. See ADR 0043.
- **A syntax error under an `#ifdef` whose macro the file does not define is a Warning that names the macro**, and one under `#if 0` is not reported. Pike compiles such files.

### Removed

- **Resolved and outdated entries in `docs/known-limitations.md`.** Each entry was checked against the current build. The file is now one line per limitation that is still true, with its issue.
- **The `template-guide` agent skill and its audit script.** It described files this repository deleted in May. `scripts/bump-version.sh` no longer updates them, so a release now changes four files instead of six.
- **The `setup` agent skill.** It set up new projects from the template and pointed to files this repository no longer has. `CONTRIBUTING.md` now lists only the skills that exist.

### Fixed

- **A request sent right behind an edit or a file event sees it.** Opening a header with unsaved text, or creating a header just after the `#include` for it was typed, could leave Go to Definition without an answer: the request or the event was handled before the edit was indexed. They now wait for the edits sent before them; outline, folding and formatting do not need to.
- **An edited file parses like a freshly opened one.** Incremental parsing returned a wrong tree in 35 of 1,199 Pike files after inserting a blank line, and it stayed wrong until the file was closed. A changed file is now parsed from scratch (ADR 0042, [tree-sitter-pike#25](https://github.com/TheSmuks/tree-sitter-pike/issues/25)).
- **Go to Definition on a macro from an included header answers right after opening the file.** Headers are now indexed before the file that includes them.
- **References and incoming calls keep their results after a whole-workspace query.** On Roxen 6.1, references to `Variable` fell from 39 to 9 once another query had indexed the workspace.
- **`::name()` resolves inside a class whose parent is in another file,** whichever file was indexed first.
- **`Module.Class` resolves to the module** when the file also inherits something of that name through another file (`Variable.StringChoice`).
- **Go to Definition, hover and references work on the name of a macro call** whose arguments only a macro can take, such as `COND_PROF_ENTER(mixed id=context->id, varref, "entity")`.
- **A declaration with a dotted type below a comment keeps its type.** `// The queue.` followed by `ADT.Queue q;` was read as a macro call and a declaration of type `.Queue`. This hit 703 declarations in Roxen 6.1 and Pike's own library.
- **Five preprocessor forms Roxen uses parse without an error**, for example `for (; i; i-- DO_IF_DEBUG(, n++))` and an `if` header and body on opposite sides of an `#ifdef`. Files with a syntax error went from 4 to 2 of 442; the two left are typos Pike rejects too. The problems shown over all files go from 44 to 30.
- **The problem limit no longer hides errors behind lint.** The first 100 diagnostics won, whatever their severity. They are now sorted by severity first, and Hints are counted apart.
- **Unreachable code and missing return are no longer reported across preprocessor branches**, after a macro that returns, or for functions inherited or included from another file. On Roxen 6.1, unreachable code went from 69 reports to 8, all real, and missing returns from 688 to 119.
- **Syntax errors name the token in the file** (`unexpected 'return'`) instead of a grammar node (`unexpected 'identifier'`).
- **Completion answers for the right class in a file that inherits from another file.** The inherited class was copied with the line numbers of its own file, so the cursor could land in it, and completion changed after the first request.
- **Completion after `::` follows inherits the way Go to Definition does.** `inherit User;` (a class Roxen makes global), `inherit "cgi.pike" : cgi; inherit cgi::Script;` and the qualifier itself now offer their members. `this_program::` works too, and so does an argument after a space in `Module.f( x )->g()`.
- **Variables declared inside an expression exist.** Hover, completion, references and highlight now work for `sscanf(s, "%d", int c)` and `[string a, int b] = pair();`, and for anything declared in a lambda or `catch` block in a condition. Two `case` blocks that declare the same name no longer share one scope.
- **Asking for a type no longer runs the user's program.** The Pike worker created an instance of the open file to read `typeof()`, which ran its `create()`. The index cache format is bumped (7), so the first start after updating rebuilds it.
- **Go to Definition works on the first click, by Pike's own binding rules.** Every name in Roxen 6.1 (185,927 clicks, one file open, default settings) was clicked before and after. Clicks that land on the declaration went from 127,961 to 139,896 and clicks that answer nothing from 48,004 to 33,842; 92 clicks answered nothing the first time and something the second, now none do. All clicks together take half the time (182–199 s instead of 376–378 s), and the slowest takes 0.6 s instead of 1.1 s. Hover uses the same answer.
  - Roxen's globals (`RequestID`, `Configuration`, `report_debug`, `roxen`, `LocaleString`, …) open their declaration in `base_server/`, from any file.
  - A member opens the class its receiver has: through calls, indexing, casts, `foreach`, `this`, `master()` and the arguments a file passes to a macro. `id->conf->query()` no longer opens an unrelated `query` in a file that happens to be inherited.
  - `this`, `this_object()`, `Outer::this` and `global::this` open the class or file they are an object of.
  - `alias::name` is the inherit called `alias` in that class, also when a parameter has the same name, and a prototype no longer hides the function another inherit defines (`roxen->query()`).
  - A class inside a class sees what it inherits before what surrounds it.
  - `Protocols.HTTP.Session.URL` opens its typedef, and `Standards.PEM.Message` its class instead of the top of the file.
  - Of what still answers nothing, most is C code (13,697) or a key of a mapping (8,271). `tools/lsp-audit/cold-click-classify.ts` lists the reason for each.
- **Names from an `#include`d header no longer disappear.** When background indexing read a file before the headers it includes, the file was left without their names until it was edited or its `#include` line changed to another header: `RXML_CONTEXT` answered nothing on 108 of 206 clicks, and completion did not offer it. A file's table is now built after its headers'. The index cache format is bumped (8), so the first start after updating rebuilds it.
- **The `pmp-guide` agent skill says how the Pike tests run.** `bun run test:pike` and CI call `pike` directly, not `pmp run`. Its broken header is also repaired.

## [0.9.3] — 2026-12-15

### Fixed

- **Go to Definition follows inherits that depend on another inherit, and the members that come through them.** With `inherit "lib.pike"; inherit Frame;`, Ctrl+click on a member of `Frame` answered nothing, as it did for `import Lib; inherit Base;` and for a class chain inside one other file; `inherit parent::Frame;` landed on its own line. Following a member now resolves each inherit the same way as following the inherit itself.
- **Go to Definition follows Roxen's global classes.** `inherit Protocol;`, `inherit User;`, `inherit RequestID;` and the other classes Roxen's loader makes global now open their declaration in `base_server/`. On Roxen 6.1, inherits that landed on their own line went from 56 to 8 of 1,125; the rest are C modules and runtime objects with no Pike class to open.
- **When several inherits define a name, the last one wins, as in Pike.** The server picked the first. An inherited `private` member is also skipped. The index cache format is bumped (6), so the first start after updating rebuilds it.

## [0.9.2] — 2026-12-15

### Fixed

- **Releases reach the VS Code Marketplace and npm again.** The tokens both publish steps used were rejected, so 0.9.0 and 0.9.1 got GitHub releases but the Marketplace and npm stayed at 0.8.65, and VS Code had nothing to update to. `release.yml` now uses trusted publishing (OIDC) for both, with no token to expire.

## [0.9.1] — 2026-12-14

### Added

- **Completion after a leading `.` offers the file's own directory module** (#219). `.he` now lists the top-level names of the directory's `module.pmod` and its sibling modules (`X.pike`, `X.pmod`), which is what Pike resolves there (`.helper("world")` prints `hello world` from a file in `M.pmod/`). Unqualified globals are not offered after the dot. Member access (`obj.`, `f().`, `arr[0].`), floats and ranges are unaffected.

### Fixed

- **Go to Definition no longer answers nothing right after a file it inherits is indexed.** Indexing a file empties its dependents' symbol tables until they are rebuilt, and a cross-file definition, hover or call-hierarchy request from a dependent that landed in that window returned nothing. It now rebuilds the requesting file first. This was the occasional `null` in `definitionDuringOpenUpsert.test.ts` (1 of 36 runs under load before, 0 of 48 after).

- **The memory governor measures the heap, as its setting says** (#205). `memory.budgetMb` is documented as a heap budget, but the governor compared process RSS, which also counts tree-sitter WASM and native memory that demotion cannot free. On Roxen 6.1, RSS sat above the threshold all session (412–460 MB against 410 MB, heap 70–190 MB), so every 10 s tick demoted files and every repeat references query rebuilt them: 1.7–1.9 s per query. Comparing the V8 heap (ADR 0040): no demotion, 0.10–0.13 s, and peak RSS 386–399 MB instead of 414–460 MB.

- **Find References, Rename and the other global queries no longer drop results under memory pressure** (#205). The memory governor demotes files that are not open, and global queries skipped demoted files, so the answer depended on query order: on Roxen 6.1, references to RXML's `t_text` returned 62 locations when a demotion landed during the run and 178 otherwise. Global queries now rebuild the demoted files they need and hold demotion until they have answered (ADR 0039): 178 in both orders, with median query time unchanged (53 ms). The unenforced rule that global features refuse while degraded is removed.

- **`bun run test:fast` passes again.** The lifecycle test for `pike/resourceState` notifications kept only the last state it received. Under parallel load, the memory governor sent `degraded` right after the test's `indexing`, so the test waited for `indexing` until it timed out, on every `test:fast` run on main. It now records every state.

- **The test suite no longer litters `/tmp`** (#210). About 20 temp workspace dirs stayed behind per run (416 after a day). The test preload, now `tests/helpers/isolateTestDirs.ts`, points `TMPDIR` as well as `XDG_CACHE_HOME` into one per-run dir and removes it after the run. A full `bun test` now adds no entries to `/tmp`.

- **Completion no longer offers a directory `module.pmod`'s names bare in sibling files** (#204). In `Foo.pmod/consumer.pike`, `helper` from `Foo.pmod/module.pmod` was offered as a plain identifier, and accepting it gave `Undefined identifier helper.` in Pike 8.0.1116 (Pike needs `.helper`). Definition and references already follow this rule (#200).

- **Go to Definition on `inherit Base;` follows imports, `#include`s and same-file classes.** Ctrl+click landed on the inherit line itself when `Base` was a program file in an imported directory module (`import DirLib;` → `DirLib.pmod/Base.pike`), when the `import` sat in an `#include`d header, or when `class Base` was declared in the same file or in a header. Only classes inside the files of the includer's own inherits and imports were searched. Imports and inherits in included headers (nested too) now count, a visible class is found first, and an import also resolves `Base` as its submodule.

## [0.9.0] — 2026-12-08

### Changed

- **Find References and Rename are fast on large workspaces.** The first query indexed every workspace file (~10 s on Roxen's 448 files); it now indexes only files that spell the name and rebuilds only matching entries emptied by an edit. Roxen, measured over stdio: first query 10.4 s → 2.1 s, later queries 1.0 s → 0.08 s. Dependency discovery for each indexed file uses a native tree-sitter query instead of a per-node walk.

- **LSP 3.18 libraries: vscode-languageclient 12, vscode-languageserver 11, vscode-jsonrpc 10.** The extension now requires VS Code 1.91 or later (July 2024), the floor of vscode-languageclient 10+. `@types/vscode` is pinned to that floor so the client cannot call an API newer than it declares; it was 1.118 against a declared 1.85.

- **Tests check what they claim.** A mutation-driven audit found suites that stayed green with the feature they test disabled: cross-file diagnostic propagation, request cancellation, inlay type hints (a code path that could never fire on valid Pike, now removed), and 10 "valid" oracle corpus files whose Pike snapshots were failed compiles. Those tests now fail when the feature breaks. CI requires Pike (`REQUIRE_PIKE=1`), and a test calling `process.exit` fails instead of silently ending the run green.
- **Faster folding and symbol tables on large files.** Folding ranges come from one native tree-sitter query instead of walking every node from JS: 148 → 29 ms on Roxen's 8,347-line `roxen.pike`, identical ranges across 552 files. Name resolution indexes each scope's declarations by name, and call-site detection compares node ids instead of positions: symbol table 358 → 266 ms on `roxen.pike`, so an edit republishes diagnostics in ~606 ms instead of ~720–780 ms.

### Fixed

- **The test suite no longer fills `~/.cache/pike-lsp`** (#202). Every test server wrote an index cache for its temp workspace and nothing removed it: 85 new dirs per full run, 10,700 on the dev machine. A test preload points `XDG_CACHE_HOME` at a per-run temp dir and removes it after the run; the one test that spawned a server subprocess without passing that environment now passes it.

- **Find References, Rename and Go to Definition follow Pike's scoping across files** (#200). A name in another file counted as a reference whenever it had the same spelling and that file depended on the declaring one; Rename would have rewritten those too. Now a name is a reference only when it binds to the declaration under Pike's rules, each checked against Pike 8.0.1116: inheriting a class brings in that class's members, not its file's top level; `private` members are not inherited; a bare name reaches only the inherits of its enclosing classes; and a file inside `Foo.pmod/` does not see `module.pmod`'s names (Pike reports `Undefined identifier`). Names in `#define` bodies keep the plain name match, since they bind where the macro expands. Uses of members inherited through a class, which were missed, are now found. On Roxen 6.1, references to RXML's `protected object Roxen` went from 274 locations in 38 files to 14 in its own file; across 80 RXML declarations, 393 of 1695 locations were dropped and none added. The check costs time: median per query 25 → 50 ms. The index cache format is bumped (5), so the first start after updating rebuilds it.

- **Go to Definition into a file you just opened answers from its buffer** (#196). A request that landed while the target's didOpen upsert was still running indexed the file on demand from disk, so it pointed at the disk copy's line (about half the time in a 20-run repro) or at nothing. On-demand indexing now waits for an open document's upsert and indexes its buffer.

- **Find References and Rename reach files you have not opened** (#201). The workspace scan behind them inserted files without resolving their inherits, and cross-file references only follow those, so a call in an unopened file that inherits the declaring file was never found, and Rename left it unrenamed (pike then fails with `Undefined identifier`). Rename also now restores entries emptied by an edit before collecting its edits, as Find References already did. On Roxen 6.1, references to `report_error` in `base_server/module.pike` went from its own 2 uses to 52, across 24 modules that `inherit "module";`.

- **The weekly Pike dependency PR now runs CI, and the result shows on the PR.** GitHub holds the `pull_request` runs of a PR opened by `github-actions[bot]` for manual approval, so the PR showed one green check even with a broken `pike.lock` (#188). `dep-update.yml` dispatches `ci.yml` on the `pmp-update-deps` branch. A dispatched run's checks do not show on a PR, so `ci.yml` posts its overall result as a `CI (dispatched)` commit status, which does.

- **Five cross-file navigation tests no longer race indexing.** They queried straight after `openDoc`, which only writes the notification, and one failed in CI with a null definition. They now wait with `waitForIndexed`.

- **CI builds Pike again on ubuntu-26.04.** GCC 14+ rejects implicit function declarations and GCC 15 defaults to C23, so Pike 8.0's configure aborted (`rusage.c does not work in CONFIGURE_TEST mode`) in every job that needs Pike. Pike is now built with `-std=gnu17 -fpermissive` (GCC 14+ rejects the implicit `exit()` declarations in its configure probes), in one composite action instead of three copies, with the runner image in its cache key.
- **The weekly Pike dependency update runs again.** It pinned a pmp commit that a history rewrite had orphaned, so every scheduled run failed before starting.
- **Dependabot updates `bun.lock`.** It was configured for `npm`, so each of its PRs changed `package.json` alone and failed `bun install --frozen-lockfile`.
- **Commit lint no longer fails on merge commits** whose bodies carry long URLs or release notes.
- **Ctrl+click on `inherit "file.pike"` works.** Document links were never produced for string inherits: the grammar names the node `string_literal` and the link collector looked for `string`.
- **No more "Variable 'x' is unused" warnings borrowed from an inherited file.** A file inheriting another got the parent's unused-member warnings, placed at the parent's line and column.
- **Parse errors land where recovery failed.** When the whole file failed to parse, the one parse error sat on line 1 (usually a comment); the nested errors that pinpoint the problem are reported instead.

## [0.8.65] — 2026-08-04

### Fixed

- **Cross-file navigation now reaches inherited classes in their defining file.** A class inherited from a sibling file could resolve to the local inheriting declaration instead of the inherited class, so go-to-definition stayed in the wrong document.
- **Completion now reconciles Pike's runtime member set with bundled AutoDoc.** Static documentation remains available, while inherited C-module members such as `Stdio.File.write` and `Stdio.File.seek` are no longer omitted.
- **Editor-only positions now behave as editor-only.** Completion is suppressed in comments and string literals, document symbols include anonymous enums, assignment targets receive write highlights, and signature help clamps variadic active parameters.
- **Parsing and linting retain source boundaries.** Preprocessor branch state resets correctly, and call hierarchy resolution is isolated from workspace navigation without changing user-visible call targets.

## [0.8.64] — 2026-08-03

### Fixed

- **The absorbed-statement recovery leaked a parse tree on every keystroke.** It parses the absorbed slice without a uri, deliberately, so it cannot disturb the file's incremental-parse cache — which also means the cache never owns the resulting tree. web-tree-sitter trees hold WASM memory that must be released explicitly (the cache does it in `onEvict`, `withBorrowedTree` does it by hand), and this one never was. It now owns its tree and frees it.
- **Verified in a real editor session, not just in tests.** The recovery is now driven end-to-end over stdio the way an editor drives it — open a file, send a `didChange` that deletes a `;`, then query the line below. On the previous build go-to-definition answered nothing, completion did not offer the declaration and hover was empty; it now answers the declaration, offers it, and reports `int bravo = 2`. Protocol-level regression tests cover all three, because the symbol-table tests alone would pass even if the recovery never reached a request handler.

## [0.8.63] — 2026-08-03

### Fixed

- **A declaration on the line below the one being typed vanished from the symbol table.** While a `;` is still untyped, tree-sitter does not insert a `MISSING ";"` — it opens an ERROR node, and the unfinished declaration swallows what follows. `int x = 1` with `int y = 2;` beneath it parses as a single declaration spanning both lines, with `y` buried in the initializer as an expression rather than declared. Completion did not offer `y`, hover and go-to-definition failed on it, and references to it went unresolved — for as long as the line above was unfinished, which is most of the time while typing. The absorbed text is well-formed on its own, so it is now handed back to the parser as a slice and the declarations it yields are merged at their true positions; a run of unfinished statements recovers all of them. The declaration's own range is clamped to where it was written, too — that range is what inlay hints, code lenses, the outline and the enclosing-function lookup read, so each had been landing a line away from what it annotates on every keystroke. This is not a workaround for a grammar bug that could be fixed upstream: the grammar cannot be made to insert that `;`, and five approaches were tested and disproven, including collapsing the expression precedence cascade — a controlled A/B where the spine shape was the only variable produced identical recovery on every input. See `docs/superpowers/plans/2026-08-03-grammar-expression-cascade.md`.

## [0.8.62] — 2026-08-03

### Fixed

- **`Image.` offered 27 of its children and was missing `JPEG`, `GIF`, `TTF`, `SVG` and `WebP`.** `Image` implements its own `` `[] ``, so it resolves children on demand and `indices(Image)` can never list them — it reports 28 names while a dozen more resolve perfectly well. Enumeration cannot find those; only asking for them by name can. Pike exposes a top-level `_Image_JPEG` module as `Image.JPEG`, and those files *are* on the module path, so the underscore-joined naming convention supplies the candidates enumeration misses. Each is a candidate only — every one is confirmed against the running Pike before it enters the index, so a name the convention suggests but Pike does not resolve is dropped, and an existing AutoDoc entry is never overwritten by a synthesized one. The bundled index goes from 9,949 to 9,962 keys with none lost, and `Image.` now offers 40. `Image.PNG` remains absent and cannot be recovered this way: it is compiled into `Image.so` with no `_Image_PNG` file, so nothing on disk, in `indices()`, or in the shipped autodoc names it.

## [0.8.61] — 2026-08-03

### Fixed

- **CTRL+CLICK on a method reached through a directory `module.pmod` opened an `#include`d header at an unrelated line.** Two independent causes. A file's symbol table holds declarations *cloned* from the files it inherits and `#include`s so references can resolve to them, and a clone keeps the **other** file's line and character numbers; every query that asked "what is written at this position" matched against them, comparing two files' geometry. The same leak put code lenses on arbitrary lines and painted semantic tokens at positions the document does not have. Separately, cross-file resolution returned the URI of the file it *searched* alongside the ranges of whatever it found there, so when the match was a clone the URI named one file and the ranges another — deterministically, no coincidence needed. Symbols reached through a `module.pmod`'s own inherits resolved to nothing at all, and targets reported by the Pike runtime used its line verbatim with a hardcoded column 0, where its line is often the brace below a declaration rather than the declaration.
- **Rename produced edits that broke the file.** `this`, `this_object()` and `this_program` bind to the enclosing class so that go-to-definition on them lands there — correct, and unchanged — but they are not written occurrences of the class *name*, and rename rewrote all three. Renaming `Builder` to `Maker` in `corpus/files/class-this-object.pike` turned `return this;` into `return Maker;`; applying the server's own edits and running the result gave `Attempt to call the NULL-value`. `#include "foo.pike"` was separately offered as renameable with the quoted path as the placeholder, producing `#include newname`, which Pike rejects outright.
- **Completion lost the member list the moment a prefix was typed, and its edits deleted text.** The caret sits just past the last character typed, which is a token boundary, so while a statement is unfinished tree-sitter answers the ERROR node spanning it rather than the identifier: `s->na` degraded from a three-item member list to 373 items of global scope *without* the member being typed. Every one of those items also carried a backwards two-line edit range — the prefix search accepted an identifier from the following line — so accepting a completion deleted the line break and the start of the next line.
- **Hover described a different symbol, and pointed at the wrong text.** The stdlib reverse index is keyed on the last segment of a fully-qualified name, so answering with the first match answered in insertion order: every `Stdio.File` was documented as `Bz2.File.File`'s inherit and `Array.map` as `ADT.Relation.Binary.map`. `Hover.range` was derived from whatever each tier resolved — a declaration on another line, a declaration in another *file* (line 950 of a 103-line document), or the raw cursor column, which sliced the identifier and spilled into the following tokens.
- **Signature help: five defects.** The caret just before `)` was treated as outside the call, so help vanished exactly where the last argument is typed, or showed the enclosing call. `activeParameter` counted commas inside arguments and walked past the end of the parameter list, leaving the popup open and highlighting nothing. Variadic parameters rendered as fixed-arity. `min` and `max` produced one signature whose label was raw type-descriptor text. And the lookup ignored the receiver, so `db->query(` answered with a module-private wrapper chosen by declaration order.
- **The type and call hierarchies answered with unrelated classes.** A class was reported as its own subtype and a class's *supertype* as its subtype; `subtypes` returned at most one subclass per file, hiding five of Roxen's six direct subclasses of `String`; `supertypes` reported every same-named class in the workspace as a parent. Call hierarchy paired a declaration cloned from another file with the wrong file's URI, and collected any call expression that merely overlapped a function's line range — so a call the function is nested *inside* was reported as one it makes.
- **Semantic tokens covered punctuation and repeated spans.** `this_object()` was emitted as a single token swallowing the call parentheses and a dotted `inherit` path as one token swallowing the `.`; since semantic tokens override TextMate scopes, that repaints punctuation as part of a name. Duplicate spans were emitted to a client that advertises `overlappingTokenSupport=false`.
- **Declarations the symbol table and outline were dropping.** `if (int x = m[k])` declared nothing — the block collectors opened a scope but looked for the declaration among the condition's *children* when the grammar binds the condition field directly to it — so `x` resolved to nothing from the body and from its own name; the same in `while` and `switch`. Every `protected`, `private` and `static` declaration was missing from the document outline, and `private { ... }` blocks hid everything inside them: 861 missing symbols across 93 Roxen files. `object h = class { ... }();` leaked its members into *file* scope, where completion offered them anywhere in the file.
- **The selection-range chain ran backwards and comment folding only fired at top level.** Every `parent` was contained *by* its child, which VS Code rejects outright, so expand-selection did not work at all. Comment groups were collected on the root node only and matched `line_comment` alone, so `//!` AutoDoc blocks — where nearly all Pike documentation lives — never folded.
- **Inlay hints named the wrong function and the code lens count dropped real references.** Hints picked the callee by name alone, labelling a call with a same-named function's parameter names and contradicting go-to-definition on the same token. The lens excluded any reference at the declaration's line and column without comparing the *file*, so a genuine call that happened to land at the same position elsewhere was dropped and the lens read "0 references".
- **`Image.` offered no completions at all.** `Image` is compiled into the Pike binary — there is no `Image.pmod` under `lib/modules`, only `_Image_*` helpers — so the AutoDoc walk contributed nothing, and runtime reconciliation only asked about modules the index already named. The reconciliation list is now seeded from `indices(master()->root_module)`: 9,243 → 9,949 keys, none lost, and `predef.Image.*` has 27 entries where it had none.
- **Roxen files were reported against the stock `pike` binary.** `Roxen`, `RXML` and `Variable` exist only inside a running Roxen server, and `Roxen.pmod` does not compile under Pike 8.0 even with every module and include path supplied — so every reference became an error about the environment. One 709-line module published 96 diagnostics, 75 of them this noise; it now publishes 23, all from the project's own lint. Parse and lint diagnostics never needed the compiler, so a genuine syntax error in a Roxen file still surfaces, and a plain Pike file still gets full compiler diagnostics.
- **`scripts/manifest.ts --sync` destroyed the corpus manifest's category structure every time it ran.** A file's category lives in the `###` heading above its table and nowhere else — the row itself carries only the filename, feature, priority and status — but the parser recorded every committed entry with an empty category, so the renderer grouped all of them into one nameless bucket and wrote it back as a section headed `###` with nothing after it. The damage was already on disk: 70 of the 80 committed files sat under that empty heading, and the summary table had a blank category row to match. The parser now keeps the heading each row was read under, and an entry that comes back with an empty one is re-classified from its filename prefix, which restores the 16 sections a previous sync had flattened. `corpus/manifest.md` is regenerated accordingly and now also lists the three files that had drifted onto disk without an entry (`lint-unreachable.pike`, `lint-unused-var.pike`, `sig-help-classes.pike`).
- **`--dry-run` wrote the file it promised not to.** The flag is documented as "print what would change without writing anything" and was parsed, but nothing ever read it: the write was gated on `--sync` alone, so `--sync --dry-run` rewrote `corpus/manifest.md`. `--dry-run` now suppresses the write.
- **The synced manifest told the reader to run the sync that had just written it.** The "N file(s) on disk not yet committed — run `--sync` to add them" note was rendered into the output from the pre-sync view of what was new, so the file always shipped a warning about files it had already committed (the checked-in copy claimed 10). The note belongs to the pre-write check, where it is still true, and is no longer written into the document.

## [0.8.60] — 2026-08-02

### Fixed

- **An open file could drop out of workspace symbol search, find-references, rename and the hierarchies for a moment.** Indexing a file rewires its dependents, dropping their symbol tables so the wiring can be rebuilt against the symbols now available; that rebuild is deferred and coalesced so typing stays cheap. Hover, go-to-definition and completion never see the gap, because they resolve one URI through the on-demand indexer, which rebuilds what it is asked for. The six readers that sweep every entry — workspace symbol search, cross-file references, rename, implementations, call hierarchy and type hierarchy — skip whatever is empty, so for the length of the rebuild the file did not participate at all, and a cached snapshot could not stand in for it because a snapshot holds what is on disk and never the unsaved buffer. A reference missing from a rename is a wrong answer rather than a slow one. Those readers now restore the emptied entries before sweeping, bounded by how many were invalidated and each one a file the on-demand indexer would have rebuilt the moment it was asked. Pinning the suite to a single core made `workspace/symbol` fail 5 runs in 60; it is 0 in 60 after.

  Removing the window at its source — marking a dependent stale without discarding the parse it already holds, since only its cross-file wiring is in question and `stale` already withholds the entry from `getSymbolTable` — was tried and does not work: several paths read the table directly without consulting `stale`, and keeping it made them serve unwired data, which broke include-macro completion outright. The discard stays.

## [0.8.59] — 2026-08-02

### Fixed

- **The test pinning editing to one index write per keystroke could fail on a loaded machine.** It installed its counter as soon as the files reported indexed, but that means the index entries exist, not that the open has finished: `didOpen` walks the dependency closure fire-and-forget and schedules its repair only once that walk completes, which under contention lands after the measurement had already begun. What the counter caught was the open's own work, attributed to the keystroke that happened to follow it — the repair itself is open-only, both of its schedule sites gated on the open event, so the behaviour being asserted was never actually broken. The test now waits for the index to go quiet before measuring; the assertion is unchanged. Pinning the suite to 2 of 16 cores reproduced the failure on the first run, where an unloaded machine had hidden it for six.

## [0.8.58] — 2026-08-02

### Fixed

- **A client that disconnected mid-edit was reported to the user as an error.** Disposal is wired only to the `shutdown` request, so a session that ends any other way — a crash, a kill, an editor dropping the transport — leaves the server live with nothing to tell it otherwise. An edit still in flight then reached `sendDiagnostics` on a dead connection, and the failure was logged through the error path that feeds the status bar's error count, blaming the file being edited for an ordinary end of session. The first failed write now records that the session is over; every publish path already stops on that, so an in-flight edit no longer retries against a dead socket either. It showed up as 56 error entries in a full test run, attributed to whichever file happened to be running when an earlier file's teardown raced its in-flight edit — 0.8.54 produced none, because the open-document repair added awaits to the `didChange` path and widened the window between receiving a notification and publishing for it.

## [0.8.57] — 2026-08-02

### Fixed

- **Completion offered protected and private members after `->` and `.` when the cursor was inside the declaring class.** The rule the code implemented — that a receiver inside the declaring class reaches everything — is not Pike's. Verified against pike 8.0.1116 with real programs: `this->prot()` inside a method of the declaring class throws "Attempt to call the NULL-value" because `this->prot` is 0, `o->prot()` on another instance of the same class fails the same way from inside that class, and `indices(this)` lists the public members only. Inherited protected is no different — the bare call `prot()` works in a subclass, `this->prot()` does not. For `.` it is a compile error rather than a runtime zero, self-reference included: `M.prot` inside `M.pmod` is "Index 'prot' not present in module M", and a protected constant `C.PK` fails to compile in the very file that declares `C`. Member-access completion now offers the public members and nothing else, in every context. Lexical reach still varies with position — a bare `prot()` is offered inside the class and in a subclass — because that is scope completion, a different path.
- **A truncated diagnose dependency closure said nothing.** Each dependency handed to the Pike worker is a cache eviction it performs before recompiling, so a dependency dropped by the 64-entry cap is a module the worker keeps serving from its stale cache — the file's diagnostics can then describe a version of it that no longer exists, which is a wrong answer rather than a missing one. Truncation is now logged with the count dropped and the file, deduplicated per file so a per-keystroke diagnose cannot flood the output channel. The cap itself is unchanged: measured across Roxen 6.1's 442 Pike files, the largest real closure is 17 and 94% of the tree is at 5 or below. The cap also did not bound depth at all — it compared against the number of overlays already emitted, but they are emitted post-order, so that count stays zero all the way down a chain and a 500-deep chain walked past 64 unbounded. It is now counted on the way down.

## [0.8.56] — 2026-08-02

### Fixed

- **Diagnosing a file re-read its dependencies' directory once per dependency.** Compiling a file with the modules it imports (new in 0.8.55) refreshes each dependency in the worker so an unsaved edit is what the compiler sees. Refreshing a file also rebuilt the *directory node* it belongs to, and that rebuild re-reads the whole directory — so a file importing twenty modules from one directory read that directory twenty times, on every keystroke, and again for every dependent the change propagated to. Measured against the real worker in a 5,000-file root: 7 ms for one dependency, 32 ms for five, 128 ms for twenty. Each distinct directory is now rebuilt once per diagnose, before the per-file work, which leaves every freshness case answering exactly as before — a module created, deleted or renamed mid-session is still seen, listed or not. The regression test compares the twenty-dependency cost against the one-dependency cost rather than a wall-clock threshold, so it means the same thing on a slower machine: 19.08x before, 1.41x after.

## [0.8.55] — 2026-08-02

### Fixed

- **Completion after a stdlib module offered symbols the runtime cannot index, and missed half of what it can.** `Stdio.` returned 54 items where `indices(Stdio)` has 80: 14 of them — `nb_sendfile`, `SF_WERR`, `open_files`, `register_open_file` and friends — were source-level symbols of `Stdio.pmod/module.pmod` (protected declarations, `#define` macros, an inactive `#ifdef TRACK_OPEN_FILES` block, the `inherit _Stdio` name itself) that fail to compile when accepted; meanwhile everything `inherit _Stdio;` re-exports from the C module (`Buffer`, `Stat`, `Fd`, `gethostip`, the `SEEK_*`/`PROP_*` constants) and every sibling-file class (`Readline`, `Terminfo`, `FakeFile`) was absent, because the AutoDoc harvest only ever saw one source file at a time. The index generator now reconciles each module's members against the real pike binary — at generation time only, the LSP still needs no Pike for this — adding 3,576 members and pruning 108 phantoms, every one individually confirmed non-indexable by a `master()->resolv()` probe (`indices()` alone under-reports on joined modules — it would have wrongly condemned `Crypto.None`). Modules the generation host cannot answer for — absent outright, or compiled with their C core missing so `#if constant(…)` gutted them (`GLUE` without GL, `Regexp.PCRE` without libpcre, `Java`, `Yp`, …) — are deliberately left exactly as harvested, keeping their autodoc for users whose Pike has them, and are recorded as unreconciled. For reconciled modules the bundled index is authoritative and the installed module *source* is no longer merged over it; unreconciled modules still get the source parse, which now applies Pike's actual visibility rule — protected/private declarations (variables, functions and classes alike, whether marked by a prefix modifier or a wrapping `private { … }` block), macros and the inherit name itself are not indexable from outside, which `pike -M` confirms. `String.` and `Array.` had the same phantom class (`low_fuzzymatch`, `compact_diff3`, …) and are fixed by the same change; `Stdio.`, `String.`, `Array.` and `Protocols.HTTP.` now match the runtime's indexable set exactly, modulo the pre-existing completion convention that `.` hides `__`-prefixed names (so `Stdio.` offers 72 of its 80 indices). The generator's output is key-sorted and its type strings union-canonical (the runtime prints union members in per-process order), so an unchanged regeneration is byte-identical — verified by matching md5 across consecutive runs. Costs +587 KB raw on the bundled index (+53.6 KB gzipped).
- **A nested module path completed as nothing.** While `Protocols.HTTP.` is being typed the tree holds an error node, and the lhs extraction landed on the last identifier alone — `HTTP` resolves to no module, so zero items where the runtime has 79. The full dotted chain is now reassembled for the module-completion strategies.
- **Renaming a file-scope variable named `e`, `cache` or `diff` was refused.** The rename guard derived its protected set from the *last segment* of every stdlib index key, so `predef.Math.e` blocked any file-scope `e` — but a dotted member's tail is not a bare name; `e` can only ever be written `Math.e` and shadows nothing. The set now holds only names actually reachable bare — the predef builtins and the top-level module names — shrinking from thousands of entries to 359, while `write` or `Stdio` at file scope stay guarded exactly as before.
- **The file you had open was missing from the workspace index for the whole session.** Opening a file whose `inherit`, `import` or `#include` target was not yet indexed made the dependency-closure walk index that target and then invalidate its dependents, so the wiring would re-run against the now-available symbols — which meant dropping the symbol table of the file that had just been opened. Nothing rebuilt it: the lazy rebuild only fires on a query routed through the on-demand indexer, and hover, go-to-definition and semantic tokens all take that route, so the file *looked* fine while its index entry sat `stale` with no symbol table until the user typed into it. Every consumer that reads index entries directly skipped it silently — `workspace/symbol` returned nothing at all for the open file, including symbols that exist only in the unsaved buffer; find-references, call hierarchy, type hierarchy and cache persistence walked past it the same way. A full workspace scan did not repair it either, since discovery filters on whether a file *has an entry*, not whether that entry holds anything. Open documents are now re-indexed from their buffers after each open, in dependency order — repairing a base class re-invalidates its subclasses, so bases have to go first or the subclasses are simply left stale again, which is what an editor restoring a whole inherit chain of tabs produces. Mutually inheriting files have no such order, and repairing either member empties the other; whatever a cycle leaves behind is given a symbol table without rewiring anything, which cannot invalidate further and so always terminates. Requests arriving together are coalesced into one pass, and if a repair ever does finish with an open document still empty it now says so in the log rather than returning quietly. Editing is untouched: the repair never runs per keystroke, so the stale-mark plus lazy-rebuild design that keeps typing cheap still holds.

## [0.8.54] — 2026-07-31

### Added

- **Roxen's undocumented symbols are now indexed** — 499 → 719, with `RoxenModule.` going 53 → 127 and a new `predef.` family of 146. The generator only ever harvested what Roxen's AutoDoc documents, so ordinary module surface (`cvs_version`, `find_file`, `defvar`, `start`, `stop`, `stat_file`, `query_provides`) and the globals roxenloader injects (`predef::report_fatal` and friends) resolved to nothing. All of it is harvested from Roxen's source rather than hand-listed: undocumented prototype members, names measured across the 127 modules that `inherit "module"`, and every `add_constant(...)` plus the indices of `prototypes.pike` minus the exclusion multiset the loader itself declares. `predef::` completion offers these only in a Roxen file; a plain Pike program still sees only what Pike predefines. Costs +43 KB on the bundle.

- **The constants the compiler defines are now offered in completion** — `__FILE__`, `__LINE__`, `__DIR__`, `__DATE__`, `__TIME__`, `__VERSION__`, `__MAJOR__`, `__MINOR__`, `__BUILD__`, `__REAL_VERSION__`, `__PIKE__`, `__AUTO_BIGNUM__` and `UNDEFINED`. They are offered as constants rather than calls, so none of them inserts a `(`.

### Changed

- **Marketplace and npm listings now say what the extension actually does.** The description led with "Tier-3 LSP implementation", which describes the architecture rather than the benefit, and neither listing mentioned Roxen WebServer support at all. Keywords gained `roxen`, `roxen-webserver`, `autocomplete` and `intellisense`, and `Linters` joins the categories to match the diagnostics the server ships.

### Fixed

- **The introspect dependency was unpinned, and the tag pmp picked is missing the function the worker calls.** `pike.json` asked for `github.com/TheSmuks/pike-introspect` with no version, so pmp resolved the highest tag — `v1.0.0`, which is an *ancestor* of `v0.2.0` (it was tagged a day earlier, on older content) and has no `Discover.resolve_symbol`. That is precisely what `worker.pike` calls, so `resolve` failed for every symbol. `pike.lock` pins the right commit, but pmp discards the whole lockfile when any one entry is missing from the store and re-resolves from `pike.json` — which is what CI did. Now pinned to `#v0.2.0`, matching how `PUnit` was already declared, so the outcome no longer depends on the lockfile surviving.
- **CI ran the Pike-oracle suite before installing the module that oracle needs.** `pmp install` is what puts the introspect module at `modules/pike_introspect`, and the directory is gitignored — so a checkout alone never has it. `INTROSPECT_PATH` resolves from that path and the worker is spawned with `-M $INTROSPECT_PATH` only when it resolved, so with the module absent every `worker.resolve()` answered `Introspect module not available` and each caller degraded to no answer instead of failing loudly. The install steps ran *after* `bun run test`, which left the oracle half present: `Image` and `Parser.HTML` — C modules, reachable only through the runtime resolver — hovered as nothing, while the `.pmod` directory modules kept passing, so one environment gap looked like three unrelated hover bugs. The install now precedes the run, and a step asserts the module is there rather than letting the suite degrade silently.
- **Two hover tests asserted a cross-file answer without waiting for the index.** `openDoc` returns once the notification is written; indexing the file and the files it inherits happens afterwards. Asserting immediately raced that work — the same test passed in a full run, where an earlier file had already warmed the index, and failed run alone. Tests now wait on the index itself (`waitForIndexed`) rather than on a fixed sleep, so they cost only what the work costs and cannot pass by luck.

- **A bundled Roxen entry no longer prints its signature twice.** Entries arrive in two shapes: the harvested ones keep the declaration and the prose apart, while the 499 AutoDoc-derived ones — `RXML.Tag`, `RXML.Frame`, `result`, `args`, everything someone writing an RXML tag reads — carry the signature rendered into the documentation as well. Both were being emitted, so `mixed result` appeared twice; and `RXML.Tag`, whose signature is empty, opened with a blank `pike` code fence. Each entry is now rendered according to its shape.
- **A getter/setter pair is now one property, under the name readers write.** Pike spells a property as `` Config `conf() `` plus `` void `conf=(Config c) ``, and every reader writes plain `conf` — including through inheritance, where `class Sub { inherit R; … v = 5; … }` runs the setter. The server recorded both accessors under their declared spelling, so `conf` matched nothing at all: not bare inside a subclass, not as `id->conf`, and the member appeared twice in its scope. This is a Pike feature rather than a Roxen one, so it is fixed in the symbol table and applies to any codebase; the Roxen index generator had the same blind spot and now records the property too.
- **A bare member of an inherited class the workspace cannot open answered nothing.** `class RequestID2 { inherit RequestID; … return conf; }` is Roxen's own `ftp.pike`: `conf` belongs to the `RequestID` it inherits, but that class is injected as a global, so the workspace never resolves the inherit and there is no scope to search. Names visible from the cursor — the enclosing classes and the file — are now looked up in the bundled index as `Class.member`. A sibling class's inherit cannot answer.
- **The constants the Pike compiler defines had no hover.** `UNDEFINED`, `__FILE__`, `__LINE__`, `__DIR__`, `__VERSION__` and eight more are defined by the compiler, not declared in any Pike source, so the autodoc-derived builtin index never carried them and every tier walked past — `UNDEFINED` appears 170 times in Roxen 6.1 and `__FILE__` 58. The set was taken from the compiler rather than from documentation: each one compiles and prints under Pike 8.0.1116, and `__NT__` (which Roxen writes 96 times) is deliberately excluded because it does not — it exists only on Windows, so answering nothing for it here is correct. The descriptions say what each names, never what it currently equals.
- **A module shipped as a compiled C module hovered as nothing.** `Image` installs as `Image.so`, with no `.pmod` directory for the file-based resolver to find, so it answered nothing at 272 positions while `Stdio` and `ADT` — which ship as directories — answered fine. The runtime resolver knew it all along but was gated on the path containing a dot, which the bare head of a path never does; a bare name now qualifies when the source has it immediately followed by a `.`, so no ordinary identifier costs a worker round-trip.
- **A dotted module path answered with an unrelated symbol of the same name.** `Image.PNG.encode` is `encode` of `Image.PNG`; when the path could not be resolved, the bare-name search took over and answered whichever `encode` it found in the inherit chain — `ADT.Table.ASCII.encode`, `Image.JPEG.encode` and `Image.PNG.encode` in Roxen's `configuration.pike` all pointed at the same unrelated `encode` in `Variable.pmod`. 84 such answers across Roxen 6.1, every one into some module's file scope rather than the module the path names. A `.` whose left side is not a variable is a module path, and only the path-aware tier may answer it. Hover's module-path tier also moved ahead of the bare-name tiers, so `ADT.Table.ASCII` now describes that module instead of falling through.
- **Go-to-definition consulted a name-based guess before the type-based answer.** In `textDocument/definition` the cross-file resolver — which searches the inherit chain by bare *name*, knowing nothing about the receiver — ran ahead of the type-driven access resolver, so `b->get_value()` could be answered by any same-named symbol reachable from the file before the receiver's own class was ever consulted. The typed resolver now runs first and the name search is the last resort it was meant to be.
- **A cross-file member's location came back under the wrong file's URI.** `findDeclUri` identified declarations by `id`, which is a per-file counter, so it compared two unrelated declarations that happened to be numbered the same and concluded the target was local. `b->get_value()` on a class from `base.pike` returned that file's line and column attached to the *calling* file's URI — coordinates that mean nothing there. Identity is now the declaration itself.
- **`->` on a mapping, multiset, string, int or float answered with an unrelated symbol.** None of them has a member to point at: `m->foo` is `m["foo"]`, `ms->a` is a membership test, and `s->size` does not compile (`Indexing on illegal type.`). The bare-name fallback answered anyway — `pkt->ip` on a mapping resolved into `Stdio.pmod`, and `file->error` hovered as Pike's builtin `error`. Across Roxen 6.1 that was 1,620 confident pointers at declarations the expression cannot refer to; both the definition and the hover paths now decline. **`array` is deliberately excluded**: `array(Obj) as; as->twice()` automaps to the element's member, which the resolver now models rather than dropping to the name search.
- **Roxen's own classes had no members in the bundled index.** `RequestID` is the request object threaded through almost every module entry point, and `id->misc` answered nothing — it and `Configuration`, `ModuleInfo`, `DAVLock`, `User`, `UserDB` and the rest are declared in `prototypes.pike` and injected as globals, so no inherit or import leads there and the type-driven resolver has no file to open. 421 members are now indexed under `Class.member` and reached through the receiver's declared type. On Roxen's 24,646 `->` positions, receivers with a declared class type go from 5,149 answered to 6,445.
- **Identifiers inside a macro's body answered nothing, anywhere.** `#define` was a flat text token — its substitution text had no structure the server could see, so every name written inside a macro body was invisible to hover, go-to-definition and references alike. 1,403 defines across the Roxen 6.1 corpus expose 4,479 such identifiers, a third of everything the audit had left to find. `#define` is now a real node with `name`, `parameters` and `body` fields, so the define collector reads the macro's name directly instead of regex-matching the directive text, and body identifiers become ordinary references. At `disk_cache.pike:653`, hovering `rmold` inside `#define DELETE_AND_RETURN(){rmold(...)}` now reads `void rmold(string fname)` and jumps to its declaration at line 611; both answered nothing before. Four macro-invocation gaps close with it, in `global_variables.pike`, `cachestatus.pike`, `proxy.pike` and `http.pike`.
- **A macro's parameters answered nothing, anywhere.** Neither `X` in the parameter list of `#define LOC_M(X,Y) _STR_LOCALE("roxen_message",X,Y)` nor either use of it in the body resolved — 1,831 positions across Roxen 6.1, and the largest single gap left in the language server. They were skipped deliberately: resolving a parameter against the enclosing scope would point it at an unrelated declaration sharing the name, and rename would then rewrite the macro body. That reasoning was right and the remedy was not. A function-like `#define` now opens a scope holding its own parameters, so they resolve to themselves and shadow the file exactly as Pike's preprocessor does — with `int X = 100;` and `#define F(X) (X + X)`, `F(1)` is 2, not 200. Hover names the macro that binds the parameter, go-to-definition lands on it, and a name the macro does *not* bind still reaches the enclosing scope. Macro parameters stay out of workspace-symbol search, where several hundred `X` and `Y` entries would be noise.
- **A name inside `#if`, `#ifdef` or `#undef` answered nothing.** Conditional directives were one opaque token too, same as `#define` before it: `SECURITY_DEBUG` inside `#ifdef SECURITY_DEBUG` in `roxen_master.pike:120` had no position at all, so go-to-definition returned null there, and a macro used only inside an `#ifdef` looked unused to the linter even though it plainly was. Trapped identifiers across the Roxen corpus drop from 2,316 to 47, and 2,203 positions inside conditional directives become real nodes, 191 of them resolving to a same-file declaration. `defined`, `constant` and `efun` — the preprocessor's own operators, not Pike symbols — are recognised and excluded rather than reported as unresolved.
- **`A::name` answered with the wrong class, or with a class the expression does not name.** The qualifier before a `::` was dropped once the enclosing program was the file rather than a class, and the cross-file fallback then searched *every* inherit for the bare name. In Roxen's `RXML.pmod/PXml.pike` — `inherit Parser.HTML : low_parser;` alongside `inherit RXML.TagSetParser : TagSetParser;` — all twelve `low_parser::` expressions resolved into `RXML.pmod`: `low_parser::read` pointed at RXML's `read`, `low_parser::clone` at a `Scope clone()`. Pike is unambiguous here (`A::shared()` and `B::shared()` are different functions, and `A::only_b` does not compile at all), so the qualifier now selects the inherit and nothing else. Where that inherit is a class the workspace cannot open, the answer comes from the running Pike instead of from a same-named symbol elsewhere: `low_parser::add_container` now hovers as `Parser.HTML.add_container()`, and the three members that previously answered nothing answer too.
- **`this::`, `this_program::` and `local::` all resolved to the *inherited* declaration.** The grammar emits them as anonymous tokens, and the test for a bare `::` was "has no identifier child", so all three fell into it. They mean the opposite: with a program declaring its own `who()` over an inherited one, Pike prints `bare=INHERITED this_program=OWN this=OWN local=OWN`. Each now resolves against the program's own declarations first, still falling through to the inherited ones for a name only a parent declares.
- **An aliased inherit answered to its path tail, which Pike rejects.** `inherit Protocols.HTTP.Session : parent;` accepts `parent::` and nothing else — `Session::timeout` is `No inherit or surrounding class Session.` The server accepted the tail as well, which is how `Session::timeout` in `HTTPClient.pmod` came back pointing into `Protocols.HTTP.Query`. An alias now replaces the name rather than adding to it, and the tail remains a qualifier only for an unaliased inherit.
- **A surrounding class was not a qualifier at all.** Pike's own error text names both referents, and `class Session { int maxtime, timeout; class SessionQuery { … Session::maxtime … } }` reaches the outer class's own variables. `Session::maxtime` and `Session::timeout` in `HTTPClient.pmod` now both land on the declaration that actually defines them. A nested class also reaches an enclosing class's inherits by qualifier — but not a sibling class's, which file-wide matching allowed.
- **Hover said nothing on `::`, or on the qualifier keyword before it.** `predef`, `global`, `this`, `this_program` and `local` are anonymous tokens with no declaration anywhere, so every hover tier walked past them; hovering one column to either side worked. All five now describe the scope they select, as does `::` itself, which names the inherits it searches. `global::this` — the only way to name the file's own object from inside a nested class, and how Roxen tests whether it is still alive — is described rather than left blank. Across Roxen's `::` sites, hover on the qualifier goes from 30 answered to 53, and on the member from 99 to 107.
- **Eleven globals Roxen injects at startup were missing from the bundled index.** The generator harvested `add_constant` only from `roxenloader.pike` and `roxen.pike`, and four more files inject from a function the startup calls: `cache.pike` (`predef::cache`, which `VFS.pmod` writes — its forwarded `cache_lookup` was indexed while the object they hang off was not), `fonts.pike` (`Font`, `FontHandler`, `get_font`, `resolve_font`, `available_fonts`, `available_font_versions`, `describe_font_type`), `config_userdb.pike` (`AdminUser`), and `etc/roxen_master.pike` (`chroot`, `add_dump_constant`, `Master`). Each was traced to the call that reaches it before being harvested — an injection nothing invokes is not part of the namespace. Signatures come from each file's own declaration, so `get_font` reads `Font get_font(string f, int size, …)` rather than the `add_constant` call. Index goes 1,247 → 1,268 symbols, +12 KB.
- **The provenance note on an injected global named the wrong file.** Every one of them said "injected … by roxenloader", which was true when the loader was the only source harvested and is not true of `chroot` (the master), `get_font` (`fonts.pike`) or `AdminUser` (`config_userdb.pike`). It now says "by Roxen's startup".
- **Dotted Roxen API symbols — over half the bundled index — could not be hovered at all.** `RXML.` and `Roxen.` account for 446 of the index's 719 symbols and are only ever written dotted, but every Roxen lookup went through the bare-name path: the cursor rests on `Tag`, which means nothing on its own, while the entry is keyed `RXML.Tag`. Hovering `Roxen.True` in expression position answered nothing even though the symbol was right there in the shipped index. The module-path hover tier now also tries a dotted Roxen lookup, gated on the file being a Roxen file like every other Roxen-specific tier, so a plain Pike file is still never offered them.
- **A malformed bundled Roxen index failed silently.** `asRoxenIndex` already degraded to an empty index when the shipped `roxen-index.json` did not parse, but said nothing about it — and silence there is indistinguishable from "this is not a Roxen file", which is a long thing for a user to debug. The other three static indices (stdlib, predef builtins, predef autodoc) already reported a failed load; the Roxen index now does too, logged as a warning naming the file. It matters more now that the index has grown to 313 KB and is load-bearing for every Roxen user.
- **A string-literal inherit path was painted as if it were a namespace.** `inherit "other.pike";` names its target with a string literal, and the declaration's name range is that literal, quotes included — emitting a `namespace` semantic token over it repainted a string as a namespace and fought the TextMate grammar, which colours it as the string it is. Found by the new `tools/lsp-audit/client-surface-check.mjs`, which fails on any token landing inside a comment or literal: 592 tokens checked, 1 violation. The path still resolves and still carries a document link; it simply is not a name token, and a bare-identifier inherit is unaffected.
- **A rare crash while hovering was a use-after-free.** `parse()` returns a tree the LRU cache owns, and the cache frees it — on re-parse of the same file, on eviction caused by any other document, on close, and on the memory governor's sweep. Handlers held that tree across `await`s, so a free landing mid-request left them dereferencing a null root. Reproduced through the real hover path: a concurrent edit during the filesystem lookup for a dotted access. Trees that outlive an `await` now take a cheap handle of their own, applied at the five sites that need it — including the one every indexing path funnels through. The audit saw this once in 200,936 requests.
- **`private { … }` no longer shows a syntax error.** Pike's modifier block groups *declarations*; the grammar modelled its body as a statement list, so a nested `protected class` inside one made the parser demand a semicolon that valid Pike does not have. Fixed upstream in tree-sitter-pike and shipped here as a rebuilt WASM; the Roxen 6.1 corpus goes from 10 parse failures to 9, with nothing regressed.
- **Hibernation acted on the wrong index.** The server builds a placeholder index until the editor tells it the workspace root; the hibernation hooks captured that placeholder and kept it, so the cache they saved on idle was empty and written to the wrong path, and the one they cleared was not the live one. Neither errors, so the only symptom was that waking never found a warm cache — hibernation shed the memory and lost the work.

## [0.8.53] — 2026-07-31

### Changed

- **The VSIX no longer ships a copy of the tree-sitter runtime nothing loads.** `web-tree-sitter.wasm` was staged twice, once for the server and once for a client-side syntactic provider that was removed some time ago. The client bundle contains no reference to tree-sitter at all, so every install carried 192 KB — a fifth of the unpacked extension — that was never read. The packaged VSIX drops from 16 files and 1010 KB to 15 and 933 KB. The build now fails if the client starts referencing tree-sitter again while no runtime is staged for it, so the two cannot drift apart silently a second time.

## [0.8.52] — 2026-07-31

### Changed

- **`lsp-probe diagnostics` now reports the compiler's verdict, not the parser's.** It resolved on the first `publishDiagnostics` for a URI, and the server publishes twice — a parse-only pass right after the file opens, then the Pike worker's result — so the tool printed `[]` for every file whose only problem is semantic. `err-undef-class.pike`, whose entire purpose is to inherit a class that does not exist, reported clean.
- **`corpus/files/cross-lib-consumer.pike` compiles again.** It was marked valid in the manifest but failed under stock Pike: `inherit .cross_lib_base.Formatter;` maps the dotted path to a file named `cross_lib_base.pike`, and the file on disk is `cross-lib-base.pike`. A fixture whose whole purpose is cross-file inheritance was testing nothing of the sort.

### Fixed

- **Completion went silent at three ordinary cursor positions.** At column 0 it returned "no completion is possible here" — there is no character before the cursor to read a trigger from, which is not the same as there being nothing to complete. A lone `:` did the same, so nothing was offered after the value type of a mapping (`mapping(string:CacheEntry)`), a ternary's second arm, or a `case` label; only `::` is a trigger, and the two-character check already handled it. And the start of an argument landed in the call-args trigger, which read parameters out of `declaredType` — a field that holds the *return* type for a function declaration, so the argument snippet had never once appeared for a function declared in the file, only for a variable holding a function type. The same defect silently disabled class-constructor snippets, since `create()` is a function declaration too. The `(`-trigger also could not tell a call from a parameter list, so `string color_name(Color c)` offered an argument snippet for the function being declared.
- **Qualified completion never matched anything that parsed.** `A::value()` reaches the handler as an `inherit_specifier` whose text is `A::`, which was compared against inherit *names* — so it only ever worked on a half-typed `Base::`, which does not parse and arrives as a bare identifier. Completion after `global::` (the file scope) and `predef::` (Pike's predefined namespace) was not implemented at all, and bare `::` read only inherits wired to a class in the same file, so an inherit of a cross-file module or a stdlib class offered nothing. The cursor resting *on* the qualifier is also no longer treated as a member position: on the `A` of `A::value()`, the symbols in scope are what apply.
- **Document highlight and find-references were silent on module names, inherit aliases, and anything declared elsewhere.** Both routed through go-to-definition's resolver, which deliberately returns nothing for an inherit or import naming another file so navigation can resolve it cross-file — but highlight wants the occurrence under the cursor, which for `import Stdio;` is the word `Stdio` right there. A renamed inherit had no range recorded for its alias, so `motor` in `inherit "engine.pike" : motor;` matched no position query at all. And a reference this file cannot resolve — a member of an imported module, a macro from an include, `g->greet()` — was read as "no symbol here", when its uses in this file are exactly what a document-local query asks for; they are matched by name *and* receiver, so `a->greet()` and `b->greet()` stay separate symbols. A dotted type now records its member segments too: `Stdio.File` in type position answered nothing while the identical `Stdio.File()` one line over resolved.
- **Hover and go-to-definition were silent on an inherit that names nothing resolvable.** `inherit NonExistentClass;` answered nothing at the one position the server itself hands out as the definition from every use of that name in the file.
- **Member access failed when the receiver was declared in an outer scope.** The lookup searched only the immediately enclosing scope, so a variable declared in a function body was invisible from a nested block, and highlight, references and rename all stopped at the first use.
- **Qualified access resolved to the wrong class on a name collision.** With `inherit A;` and `inherit B;` both declaring `value()`, `B::value()` silently resolved to `A.value` and `B::label()` to nothing at all. The check asked whether the inherited scope's *parent* held a class of that name — but every class body shares the file scope as its parent, so the first inherited scope always matched. This was a wrong answer returned confidently, which no crash or empty-result check could have surfaced.

## [0.8.51] — 2026-07-31

### Fixed

- **A missing Pike binary no longer produces an endless stream of notifications.** The client reset its crash-restart counter the moment the server reported Running, so a server that started and then crashed reset the cap on every cycle: the "give up after three" never fired, the client restarted forever, and each restart re-ran server initialisation and re-showed the "Pike binary not found" notice. The counter is now cleared only once the server has stayed up long enough to call the session healthy, and the decision lives in a unit-tested policy rather than inline in a state-change handler. Separately, AutoDoc extraction logged a warning on every save when Pike was absent — 18 warnings in a 45-second editing session, measured — where the diagnostics path already treated an absent binary as the supported steady state it is. Both paths now share one predicate, so a Pike-less install is quiet after the single notice at startup.
- **`global::name` resolved to the wrong scope.** Pike's `global::` names the file-level scope, but the token is `global` rather than an identifier, so the collector saw no identifier child and fell through to the bare-`::` branch — which means "the first inherited class", the opposite of what the qualifier asks for. In a class that shadows a file-level name, go-to-definition landed on the shadowing member or on nothing at all. Scope resolution also moved to its own module, `scopeRefs.ts`, to stay inside the file-size limit.

## [0.8.50] — 2026-07-31

### Added

- **Behavioural LSP audit harness** (`tools/lsp-audit/`, dev-only, never wired into CI). Boots the real server and fires every declared capability at every declaration and sampled reference across a workspace, gating findings against the Pike compiler in `tools/roxen-lab` so a defect in the source is never reported as a defect in the tool. `bun run audit:sweep`, `audit:triage`, `audit:standalone`, plus `tools/lsp-audit/client-surface-check.mjs`. Its first run is written up in `docs/audits/iteration-7.md`: 208,816 requests across 529 Pike files, zero crashes and zero timeouts, 14 distinct defects.

- **Roxen support.** Roxen WebServer source is Pike, but `#include <module.h>` and the other twelve Roxen headers never resolved, and the `TYPE_*`, `VAR_*`, `MOD_*` and `MODULE_*` families they define were unknown, so Roxen files arrived red. A local installation is now detected — explicit setting, then `pike.json`, then a workspace ancestor, then `/usr/local/roxen*`, highest version winning — and its module, include, and program paths are folded into Pike's, so resolution needed only one genuinely new concept: the `roxen-module://` inherit scheme. A generated index of Roxen 6.1's constants and its Roxen/RXML/module-prototype API ships with the server, so hover and completion work with no Roxen installed at all; a detected installation takes precedence and additionally gives go-to-definition into real sources. On an index-only symbol, go-to-definition returns nothing rather than a path that does not exist on the user's machine.
- **Per-file Roxen activation.** Roxen mode is decided per file, from markers measured against the Roxen 6.1 corpus (a Roxen header include, `inherit "module"`, or `constant module_type = MODULE_*`) covering 143 of the 170 files in `server/modules/`, plus directory inheritance for the 27 `graphics/rimage/plugins` helpers that are Roxen files by location rather than content. `pike.roxen.mode` (`auto`/`on`/`off`) overrides it, and `pike.roxen.path` names an installation explicitly. A plain Pike file in a mixed workspace is offered no Roxen symbol.
- **Roxen lab and corpus tooling.** `harness/roxen-lab/` builds Pike 8.0.1116 and Roxen 6.1 from pinned revisions and exposes a parse oracle that settles whether a construct the grammar rejects is a grammar defect or invalid source. `scripts/roxen-corpus-parse.ts` runs the grammar across the corpus, decoding each file by detected encoding, and tracks the failure count against a committed baseline.

### Changed

- **`harness/` is gone, split by what each part actually is.** It held three unrelated things under a name that said "test scaffolding": the Pike runtime the server ships and spawns, dev-only introspection oracles, and a test root parallel to `tests/`. That is what let the runtime go missing from three distributions unnoticed. Now: `server/pike/` (shipped runtime), `tools/pike-oracle/` (dev-only ground-truth tooling and its snapshots), `tools/roxen-lab/`, and `tests/tooling/` for the tests that lived under `harness/__tests__`. The VSIX also stops shipping `introspect.pike` and `resolve.pike`, which it had been copying with a `harness/*.pike` wildcard. Script renames: `harness:*` → `oracle:*`, `test:harness` → `test:tooling`.

### Fixed

- **The Pike worker reached no distribution but the VSIX.** `worker.pike` lived in `harness/`, and the standalone, npm, tarball and binary builds all copied what looked like product and skipped what looked like tests. Without it the server silently degrades to tree-sitter only — no compiler diagnostics, no `typeof`, no `resolve`, no autodoc — and says so once, to the log, on the first request that needed Pike, so nothing ever failed. The compiled binary was worse: it resolved the worker against a path baked in at build time, so it worked on the build machine and nowhere else. All four distributions now carry it, the binary embeds it the way it already embedded the WASM blobs, and `check-standalone.mjs` asserts it is there.

- **Declarations in a `for` condition no longer show as syntax errors.** `for (keys; string key;)` is valid Pike — declarations are legal in any condition position, with or without an initialiser — but the grammar put the name in an `ERROR` node. Fixed upstream in tree-sitter-pike and shipped here as a rebuilt WASM; the Roxen 6.1 corpus goes from 11 parse failures to 10, with nothing regressed.
- **Named class expressions no longer show as syntax errors.** `Write_back wb = class Write_back { … };` and `lock = class lambda17 { … }();` are valid Pike — one class production, reached from expression position — but the grammar put the name in an `ERROR` node. Fixed upstream in tree-sitter-pike and shipped here as a rebuilt WASM; the Roxen 6.1 corpus goes from 14 parse failures to 11, with nothing regressed.
- **`lsp-probe` decoded every file as UTF-8.** Probing an ISO-8859-1 file replaced each high byte with a replacement character and shifted every position the tool printed, which is exactly the discrepancy it exists to investigate. It now decodes the way the server does.

- **Every LSP position on a line with a non-ASCII character before it was wrong, in both directions.** The position converter was built on the premise, stated in its own header, that tree-sitter emits UTF-8 byte offsets — but web-tree-sitter 0.26 indexes JS-string input in UTF-16 code units, exactly what LSP already requires. Every conversion therefore corrupted an already-correct value: emitted ranges shifted left by one per non-ASCII character preceding the token on its line, and incoming position lookups (hover, go-to-definition, Ctrl+click) shifted right onto a different node entirely. `positionConverter.ts` and `offsetMap.ts` — a second implementation of the same false premise — are both deleted, and the 51 call sites across 18 files that used them now pass positions through unconverted. The persisted cache format bumped to 3 so a cache built under the old, corrupting conversion cannot silently reintroduce the drift.
- **Pike source not encoded as UTF-8 was decoded as UTF-8 anyway, corrupting the text and every position derived from it.** Pike source predating universal UTF-8 is commonly ISO-8859-1 — 241 of the 442 files in the Roxen 6.1 corpus are — and every disk read hardcoded `"utf-8"`, substituting U+FFFD for each high byte and manufacturing exactly the non-ASCII characters the position drift above tripped on. `decodeSource()`/`readSource()` now resolve an explicit `#charset` directive, then valid UTF-8, then fall back to ISO-8859-1, which cannot fail — every byte sequence is valid Latin-1 — routed through the five production reads that load Pike source from disk. The `#charset` scanner matches Pike's own semantics rather than a naive regex: it ignores a directive inside a comment or string literal or a char literal (`'/*'` no longer misreads as opening a block comment), and it models Pike's backslash-newline line-splicing, so a directive spliced onto a continuation line is correctly not honoured while an ordinary code line's splice still leaves the next line eligible. `iso-2022` is aliased to `iso-2022-jp`, the label Roxen's own `japanese.pike` needs; a leading UTF-8 BOM is stripped consistently on every decode path, where it previously survived as three phantom leading characters on some of them; and a declared charset this runtime cannot honour is now surfaced rather than silently swapped for the sniffed one with no signal. Checked against the real `pike` binary (8.0.1116) as oracle on every case: 19 of 19 agree.
- **`textDocument/documentLink` never resolved against the real workspace.** `registerDocumentLinkHandler` captured the module resolver by value when the server registered its handlers, before the `initialize` handshake replaces the placeholder `WorkspaceIndex` (workspace root `/tmp/unused`, no detected Pike paths) with the real one built from `pike --show-paths`. Every link request therefore resolved against the placeholder for the life of the connection — `#include <stdio.h>` returned no link even though `stdio.h` exists in Pike's real include directory. The handler now reads the resolver through a thunk at request time, the same fix already applied to `server.ts`'s definition/hover/completion handlers for the identical bug in [0.8.49].

- **`documentHighlight` returned nothing for a symbol used once.** A guard bailed out whenever the symbol had no references beyond its declaration — but the declaration is itself an occurrence, and LSP asks for every highlight at the position. The guard was redundant with the function it called, which already returns nothing when it finds nothing, so it only ever suppressed the case it got wrong. Measured across the Roxen 6.1 tree and the semantic corpus, this was 4,242 of 6,886 finding instances.
- **`prepareRename` reported the declaration's range instead of the cursor's.** Clients use that range to pre-select the text being renamed, so invoking rename from a reference highlighted the wrong span — for every symbol, in every file. The worst case: on `this`, the position resolved to the enclosing class, and the editor offered to rename that class. Accepting it would have rewritten a class the user never pointed at. The declaration is still what decides renameability and supplies the placeholder; the range now comes from the occurrence under the cursor, and a position that is not an occurrence is declined.
- **Renaming through an `inherit` or `import` clause corrupted the file.** The clause names a class it does not own, so the edits landed on the clause and not the declaration — or the reverse — leaving source that no longer compiles. Both `prepareRename` and `textDocument/rename` now decline it, because a client is free to skip the former and the latter is the destructive one. Renaming the class itself is unaffected.
- **The qualifier of a scoped access resolved to nothing.** In `A::value()`, the member after `::` resolved but the `A` before it was never recorded as a reference at all, so definition, declaration, references, hover, completion and document highlight all returned nothing there. Six capabilities, one missing reference.
- **Members reached through a subscript resolved to nothing.** `variables[var]->set(...)` looked the member up on the container's type — a class literally named `mapping(string:Variable.Variable)` — rather than on what the container holds. Both the reference table and the query-time resolver now use the element type. Module-qualified element types (`mapping(string:Stdio.File)`) still do not resolve; that needs cross-module type resolution and is tracked in the audit.

## [0.8.49] — 2026-07-16

### Added

- **Efun signature help.** `write()`, `sprintf()`, and the other efuns live in the predef indexes rather than the stdlib autodoc index, so signature help never found them. Their raw type descriptors now become one overload per `function(args : ret)` alternative, with markdown docs, and the active overload is picked to fit the argument the cursor is on.
- **Hover on type names.** `Stdio.File f` hovered on the type showed nothing. The dotted path ending at the cursor is now resolved: static stdlib entries supply class docs, workspace modules render as `module X (defined in …)`, and types the static index lacks (e.g. `String.Buffer`) fall back to the worker's runtime resolve.
- **Definition and hover on module names.** `Util` in `.Util.double_it` opens `Util.pmod`; `Stdio` opens the stdlib `module.pmod`. Worker-reported source locations are offered only when the file exists locally — C-implemented symbols report the path Pike was built from on a foreign machine.
- **Inherit aliases.** Hover on `base` in `inherit Vec : base` renders the inherit it names; definition jumps to the inherit declaration.

### Changed

- **Symbol collection now walks trees with a tree-sitter cursor, halving server memory on real code.** The generic descents materialized a JS wrapper object (plus a children array) for every node, so data-heavy files exploded: one 216KB stdlib table file parses to 378,513 nodes and cost ~117MB of allocator high-water per symbol-table build — for a table of 52 declarations. The cursor walks inside WASM and materializes a node only when its type is actually dispatched. Opening Pike's own stdlib (561 files, largest first, 50 open) took the server from 800MB RSS — over budget, and unrelievable because open files are exempt from demotion — to 391MB; hover on large stdlib files is ~4x faster; symbol tables are byte-identical.
- **Neovim and Helix get the same V8 memory flags VSCode always had.** The VSCode client launches the server with `--max-old-space-size` and `--expose-gc`; editors running `bin/pike-language-server` directly got neither, so their bursts ran uncapped and the memory governor's forced-GC relief could never fire. The launcher now re-execs Node once with the client's exact cap formula (default budget 512MB, overridable via `PIKE_LSP_MEMORY_BUDGET_MB`); skipped under Bun or when the caller passes its own Node flags, with signals and the exit code mirrored so editors still manage a single process.
- **The blob-size policy now exempts the generated stdlib index.** `server/src/data/stdlib-autodoc.json` is ~1.6MB of extracted AutoDoc for Pike's whole stdlib and has been over the 1MB limit since it was added — no PR had modified it since the policy landed, so nothing had tripped it. It is exempted by exact path rather than by raising `BLOB_SIZE_LIMIT` globally, which would wave through the accidental blobs the policy exists to catch.
- **`scripts/` is now type-checked**, closing the last gap of the kind that let `tests/` rot: the root `tsconfig.json` covered neither, so 21 errors had accumulated across the two script files, including the broken import above.

### Fixed

- **Pike's relative module syntax (`.Util`) never resolved anywhere in the server** (oracle-verified against pike 8.0.1116). The resolvers split `.Util` on dots and searched for an empty first segment, returning null for every relative path — a leading dot now restricts the search to the current file's directory, matching `master.pike`. Dotted inherit paths (`inherit .Util.Counter`) looked for a file called `Util.Counter.pmod` instead of walking segments; inheritance wiring matched the target class against the full path text instead of its final segment, so it could never find `Counter` (or picked the file's first class); and expression member access (`.Util.double_it`) bailed when the LHS resolved to no declaration — it now resolves the LHS as a module file, indexing it on demand. Definition, hover, references, and rename all work through relative paths now. Also, definition/hover on a member access only matched when the cursor sat on the member's first character; it now range-matches.
- **Definition, hover, and completion handlers were frozen onto the empty placeholder index.** The handlers captured `ctx.index` by value at registration time, which runs before `initialize` swaps in the real workspace and stdlib indexes — so every future request saw an index with no files and no on-demand indexing, silently degrading cross-file and stdlib resolution to same-file-only behavior. The handler contexts now read the live index at request time.
- **Object-member completion offered the parent module's functions.** `String.Buffer buf; buf->` completed to `implode_nicely`, `capitalize`, and the rest of the `String` module — none of which exist on a Buffer object (oracle-verified against `indices(String.Buffer())`) — because the static lookup fell back to the parent module's children when it had no entry for the exact type. The bogus items also starved the runtime fallback that would have enumerated the real members. The lookup is now exact-FQN only, letting the runtime fallback return the true member set. Also deletes a dead, drifted duplicate of the member-completion strategies that carried the same bug.
- **The npm publish job read the wrong secret name.** It read `secrets.NPM_TOKEN`, but the repository secret is named `NPM_SECRET` — the guard would have refused every publish.
- **Foreach loop variables were modelled as function parameters.** `foreach(nums; int i; int val)` declares locals scoped to the loop, not arguments to a call, but the collector filed them under `kind: 'parameter'`. Two consequences: the linter said "Parameter 'i' is unused", which is simply the wrong noun; and it filed them under the unused-**parameter** rule (P3002), so switching off unused-parameter warnings — which people reasonably do, since a signature can force an argument you never read — silently switched off unused-loop-variable warnings too. Those are different problems: an unused parameter is often unavoidable, whereas Pike lets you omit a foreach index entirely, so the advice is actionable. Loop variables are now `kind: 'variable'` and report as `Variable 'i' is unused` (P3001). Real function parameters are unaffected — they come from a separate collector.
- **`scripts/build-stdlib-index.ts` could not run at all.** It imported `parseXml` and `XmlNode` from `autodocRenderer`, which consumes both from `xmlParser` but never re-exported them, so the script threw `SyntaxError: Export named 'parseXml' not found` on load. Nothing type-checked `scripts/`, and nothing referenced the script, so it rotted unnoticed. It now imports from `xmlParser` and runs.
- **Stdlib hover and completion were serving docs from a stale index.** `server/src/data/stdlib-autodoc.json` had drifted from the generator that produces it, because that generator had been broken and unrunnable. Two defects surfaced on repairing it. `renderAutodoc` returned null whenever a symbol had no signature of its own, so every doc-only class and module — 335 of them, e.g. `Arg.Options` ("The option parser class that contains all the argument objects") — was dropped from the index and hovered as nothing; it now renders those, and only gives up when there is no documentation at all. Separately the committed index predated the current renderer and flattened `@example` blocks into unreadable run-on prose: `Arg.parse`'s argument-syntax table rendered as `--foo -> "foo":1 --foo=bar -> "foo":"bar" -bar -> ...` on one line, where it is now a fenced code block with its layout intact. The index is regenerated: 68 entries gain properly formatted examples, 77 symbols are added, none are lost.
- **The stdlib index generator could silently shrink the index.** It had already dropped 335 symbols without complaint, and a smaller index only shows up as quieter hovers. It now refuses to write an index that lost symbols relative to the committed one, naming what went missing, and requires `--force` to override.
- **`scripts/manifest.ts` type annotation described data that never existed.** `CATEGORY_PATTERNS` was annotated as an array of objects while being populated with — and destructured as — tuples.

## [0.8.48] — 2026-07-16

### Added

- **Install without building anything — three ways.** Previously the only route
  for Helix, Neovim, and other LSP clients was to clone the repository and build
  from source. Each artifact below is built and verified by CI, and attached to
  the GitHub Release:
  - **Native binaries** for linux-x64/arm64, darwin-x64/arm64, and windows-x64.
    A single self-contained executable requiring **no runtime at all** — no
    Node, no Bun. It embeds its own tree-sitter grammar and stdlib index.
  - **npm package** — `npm install -g pike-language-server`, runs on Node 18+.
    Published with no runtime dependencies and no install scripts; everything is
    bundled.
  - **Standalone tarball** — extract and point your editor at `server.js`; runs
    on Node 18+ or Bun.
- **`check:distributions`** — builds each artifact and drives all 13 LSP
  features against it *from outside the repository*, so an artifact that only
  works inside a checkout fails CI. Runs as a matrix job on every PR.
- **Step-by-step [Helix installation guide](docs/helix-installation.md)** —
  install, build, configure, verify, syntax highlighting, and troubleshooting,
  verified end-to-end against Helix 25.01.1.
- **`check:standalone` and `check:helix` CI guards** — the first asserts the
  standalone bundle answers an LSP `initialize` over stdio (via both the
  documented command and the `bin` wrapper) and exits cleanly on
  `shutdown` + `exit`; the second drives all 13 supported LSP features using
  Helix's real client capabilities and asserts they return actual results.
  Nothing previously exercised the standalone build, which is how a bundle that
  could not start shipped unnoticed.

### Changed

- **`tests/` is now type-checked.** The root `tsconfig.json` excluded it, so roughly ninety type errors had accumulated unseen — including a formatting harness that built an invalid handler context (every request threw and returned `null`, which several tests asserted as correct behaviour), `ModificationSource.didOpen` references that silently evaluated to `undefined` on a field the server branches on, an incomplete `BuildIndex` mock missing `resolveInclude`, and two fixture modules that would have thrown `ReferenceError` had anything called them (both were unused duplicates of logic already inlined elsewhere, and are deleted).
- **`bun run test:fast` runs the suite in parallel (106s to ~41s), opt-in.** The default `bun run test` stays serial and single-process **on purpose**: `--parallel` implies `--isolate`, and a shared process is what catches cross-file pollution. Two of the defects fixed above — the mutable `DEFAULT_RESOURCE_CONFIG` singleton and `getExternalLookup` ignoring its arguments — were caught precisely because one test's global mutation broke a later test. The server is a single long-lived process, so that bug class is real in production; isolation would have hidden both. `test:fast` is for local iteration, not a gate. It excludes the latency benchmarks from the parallel phase (under load they measure CPU contention, not the server) and uses 4 workers rather than one per core (wall time is bound by the two slowest files, so extra workers buy nothing and their contention trips bun's 5s per-test timeout).
- **`unbounded-map-set` quality gate now identifies long-lived containers
  instead of pattern-matching whole files.** It flagged 16 files whose Maps and
  Sets were function-local or fixed constant tables, while its variable-name
  capture was broken such that a real class-field leak went undetected. It now
  reports a violation only when a container is long-lived (module scope, class
  field, or `this.x =`), grows at runtime, and has no eviction — and emits a
  failure, matching the `blocking` severity its own rule catalog declares.

### Removed

- **Dead activity tracking on `ResourceStateTracker`.** Its open-document count and activity timestamps had no callers and could only ever read zero — `HibernationManager` owns that state and is wired to the request and document paths. A second, unwired copy of a fact is a trap for whoever consults it next.
- **The pike-fmt `postinstall` workaround.** `scripts/postinstall-pike-fmt.js` symlinked `web-tree-sitter.wasm` into pike-fmt's `dist/`, and `scripts/fmt.sh` set `PIKE_FMT_WASM` to route around a broken asset lookup. Both existed because the published pike-fmt package could not locate its own wasm; that is fixed upstream in pike-fmt v0.1.10 and the dependency is bumped.

### Fixed

- **Hover lost the signature whenever the AutoDoc XML cache was cold.** A `//!`-documented symbol rendered as bare prose with no `pike` code block — no signature, no type. The Tier 2b comment fallback marked its result `isAutodoc`, which `formatHover` reads as "the documentation already embeds the signature"; that is true of the Tier 1 XML render but not of `renderAutodocLines`, which emits comment prose only (it strips `@decl`). Hover now shows the tree-sitter signature alongside the comment text whenever the extractor is unavailable or the cache has not warmed.
- **A test could corrupt the server's default configuration.** `DEFAULT_RESOURCE_CONFIG` was an exported mutable object aliased directly into `ServerContext.resourceConfig`, so anything mutating the live config in place rewrote the process-wide defaults that `parseResourceConfig` reads for fallback values. The defaults are now deep-frozen, the context owns a fresh config, and `ignoreGlobs` is no longer handed out by reference.
- **Semantic tokens could classify symbols from the wrong stdlib index.** `getExternalLookup` built its predef/stdlib name sets from whichever index arrived first and then ignored its arguments on every later call, so a caller passing a different index silently received the first one's answers. `resetExternalLookupCache()` existed to paper over this and had no callers. The sets are now memoised per index object and self-invalidate; the reset function is gone.
- **Renaming a class left dangling return types on its prototypes.** `Dog getDog();` — a legal Pike forward declaration — was mis-parsed as a bare identifier plus an expression statement, so the function was never declared and the return type was never a reference. Fixed upstream in tree-sitter-pike v1.3.3 (`function_decl` now carries the same `prec.dynamic(2)` as `variable_decl`); the vendored wasm is updated.
- **`workspace/symbol` ignored the client's `workDoneToken`.** A client that asked for progress on a symbol query got none, so lazy global indexing appeared to hang with no indicator. The server now reports `begin`/`end` on the client-supplied token per LSP 3.15, with `end` sent from a `finally` so a failed query cannot strand the indicator.
- **The standalone bundle was not self-contained: any copy of it outside the
  repository was dead on arrival.** `vscode-languageserver` and friends were
  marked external, so `server.js` still imported them from `node_modules` at
  runtime; it only ever worked because Bun found the checkout's own
  `node_modules` by walking up. Copied anywhere else — which is exactly what a
  tarball or npm package is — it died with `Cannot find module
  'vscode-languageserver-protocol/lib/common/api'`. Only `vscode` itself (the
  extension-host API) is external now.
- **The standalone bundle could not run on Node at all**, only Bun. esbuild's
  ESM output cannot satisfy the dynamic `require()` inside web-tree-sitter's
  emscripten glue, so Node died with `Dynamic require of "fs" is not supported`.
  A `createRequire` banner fixes it; the bundle now runs on both, which is what
  makes the npm package viable without Bun.
- **`bin/pike-language-server` hard-required Bun** — it spawned a `bun` child
  process, so `npx pike-language-server` was broken for Node-only users. It now
  loads the server in-process on whichever runtime started it.
- **The standalone server could never start, so Helix, Neovim, and every other
  non-VSCode LSP client were broken.** Two independent faults: the standalone
  bundle was built from `server/src/server.ts`, which is a library and
  deliberately never calls `connection.listen()`; and the server only began
  listening when `PIKE_LSP_STDIO=1` was set, which only the VSCode client did.
  The documented command (`bun standalone/server.js --stdio`) therefore started,
  read no env var, and exited 0 in silence. The bundle is now built from
  `main.ts`, and `--stdio` — the flag every other LSP client passes — starts the
  server. `bin/pike-language-server` sets the env var so `--socket=` and
  `--node-ipc` invocations keep working.
- **Helix setup instructions never worked.** The published `languages.toml`
  omitted `scope`, which makes Helix reject the *entire* user language config,
  and `file-types`, without which Helix never recognises a `.pike` file. The
  syntax-highlighting section claimed copying `highlights.scm` was sufficient;
  Helix also needs a compiled tree-sitter grammar or it loads no parser at all.
- **Neovim configuration was silently ignored.** The documented `settings = {…}`
  block is delivered via `workspace/configuration`, which this server never
  requests — it reads `initializationOptions` only. Use `init_options`. The
  `root_dir` snippet also called `lspconfig.util.find_git_ancestor`, which no
  longer exists in current nvim-lspconfig.

## [0.8.47] — 2026-07-10

### Added

- **Standard-library completion and hover now cover types the pre-built index
  misses** — completing a member of a variable whose declared type is a Pike
  stdlib class that isn't in the static index (e.g. `Image.Image`,
  `Protocols.HTTP.Session`) now falls back to the live Pike introspection worker
  and lists its real runtime methods and constants. Hovering a member of a
  stdlib-typed variable (`Stdio.File f; f->open(...)`) now resolves the precise
  qualified symbol (`predef.Stdio.File.open`) and shows its actual signature and
  documentation instead of nothing. Both paths only run when the static index
  comes up empty, so the common completion path is unchanged, and both degrade
  silently when Pike/pike-introspect are unavailable.

### Changed

- Internal refactor of the declaration collector (`collectSimpleDecl`) to stay
  within the project's function-size limit; behavior is unchanged (covered by
  the diagnostic golden files).

### Fixed

- **Runtime symbol resolution (`resolve`) was silently broken end to end** —
  three independent faults meant the worker's `resolve` method never returned
  data, so the feature above could never have worked: the server looked for the
  introspection module at `modules/Introspect/src` while current `pmp` installs
  it as `modules/pike_introspect/src`; the worker reached submodules via runtime
  `->` indexing, which returns 0 in Pike (it must resolve the full dotted path,
  `master()->resolv("Introspect.Discover")`); and the result validator threw on
  a `null` source location — which pike-introspect emits for inner classes such
  as `Protocols.HTTP.Session.Cookie` — discarding the entire otherwise-valid
  result. All three are fixed.
- **A user-defined function that shares a name with a predef builtin** (e.g. a
  local `int write(int x)`) now shows its own signature on hover instead of the
  builtin's documentation.
- **Server no longer runs out of memory / crashes on large projects or with
  multiple windows open** — the memory governor's relief action (dropping
  symbol tables for non-open files) was latched to the rising edge of the
  pressure threshold, so it fired **once** and then went silent for the rest of
  the process's life (resident memory rarely falls back below the recovery
  threshold after a GC). Files opened afterward grew the heap unbounded toward
  the `--max-old-space-size` hard cap until V8 aborted the process. Relief is
  now level-triggered — it re-runs on every check while usage stays above the
  demotion threshold — and the check interval dropped from 60s to 10s so a fast
  climb is caught before the cap. The client-facing "degraded" notification
  stays edge-triggered (one message per episode).
- **Stale cache-refresh failures were counted as successes and swallowed** —
  a parse/upsert error while refreshing a changed-on-disk cache entry was
  silently discarded and still tallied as "reindexed"; it is now logged.
- **External-editor syntax highlighting was completely broken** — the
  `queries/highlights.scm` that `docs/other-editors.md` tells Helix and
  Neovim/nvim-treesitter users to copy still referenced grammar node types that
  no longer exist (`call_expression`, `function_definition`,
  `prepreprocessor_directive`, `primitive_type`, `binary_expression`, …). A
  tree-sitter query with unknown node types fails to compile in full, so those
  editors rendered no highlighting at all. The query is regenerated against the
  current grammar (v1.3.x) and a test now compiles it against the bundled
  grammar so it cannot silently drift again. Removed the unused duplicate
  `server/src/highlights.scm`.

## [0.8.46] — 2026-07-09

### Added

- **Operators are highlighted** — the adopted grammar didn't color operators at
  all. Arrow (`->`), scope resolution (`::`), and arithmetic/logical/assignment
  operators are now `keyword.operator`, so they get your theme's operator color
  instead of the default foreground.

### Fixed

- **Exported top-level variables are no longer falsely flagged as unused** — the
  unused-variable lint reported any file-scope variable with no *local* reference,
  which polluted every module/library/included file (its globals are used by
  importers/inheritors, not within itself). Declarations now carry their Pike
  modifiers, and a file-scope variable is only flagged when it is `private` (the
  one visibility that is provably file-local); `public`/`protected`/unmarked
  globals are left alone. Locals inside functions are still linted as before.

## [0.8.45] — 2026-07-09

### Added

- **Declaration names and type references are now highlighted** — the adopted
  grammar colored keywords, calls, builtins, and modules but left declared names
  and type references plain ("Other"). The grammar now colors:
  - **class / enum declaration names** and **uppercase type references** (`Widget`,
    `Foo bar;`, `Widget w = …`) as `entity.name.type.class`;
  - **constant declaration names** (`constant int MAX = …`) as `constant.other`,
    while keeping the declared type colored;
  - **inherit / import module paths** as `entity.other.inherited-class`;
  - **variable / field / parameter declaration names** as `variable.other`.

  All standard TextMate scopes, resolved by your theme (no hardcoded colors). Note
  that some themes — e.g. Ayu Mirage — deliberately render `variable` as the editor
  foreground, so plain locals stay uncolored there by the theme's own choice, while
  classes, types, and constants are colored.

## [0.8.44] — 2026-07-09

### Changed

- **New, much richer Pike TextMate grammar** — replaced the hand-written grammar
  with one adapted from the mature `poppa/pike-for-sublime` lineage (via
  `GwennKoi`/`undeadfish` `vscode-pike-lang`), then extended with builtin-function
  and module-name lists generated from the installed Pike 8.0 reference (autodoc).
  It now colors:
  - **member and scope-resolved method calls** — `o->read()`, `Stdio.File()`,
    `this->helper()`, `::process()` — which the old grammar left plain;
  - **~180 `predef::` builtins** (`sizeof`, `sprintf`, `werror`, `indices`, …) as
    `support.function.builtin`;
  - **64 top-level stdlib modules** (`Stdio`, `Protocols`, `String`, `Array`, …) as
    `support.class` — which even the upstream grammar leaves uncolored.

  With semantic highlighting off by default (0.8.43), this grammar is now the
  primary coloring layer, so the added coverage is what you see. All colors come
  from standard TextMate scopes resolved by your theme — no hardcoded colors.

## [0.8.43] — 2026-07-09

### Changed

- **Semantic highlighting is now off by default for Pike (the gopls route)** —
  following gopls (`ui.semanticTokens: false`), the TextMate grammar is the default
  coloring layer and semantic tokens are opt-in. On themes with a sparse semantic
  palette (e.g. Ayu Mirage, which renders the `variable` token as the default
  foreground) the semantic layer overrode the grammar's colors inconsistently;
  making it opt-in removes that class of surprise and keeps coloring theme-agnostic.
  Turn it on per language to get the accuracy the grammar cannot provide — colored
  parameters, member-vs-field distinction, and cross-file-aware coloring:

  ```json
  "[pike]": { "editor.semanticHighlighting.enabled": true }
  ```

## [0.8.42] — 2026-07-09

### Fixed

- **Constants no longer lose their color under semantic highlighting** — the
  `variable.readonly` scope fallback led with `variable.other.constant`, which a
  theme's broad `variable` rule matches, so constants collapsed to the plain default
  foreground before the fallback ever reached the `constant.*` scopes the theme
  actually colors (e.g. on Ayu Mirage, `constant NAME` went to `#cccac2` instead of
  the theme's constant color). Reordered the fallback to lead with `constant.other` /
  `constant.language`, so a `constant` declaration keeps a real color. Completes the
  0.8.40 readonly-fallback fix.

## [0.8.41] — 2026-07-09

### Added

- **Include paths and disabled blocks are highlighted** — `#include <stdio.h>`
  and `#string "…"` now color the target as a string (like C), and `#if 0 … #endif`
  branches are greyed like comments. The disabled region stops at `#else`/`#elif`/
  `#endif`, so a live branch keeps its normal coloring.

### Changed

- **Semantic highlighting is left to the theme (theme-agnostic)** — the extension
  no longer forces `editor.semanticHighlighting.enabled: true`; it now defaults to
  `configuredByTheme`. Forcing it on whited-out identifiers under themes that don't
  define semantic-token colors (e.g. Ayu Mirage): the server's semantic tokens
  overrode the theme's TextMate colors with the plain default foreground about a
  second after opening a file. Themes that opt into semantic highlighting still get
  it, colored by the theme (or via our `semanticTokenScopes` fallbacks); others keep
  their comprehensive TextMate grammar coloring.

### Fixed

- **Typed constants are named correctly** — `constant int FOO = 1;` (at file scope
  or inside a class) previously registered a symbol named after its *type* with the
  real name lost to a parse-error node, which mislabeled the type keyword and broke
  hover, go-to-definition, and rename on the constant. The collector now recovers the
  real name regardless of which identifier the grammar mis-parses.
- **`variable.mutable` / `variable.readonly` no longer fall back to plain text** —
  their `semanticTokenScopes` lists now end in real, widely-themed scopes
  (`variable.other.pike`, `variable`), so a theme with no rule for those modifiers
  colors them like a normal variable instead of the editor's default foreground.

## [0.8.40] — 2026-07-08

### Fixed

- **`# "…"` and `# string "…"` no longer flagged as errors** — updated the
  tree-sitter-pike WASM to **v1.3.1**, which accepts horizontal whitespace
  between `#` and the string delimiter in hash-strings and string includes
  (Pike compiles these identically to `#"…"` / `#string "…"`). Previously the
  parser produced an `ERROR` node, surfacing a spurious diagnostic.
- **Phantom "unused" warnings in `.h`/`.inc` headers** — the unused-symbol lint
  no longer flags file-scope declarations in header fragments. Headers exist to
  be `#include`d, so their top-level declarations are the export surface for the
  includer, not dead code. Locals inside functions in a header are still linted.
- **Constants keep their color under semantic highlighting** — added a
  `variable.readonly` semantic-token scope fallback so `constant` declarations
  fall back to a constant color instead of a plain `variable` when the active
  theme has no semantic rule for readonly variables.
- **Configured include/module/program paths no longer discard auto-detected
  ones** — `pike.languageServer.includePaths` (and the module/program
  equivalents) are now *prepended* to the auto-detected Pike paths, as
  documented, instead of replacing them. Adding a custom include directory no
  longer silently breaks resolution of system headers such as `<stdio.h>`.

## [0.8.39] — 2026-07-07

### Added

- **Updated tree-sitter-pike WASM to v1.3.0** (from v1.2.2), which reaches **100% (624/624)** installed-distribution parse rate. New coverage: macro invocations that take statement arguments (`RUN_MAYBE_BLOCKING(cond, 0, 1, MSG("…"); return 0;)`), `modifier`-qualified local function declarations inside a block, and preprocessor conditionals that split a single expression into alternative fragments (`x = #if A … #else B … #endif y`).
- **Autodoc markup highlighting** — `//!` and `/*! … */` autodoc comments, plus shebang lines, `#line`, and `#define` macro names are now highlighted.
- **Autodoc skeleton snippet** — typing `//!` offers a completion that expands to an autodoc doc-comment skeleton.

### Changed

- **Enter keeps indentation** — the client enables `editor.autoIndent` so pressing Enter preserves the current indent level.
- Bumped `vscode-jsonrpc` to 9.0.1.

## [0.8.38] — 2026-07-07

### Added

- **Go to Type Definition** (`textDocument/typeDefinition`) — jump from a variable to the class that defines its type, resolved same-file, qualified, and cross-file.
- **Go to Declaration** (`textDocument/declaration`) — aliased to definition (Pike has no header/prototype split).
- **Semantic tokens delta** — the server now advertises and serves `textDocument/semanticTokens/full/delta`, sending only the changed slice of the token array instead of the whole file on every keystroke.
- **Range formatting** (`textDocument/rangeFormatting`) — "Format Selection" now works (whole-document fallback, since pike-fmt is document-level).
- **Diagnostic related information** — unreachable-code warnings now link back to the `return`/`break`/`continue` that makes the code dead.
- **sprintf/format-specifier highlighting** inside strings (`%d`, `%O`, `%-20s`, `%.2f`, `%{…%}`) plus backslash line-continuation, guarded against prose false positives.
- **Truncation notice** — when a file exceeds `maxNumberOfProblems`, a visible notice replaces the previously silent drop.
- **`scripts/bump-version.sh`** — sets the template/release version across all six files that record it and rolls the CHANGELOG in one step, so a release cut can't drift.

### Changed

- **Completion auto-triggers on `->` and `::`** — added `>` and `:` to the trigger characters so member and inherit-scope access pop IntelliSense (the engine already disambiguated these).
- **Unused variables/parameters and unreachable code are tagged `Unnecessary`** — editors now fade them grey.
- **Code lenses resolve lazily** — reference counts are computed only for the lenses the client renders; unreferenced functions now show "0 references" (as in TypeScript/C#) rather than being hidden.
- **Signature help re-triggers on `,`** so the active parameter updates while the popup is open.
- **Modernized the README** (which renders on the Marketplace page): user-facing first, accurate counts (90-file corpus, ~490 Pike tests, 5,500+ stdlib symbols), curated configuration table, and dev/test detail moved to links. Replaced the broken Marketplace version badge — shields.io's `visual-studio-marketplace` badge type is retired — with a GitHub-release badge labelled "marketplace", which is accurate because the release workflow now publishes the same version to GitHub and the Marketplace.
- Dropped the inaccurate "supports pull diagnostics" README claim; the server is push-only by design (version-gated supersession + cross-file propagation).

## [0.8.37] — 2026-07-07

### Added

- **VS Code Marketplace publishing.** `release.yml` now publishes the extension to the Marketplace when a GitHub release is published, using the `VSCODE_MARKETPLACE_TOKEN` secret (`vsce publish --packagePath …` on the exact VSIX attached to the release, so both artifacts are identical). Release builds pass `build-vsix.sh --release` to produce a clean `X.Y.Z` version, which the Marketplace requires; local builds keep the unique `-buildNNNNNN` suffix so you can tell you're running the build you just made.

### Removed

- **Dead `scripts/release.sh`.** It depended on `.omp/skills/cut-release/scripts/{update_changelog.py,preflight.sh}`, removed in #146, so it could not run. Nothing in CI referenced it.

## [0.8.36] — 2026-07-07

### Fixed

- **Packaged VSIX version now tracks the release version.** `build-vsix.sh` read the version from `extension.package.json`, which manual release cuts had left frozen at `0.8.32` — so the VSIX attached to the `v0.8.33`–`v0.8.35` releases was mislabelled `0.8.32-build…`. The VSIX version is now derived from `.template-version` (the single source of truth every cut bumps and the git tag mirrors), and `release.yml` now fails the release if the tag does not match `.template-version`. `extension.package.json` and `package.json` were also reconciled from the stale `0.8.32` to the current release version.

## [0.8.35] — 2026-07-07

### Changed

- Bumped `pike-fmt` to `^0.1.9`, which formats large files in linear time (~20× faster on big files) with byte-identical output. Reformatted `corpus/files/enum-basic.pike` to match the newer formatter's corrected switch/case indentation.

## [0.8.34] — 2026-07-07

### Added

  - `#include "file.h"` and `#include <file.h>` now contribute the included
    file's top-level symbols to the including file. Declarations (functions,
    variables, constants, classes, typedefs) and `#define` macros from a header
    appear in completion and hover, and go-to-definition jumps into the header.
    `#define` macros are modeled as first-class symbols (object-like and
    function-like).

### Changed

  - `#include` and relative `inherit`/`import` string paths now resolve outside
    the workspace root — e.g. from `a/b/c/file.pike`, `#include "../defs.h"`
    resolves to `a/b/defs.h` — matching how the Pike compiler resolves them
    relative to the including file. Non-source system files reached by upward
    traversal (e.g. `/etc/passwd`) remain refused. Document links and
    go-to-definition follow the same resolution, and editing an included header
    refreshes the files that include it.
  - `buildSymbolTable` now requires the source text the tree was parsed from and
    fails fast when it is missing, instead of silently producing a symbol table
    with wrong character offsets.

## [0.8.33] — 2026-07-07

### Added

  - Interactive type queries (`typeof`) and symbol resolution (`resolve`) are now
    memoized in bounded LRU caches on the Pike worker. Hovering or completing on
    the same variable no longer recompiles the whole file via `compile_string`
    every time — repeated queries on unchanged content are served from memory.
    Only successful results are cached, and the caches are cleared whenever the
    worker stops or restarts so a fresh process never serves stale state.

### Changed

  - `parse()` now returns the cached tree directly when the source is
    byte-identical to the previous parse, instead of re-running tree-sitter.
    Feature handlers (hover, completion, definition, document links) that
    re-parse an unchanged document on every request now skip the work entirely.
  - The debounced diagnose path no longer rebuilds the symbol table for lint
    rules. It reuses the version-matched table the workspace index already built
    on the triggering edit — `buildSymbolTable` is the most expensive step of the
    diagnose path (~5× a parse), and it was being run twice per settled edit.
  - `LRUCache` eviction is now O(1) (Map insertion-order recency) instead of an
    O(n) scan for the least-recently-used entry on every insertion. Cache
    iteration order is now true LRU (oldest first), which also makes
    `evictTreeCacheOldest` evict the genuinely oldest trees first.

### Fixed

  - Cross-file navigation now works for a file opened outside the current
    workspace folder. Opening a single Pike file that lives outside the open
    workspace left every cross-file `inherit` (and the symbols it pulled in)
    unresolved — go-to-definition, find-references, and completion all degraded
    to "dumb mode". The module resolver's path-traversal guard rejected the
    file's own directory because it was not under the workspace root, so sibling
    files could not be resolved. The importing file's own directory is now a
    valid resolution root (upward `../` traversal and absolute paths outside the
    workspace/system boundaries remain blocked).
  - A restarting Pike worker now rejects its in-flight requests instead of
    silently dropping them. Previously `restart()` cleared each pending request's
    timeout and removed it from the map without rejecting, leaving the awaiting
    caller hanging forever. Callers now receive a rejection and fall back to a
    degraded result, keeping success distinguishable from failure.
  - A desynced worker response stream (a >1MB line with no delimiter) now rejects
    in-flight requests and restarts the worker immediately, rather than clearing
    the buffer and stranding each request until its individual timeout.

## [0.8.32] — 2026-07-07

### Added

  - Developer tooling for debugging the extension without VS Code:
    `bun run probe <command> <file>` (headless LSP driver that decodes semantic
    tokens, hover, completion, diagnostics, and capabilities),
    `bun run watch:server` / `watch:client` (incremental rebuilds), and
    `docs/debugging.md`. VS Code F5 debug configuration under `.vscode/`.

### Fixed

  - Semantic highlighting no longer flickers off while typing. The semantic
    tokens handler previously threw `ContentModified` on *any* tree-sitter parse
    error, which cleared all semantic colors for the whole file on nearly every
    keystroke and left files with tree-sitter grammar gaps permanently
    uncolored. It now returns the tokens the version-matched symbol table
    produces from the error-tolerant partial tree, falling back to
    `ContentModified` only when no tokens can be produced at all.
  - Semantic tokens are now recovered from partial parses. The declaration and
    reference collectors returned early at every tree-sitter `ERROR` node, so
    declarations the parser *had* recovered inside an ERROR subtree (e.g. a
    function whose closing `}` is not yet typed) were discarded, blanking all
    tokens for the file. Both collectors now descend into ERROR subtrees,
    skipping only zero-width MISSING nodes. Corpus semantic-token coverage went
    from 76/81 to 81/81 files. (This was an LSP bug, not a tree-sitter-pike
    grammar bug — the grammar recovers the declarations correctly.)
  - Corrected a stale test that asserted `semanticTokens/full` returns empty
    data for an unknown document; the server reports `ContentModified` (a sync
    race) as intended since the "protocol errors for semantic-token races" work.
  - The dev manifest (`package.json`) and the shipped manifest
    (`extension.package.json`) can no longer drift. `contributes` is now authored
    once in `extension.package.json` and mirrored into `package.json` (with dev
    `client/` paths) by `scripts/sync-manifest.ts`, which runs during
    `build:extension` and is enforced by a test. Previously the dev manifest was
    a stale subset missing ~17 configuration settings.

## [0.8.31] — 2026-06-22

### Changed

  - Resource-state notifications and the VS Code status bar now expose process
    heap, RSS, and CPU metrics, making degraded/hibernating LSP sessions easier
    to diagnose on shared SSH hosts.

## [0.8.30] — 2026-06-13

### Added

  - Tiger Style quality gate coverage for nesting depth, module export counts,
    bounded loops, linked maintenance markers, documented skipped tests, rule
    catalog validation, and auditable suppressions.

  - Resource resilience (ADR 0032–0033): memory-pressure handling demotes
    non-essential index entries and enters degraded mode when the heap budget
    is exceeded. The Pike worker uses a heartbeat/watchdog protocol with
    exponential backoff to detect and recover from unresponsive or crashed
    subprocesses. Idle sessions hibernate after a configurable timeout (no
    open documents, no activity), stopping the worker and clearing caches to
    reduce footprint on shared SSH hosts. Wake is lazy — the first request
    after hibernation rehydrates the index; a full reindex only runs after
    sustained activity.

  - Resource-state notifications (`pike/resourceState`) now include a
    `timestamp` field for client-side status-bar display.

  - Lingering-session troubleshooting guide (`docs/lingering-remote-sessions.md`)
    covering degraded mode, hibernation, worker crashes, and log output.

  - Lazy indexing with dependency map (ADR 0031): default `openFiles` mode
    indexes only open files and their bounded dependency closure, making
    startup fast regardless of workspace size. Global features (workspace
    symbol, references, rename, call/type hierarchy, implementation) prepare
    the full index on-demand with `workDoneProgress` and cancellation support.
    `full` and `auto` modes remain supported for immediate global features.

  - Background and on-demand indexing batches now yield via `setImmediate`
    between batches, keeping interactive requests (hover, completion,
    diagnostics) responsive during full workspace scans.

### Changed

  - The persistent cache now self-heals on load: old-format entries are
    upgraded from source-file mtime/size metadata (so unchanged files no
    longer require a content read), and corrupt, duplicate, missing-source,
    and superseded entries are dropped and pruned. After save, on-disk cache
    file count equals the live entry count.

  - Cache restore is bounded: entries load in fixed-size batches instead of a
    single `Promise.all`, and an overflow path wipes and rebuilds when the
    stored count vastly exceeds the expected live set, preventing startup OOM
    against bloated historical caches (~20,000 entries).

  - Pike worker request timeout now force-kills the underlying subprocess and
    rejects pending work truthfully; the worker restarts on the next request
    instead of leaving a wedged process as the only FIFO worker.

  - Shutdown is deadline-bounded: the cache save observes a fixed deadline and
    the Pike worker is always terminated before shutdown returns, so no orphan
    Pike process survives even when the save is slow.

  - Under degraded mode (memory pressure), global features that require new
    candidate expansion (workspace symbol, references, rename, call/type
    hierarchy, implementation) return an explicit "temporarily unavailable
    under memory pressure" error rather than partial or empty success.

  - The client status bar reflects resource state (indexing, degraded,
    hibernating, hibernated, waking) non-modally, and the resource-state
    notification handler is now re-registered after a settings-change restart.

## [0.8.29] — 2026-06-12

### Fixed

  - Semantic-token lifecycle races now return protocol errors (`ContentModified`
    or `RequestCancelled`) instead of destructive empty token payloads, and
    same-file typing no longer emits workspace semantic-token refresh requests.

## [0.8.28] — 2026-06-12

### Fixed

  - Semantic tokens now self-heal on file re-open/file-switch races by building
    same-version tokens directly from the live document when the workspace index
    is temporarily cold. This prevents VS Code from clearing colors without any
    edit, and covers multiline hash-string documents in the cold path.

## [0.8.27] — 2026-06-11

### Fixed

  - Semantic token responses now reject symbol tables whose version is stale
    relative to the latest open document, preventing delayed refresh races from
    returning misaligned tokens that leave some identifiers uncolored.

## [0.8.26] — 2026-06-08

### Fixed

  - Semantic coloring no longer disappears a few seconds after opening a Pike
    file when a delayed workspace/index refresh returns empty same-version
    semantic token data. The server now preserves the last good same-version
    full/range token cache instead of sending a destructive empty response.

## [0.8.25] — 2026-06-05

### Fixed

  - Chained member access (`a.b.c`, `obj->a->b`, mixed `a.b->c.d`) now
    records the *immediate* LHS of each access instead of the leftmost
    identifier of the chain. Previously, the reference collector's
    `extractLhsIdentifier` walked the LHS subtree via the first child
    recursively, so for `Container.Something.Else` both `Something` and
    `Else` had `lhsName=Container`. The fix walks via the last child,
    so `Else` correctly has `lhsName=Something`. This restores
    multi-segment chain coloring and makes downstream type resolution
    see the right receiver for each access. Pre-existing latent bug
    surfaced by the v0.8.24 mutable-modifier fix.

## [0.8.24] — 2026-06-05

### Fixed

  - Local variable declarations once again emit the `mutable` semantic token
    modifier (regression introduced in v0.8.13 by PR #90). Themes that style
    `variable.mutable` distinctly (italic, different foreground) recover the
    previous coloring for reassignable locals in `switch`/`case` bodies and
    other scopes. Themes that don't style the modifier are unaffected because
    the bit is additive and falls back to the base `variable` color.

## [0.8.23] — 2026-06-05

### Fixed

  - Formatter integration now uses `pike-fmt` 0.1.7, preserving indentation for
    split control-flow headers and nested `switch`/`case`/`default` bodies after
    line moves or custom formatting.
  - Branch-cleanup CI now treats already-deleted feature branches as success,
    avoiding noisy post-merge failures when squash merge deletes the branch first.

## [0.8.22] — 2026-06-05

### Fixed

  - Semantic token requests now wait for the tree-sitter parser to finish
    initializing before answering first-open requests, preventing VSCode from
    receiving an empty token payload that clears coloring as a file opens.

## [0.8.21] — 2026-06-05

### Fixed

  - Alt+Up/Alt+Down line moves now wait for LSP document sync before formatting
    and run a stabilization pass, preserving Pike indentation when lines cross
    block boundaries.
  - Pike line-move commands are declared in both development and packaged VSCode
    manifests so keybindings resolve consistently.
## [0.8.20] — 2026-06-04

### Fixed

  - Semantic tokens are indexed immediately when Pike files open, so semantic
    coloring is available on first paint instead of waiting for an edit.
  - Semantic coloring is preserved while a document contains parse errors by
    reusing the last good full semantic-token response instead of clearing all
    token colors.
  - File rename operation registration is restricted to `file:` Pike files,
    avoiding folder-operation noise from clients evaluating Pike rename filters.
  - The GitHub Release workflow installs `vsce` before packaging VSIX assets and
    overwrites existing release assets on rerun.

## [0.8.19] — 2026-06-04

### Fixed

  - Cross-file features now refresh when background indexing makes dependencies
    available: affected open documents republish diagnostics, request CodeLens
    refresh, and refresh semantic tokens without requiring an edit.
  - Inherit/import dependents are invalidated when their target file is
    indexed, forcing `wireInheritance` to run again after cold-index races.
  - `import Foo;` is no longer flagged unused by literal occurrence counting;
    Pike imports can expose names that are used without the `Foo.` qualifier.
  - Unresolved call identifiers stay function-shaped in semantic tokens instead
    of being demoted to `variable`, so calls to stdlib/built-in functions
    pick up theme function-call colors.
  - The current `#include` LSP symbol-resolution limitation is documented in
    known limitations and ADR-0027.

## [0.8.18] — 2026-06-03

### Added

  - Semantic tokens now advertise and handle range requests, allowing clients to
    request only the visible/edit-affected slice instead of always receiving a
    full-file token payload.
  - CI now checks for unique ADR filename prefixes, release packaging verifies
    that the release tag is ancestor-or-equal with the default branch and has the
    same tree as `origin/main`, and local release preparation runs the same
    lineage guard before printing tag/publish commands.
  - The VS Code integration lab now runs in CI and exercises diagnostics, hover,
    semantic tokens, navigation, completion/signature help, parser edge cases,
    and Pike-oracle degradation against the built extension.
  - CI now runs smoke-test and quality-gates jobs, plus macOS and Windows matrix
    coverage for typecheck and the non-Pike Bun test suite.

### Changed

  - Diagnostics now use a single push model. The server no longer advertises LSP
    pull diagnostics because real-time diagnostics are published through the
    existing debounced `publishDiagnostics` pipeline.
  - Completion auto-triggering is narrowed to dot access only; signature help owns
    `(` and `,`, and broad `:`/`>` triggers no longer fire in unrelated contexts.
  - Semantic token refresh notifications are coalesced, and pending document
    changes received before parser readiness are replayed after initialization.

### Fixed

  - ADR filename prefixes are unique; the syntax-color ADR was renumbered to
    ADR-0037 and references were updated.

## [0.8.17] — 2026-06-02

### Changed

  - TextMate syntax highlighting now gives uppercase class-like identifiers and
    arrow/dot member names theme-friendly scopes, so type names such as `Foo`
    and member accesses such as `object->member` are visibly colored before the
    LSP semantic token pass is available. Semantic highlighting also emits a
    fallback member token for unresolved arrow/dot access, preventing
    `object->member` from disappearing when type resolution is unavailable.
  - TextMate syntax highlighting now covers additional Pike 8.0.1116 BNF forms:
    full documented string/character escapes, operator-name identifiers such as
    `` `+ `` and `` `[]= ``, and compound assignment/splice/range operators
    such as `&=`, `|=`, `^=`, `@`, `..`, and `...`.
  - Path redaction in Pike language server logs is now controlled by the
    `pike.languageServer.log.redactPaths` VSCode setting. Redaction remains
    enabled by default; disabling it preserves full paths for local debugging.
  - Unused-variable and unused-parameter diagnostics now use warning severity
    instead of hint severity, making them render with a visible warning squiggle
    in VSCode instead of a barely noticeable dotted underline.
  - Syntax-color responsibility split is now governed by ADR-0037: TextMate
    paints the instant coarse baseline, tree-sitter semantic tokens own
    context-dependent classification keyed on grammar nodes, and the Pike
    oracle enriches the token stream with type-derived modifiers when
    available. The TextMate grammar no longer attempts to color aggregate
    literal delimiters; they intentionally remain default punctuation because
    broad themes do not style a portable aggregate-delimiter semantic token.

### Fixed

  - TextMate syntax highlighting now assigns function-call scope to ordinary
    calls and constructor-style calls before the generic identifier fallback, so
    call names such as `write()` and `Foo()` are not left as plain variables.
  - Removed the PR #95 `punctuation.definition.aggregate.pike` TextMate rule
    that miscolored the trailing `])` in `foo(arr[i])` and `f(g(x[i]))` as a
    mapping-literal delimiter. The regex had no parse context and could not
    disambiguate aggregate literals from array-indexing expressions. The
    TextMate grammar no longer asserts a false-positive scope; aggregate
    literal node presence is covered by tree-sitter regression tests instead.
    See [ADR-0037](decisions/0037-syntax-color-three-layer.md).

## [0.8.16] — 2026-06-02

### Fixed

  - Unused-variable diagnostics now report unused program-scope variables in
    Pike's implicit program scope, while still suppressing variables that are
    actually referenced.
  - Variable semantic tokens now use the standard `variable` selector without
    the custom `mutable` modifier, restoring color in VSCode themes that do not
    style custom Pike semantic modifiers.

## [0.8.15] — 2026-06-02

### Fixed

  - Semantic highlighting now emits tokens for resolved references, not only
    declaration sites, so uses of local variables, parameters, functions, and
    methods receive semantic colorization.
  - Pull diagnostics (`textDocument/diagnostic`) now include fast tree-sitter
    lint diagnostics such as unused local variables. Push diagnostics also keep
    those lint diagnostics when the Pike compiler oracle is unavailable.

## [0.8.14] — 2026-06-02

### Fixed

  - Semantic token requests now refuse stale indexed symbol tables for open
    documents. This prevents old token ranges from being cached under a newer
    document version, which caused partial-word coloring such as only `th` in
    `throw` remaining highlighted after rapid edits.

## [0.8.13] — 2026-06-02

### Added

  - `debug.telemetry` VSCode setting: enables verbose server-side telemetry
    for semantic token and diagnostic staleness debugging (off by default).

### Changed

  - Self-contained error/report blocks: server log output now includes
    context, message, and stack trace as a single structured block instead
    of interleaved multi-line output, making logs easier to parse.
  - Path anonymization in server logs: file paths and `file://` URIs are
    now redacted in server log output. Absolute paths (Unix and Windows)
    are replaced with `<path>`; `file://` URIs are replaced with
    `<file-uri>`. Log readability is preserved without leaking local
    filesystem structure.

### Fixed

  - Stale semantic token rendering: semantic tokens cached from an older
    document version could be misapplied after document changes. Cache is
    now version-gated — tokens are only reused when `cache.version` matches
    the current document version. Partial token misalignments (e.g. coloring
    only the prefix of an identifier) are resolved.
  - Stale diagnostics after rapid edits: async diagnostics published from a
    prior document state could appear as "ghost" errors after a subsequent
    edit. All `publishDiagnostics` calls are now version-gated — diagnostics
    are only published when the document version hasn't advanced since the
    request was initiated.
  - `textDocument/references` fallback on newly-opened files: references
    requests on a file opened for the first time could fail silently because
    the symbol table hadn't been populated yet. The handler now eagerly
    parses and indexes the document if the symbol table is empty.

## [0.8.12] — 2026-05-29

### Added

  - `builtinFunction` semantic token type: predef builtin identifiers (e.g.
    `write`, `sizeof`) are now highlighted as `builtinFunction` instead of
    generic `function`. Themes can use `support.function.builtin.pike` to
    color them distinctly.
  - `mutable` semantic token modifier: non-constant, non-parameter variables
    emit the `mutable` modifier so themes can distinguish reassignable locals
    from constants and parameters.
  - Name-based reverse index for stdlib entries: O(1) lookup by unqualified
    name replaces linear scan of 5,471 entries in call-args completion
    (triggered on `(` after a function name).
  - Stdlib member completion for typed variables: `Stdio.File f; f->` now
    completes members from the stdlib index using the resolved type FQN
    (`predef.Stdio.File`) instead of only matching the literal LHS text.
  - Hover for qualified stdlib members: hovering over `f->open()` where `f`
    is a stdlib-typed variable now shows the full stdlib documentation
    (previously only showed bare signature because the FQN lookup failed).

### Fixed

  - Stale formatting documentation: `docs/known-limitations.md` described
    the formatter as "shelling out to pike-fmt" but it has been imported
    in-process since v0.8.x. Documentation now correctly describes the
    architecture.

## [0.8.11] — 2026-05-28

### Added

  - Predef builtin documentation: 204 of 283 C-level predef functions now have
    human-readable docs on hover and in completion detail. Extracted from
    Pike's `core_autodoc.xml`. Completions use named params from autodoc for
    snippet tab stops (e.g., `write(${1:fmt})`).
  - Semantic token classification for predef builtins and stdlib modules:
    unresolved identifiers that match predef builtins are highlighted as
    `function`, stdlib module names as `namespace` (instead of all being
    `variable`).
  - Keyword snippet completions: 23 Pike keywords (`if`, `for`, `foreach`,
    `while`, `class`, `lambda`, `catch`, `switch`, etc.) now offer structural
    snippet expansion. Keywords sort after all symbol completions so identifiers
    always appear first.

### Fixed

  - ALT+UP/DOWN line moves now reformat the document via pike-fmt instead of
    relying on regex-based `indentationRules` which cannot track actual block
    nesting. Wrapper commands (`pike.moveLinesUp`/`pike.moveLinesDown`) replace
    the built-in move action for Pike files and call
    `editor.action.formatDocument` after each successful move.

## [0.8.10] — 2026-05-28

### Fixed

  - `lineToColumn`: walk nested nodes (not just root children) to find the
    first token on a line. Previously only checked `tree.rootNode.children`,
    missing tokens in deeply nested structures like function bodies.
  - `textDocument/rename` LSP protocol tests: updated assertions to expect
    `ResponseError` (not `null`) for error cases — empty position, rename
    to keyword, and no-change rename. Pike LSP correctly returns descriptive
    errors for these cases.
  - `getRenameLocations`: corrected expected location counts in two same-file
    tests where comments referenced wrong line numbers. These were pre-existing
    fixture issues unrelated to the v0.8.9 release.
  - Added test for call hierarchy outgoing calls via method chains
    (`obj->method()`), covering the `extractCalleeFromChain` code path.

## [0.8.9] — 2026-05-28

### Fixed

  - Call hierarchy outgoing calls now correctly resolve through `postfix_expr`
    nodes with `(` children instead of searching for non-existent
    `call_expression` nodes. Handles bare calls (`helper()`), method chains
    (`obj->method()`), and nested calls (`foo(bar())`).
  - Transitive inherit resolution: cross-file go-to-definition now follows
    inherit chains beyond one hop (e.g., A→B→C where C references a symbol
    from grandparent A). Cycle detection prevents infinite recursion.
  - Cross-file rename: scope-aware filtering excludes arrow/dot access
    references where the receiver's type doesn't match the target's owning
    class. Renaming `Dog.speak()` no longer catches `cat->speak()` when
    `cat` is a `Cat`.
  - Variable alias type propagation: `Dog d2 = d1;` now sets
    `assignedType = "Dog"` instead of `assignedType = "d1"`. Multi-hop
    alias chains are resolved iteratively.
  - Diagnostic column precision: Pike error messages are parsed for
    identifier names to locate the specific error token on the diagnostic
    line, instead of always pointing to the first meaningful token.

## [0.8.8] — 2026-05-27

### Fixed

  - TextMate grammar: add missing `=` (assignment) operator to the operators
    regex — bare `=` was the only Pike operator with no scope, causing every
    assignment to render in default foreground instead of the theme's operator
    color.
  - TextMate grammar: support nested parametric types in function declaration
    matching (e.g. `mapping(string:array(int)) foo(`). The pattern used
    `[^)]*` which stopped at the first `)`, breaking on nested generics.
    Replaced with `(?:[^()]|\([^)]*\))*` to handle one level of nesting.
  - TextMate grammar: move `#declarations` before `#types` and `#keywords` in
    root pattern order so that `array(int) foo(` matches the declaration
    pattern instead of having `array` consumed by the generic type catch-all.
  - TextMate grammar: anchor preprocessor directive pattern to line start
    (`^\s*#`) to prevent `// #ifdef` comments from being highlighted as
    directives.
  - TextMate grammar: reorder float literal pattern before integer so `3.14`
    is consumed atomically instead of splitting into `3` (integer) + `.14`
    (float).
  - TextMate grammar: add `storage.type.pike` capture to the complex-type
    declaration pattern so the type portion (e.g. `mapping(string:int)`) gets
    proper type highlighting alongside the function name.
  - TextMate grammar: remove greedy `function-call` pattern that incorrectly
    highlighted function declarations as function calls (e.g. `int foo(` was
    colored as a call, not a declaration).
  - TextMate grammar: remove `.` from punctuation character class so that
    `member-access` patterns can match `identifier.identifier` chains
    (e.g. `Stdio.FILE`, `Crypto.SHA256`).
  - TextMate grammar: reorder root patterns so `scope-access` and
    `member-access` are tried before `operators` — previously `->` and `::`
    were consumed as operators, preventing accessor highlighting from
    ever firing.
  - TextMate grammar: fix complex-type declaration regex capture group
    numbering (was referencing non-existent group `"2"`, now `"1"`).
  - formattingHandler: replace index-based line comparison in
    `computeOnTypeEdits` with a proper diff approach (find common prefix
    and suffix). The old ±10 window broke when the formatter added or
    removed lines, producing corrupt edits on paste/move operations.
  - diagnosticManager: `onDidChange` now merges cached pike diagnostics
    with fresh parse diagnostics so that existing pike diagnostics are not
    cleared while a debounced run is pending or skipped (fixes stale
    error clearing on file switch).
  - serverFileWatchHandler: clear pike/autodoc caches for dependents when
    a dependency changes or is deleted, so stale diagnostics from the old
    dependency state are not merged back into dependent files.
  - serverFileWatchHandler: propagate invalidation to dependents on file
    deletion — previously dependents kept stale cross-file references and
    diagnostics when an included/imported file was deleted.
  - serverFileWatchHandler: extract `propagateDependentInvalidation()`
    helper to deduplicate 20+ lines of identical dependent-propagation
    logic between `handleFileCreatedOrChanged` and `handleFileDeleted`.
  - completion: suppress autocomplete popup after a lone `:` (case labels,
    goto labels, ternary expressions) — only `::` should trigger scope
    completion, not a single colon.

## [0.8.7] — 2026-05-22

### Fixed

  - formattingHandler: replace broken `computeIndentEdits` (only matched
    leading whitespace, silently dropped all other pike-fmt changes —
    internal whitespace, trailing whitespace, blank-line collapse,
    operator spacing) with `computeEdits` that does a single full-document
    replace. Also fixed `computeOnTypeEdits` to compare full line content
    rather than indentation only. Removed four unused imports.

## [0.8.6] — 2026-05-22

### Fixed

  - serverDocumentHandler / serverContext: guard `upsertInFlight.delete()`
    so a concurrent `didChangeContent` for the same URI cannot prematurely
    evict the second in-flight upsert promise (race condition where the
    first promise's `finally` block would delete an entry already replaced
    by a second call).
  - serverLifecycle: chain Phase 3 (`indexWorkspaceFiles`) after Phase 2
    (`refreshStaleCacheEntries`) resolves — previously they ran concurrently,
    causing double-indexing of the same files and stale-cache-entry
    corruption when background indexing raced ahead of the stale-refresh.
  - serverLifecycle: remove redundant dynamic import of `fileURLToPath`
    in `refreshStaleCacheEntries` — the symbol is already statically
    imported at the top of the file.
  - serverInitHandler: add `else` branch to log non-filesystem errors in
    `onDemandIndex` (parse errors, JSON errors) that were previously
    silently swallowed. Also add missing `logError` and `ErrorCategory`
    imports.
  - harness/diagnosticsGolden: use `canonicalStringify` instead of
    `JSON.stringify` for diagnostic comparison — ensures key-order
    differences don't produce false mismatches.
  - scope-helpers: replace non-null assertion on `namedChild(0)` with
    explicit null guard — tree-sitter nodes can be null on ERROR nodes.

## [0.8.5] — 2026-05-22

### Changed

  - Documented four design-level concerns as known limitations:
    synthetic ID counter thread-safety (`typeResolver.ts`), name-only
    cross-file reference matching (`workspaceResolution.ts`), no transitive
    inherit resolution (`workspaceResolution.ts`, `typeResolver.ts`), and
    scope boundary inclusion (`scope-helpers.ts`). These are not bugs but
    intentional simplifications with documented rationale.
  - serverContext: document fire-and-forget parser init pattern.
  - serverLifecycle: add `.catch()` on startup chain to prevent
    unhandled rejection if cache restore fails before reconnecting.

### Fixed

  - xmlParser: guard against out-of-bounds position advance when
    AutoDoc attribute value is unterminated (missing closing quote).
  - errorLog: reset `_nextId` counter in `clear()` so IDs restart
    after clearing — prevents confusing ID gaps in test assertions.
  - parser: clear cached promise on WASM init failure so transient
    I/O errors (e.g., NFS) don't make the parser permanently unusable.
  - serverDocumentHandler: add early return after parse error catch,
    preventing diagnostic manager from running on a failed parse.
    Wrap post-didChange diagnostics in try/catch for client disconnect.
  - getterSetter: fix `findParentClass` range check direction — was
    checking if class scope contains the declaration; now correctly
    checks if the declaration contains the class scope.
  - pikeWorkerProcess: replace deprecated `RegExp.$1` with `exec()`
    result — static RegExp properties are unsafe under async concurrency.
  - main: save persistent cache on SIGTERM/SIGINT before exiting.
    Without this, force-close loses the workspace index built during
    the session.
  - harness: remove self-healing snapshot/golden auto-generation.
    Missing files should fail the test, not silently create new baselines.
  - lifecycle test: remove stray `kg|` characters from test source.

## [0.8.4] — 2026-05-21

### Fixed

  - Semantic highlighting, completions, and go-to-definition now update
    correctly after editing a file. Two root causes: (1) the server never
    sent `workspace/semanticTokens/refresh` after document changes, so
    VSCode only re-requested tokens on tab switch; (2) tree-sitter
    incremental re-parse was missing the required `tree.edit()` call,
    causing stale subtrees to be reused after edits.
  - Pike worker subprocess now sets `LD_LIBRARY_PATH` from auto-detected
    `pikeHome/lib`, so native modules (Nettle, etc.) load correctly
    without manual configuration. A one-time warning is shown if a
    required shared library is missing, instead of spamming every
    stderr line as a critical error.
  - `worker.ldLibraryPath` VSCode setting is now passed through from the
    client to the server during initialization.

## [0.8.3] — 2026-05-20

### Fixed

  - P3005 lint rule no longer flags `inherit` declarations as unused. Inherited
    members are available through implicit scope access and cannot be reliably
    detected without cross-file type analysis. Removing a "seemingly unused"
    inherit silently breaks code because Pike returns 0 (null) for missing members.
  - Predef builtin hover (e.g., hovering on `time`) now renders clean,
    human-readable signatures instead of raw Pike runtime type syntax.
    Overloaded functions show each overload as `name(params) → returnType`.
    Pike-internal noise like `int(1bit)`, `scope(0,...)` is stripped.
  - Semantic highlighting no longer breaks after a few edits on restart.
    `refreshStaleCacheEntries` was calling `invalidateWithDependents` after
    `upsertBackgroundFile`, immediately nulling the freshly-built symbol
    table. All cached files ended up permanently stale — semantic token
    requests returned empty data. Fix: invalidate before re-indexing.

## [0.8.2] — 2026-05-19

### Added

  - `docs/perf/q3-profile-report.md` — profiling report documenting where
    buildSymbolTable time is spent. Key finding: type text extraction and
    tree traversal dominate; disk I/O is negligible.
  - `tests/perf/micro-upsert.test.ts` — per-phase micro-benchmark for
    upsertBackgroundFile breakdown.
  - **Startup:** Two-phase startup serves cached data immediately, then
    refreshes stale entries in background. Time-to-first-response drops
    to cache load time (<500ms for most workspaces).
  - **Startup:** Background cache refresh only re-indexes files whose
    content hash changed, plus their dependents. Pruned invalidation
    avoids re-indexing the entire workspace on restart.
  - `server/src/features/cacheHash.ts` — extracted DJB2 hash utility.
  - `WorkspaceIndex.restoreDependencies()` — reconstructs reverse-dep
    graph from serialized forward deps without async resolution.

### Changed

  - **Performance:** Pre-computed byte→UTF-16 offset map per file, eliminating
    the dominant `utf8ToUtf16` bottleneck in the symbol table build pipeline.
    Position conversion is now O(1) per lookup instead of O(lineLength).
  - **Performance:** Scope lookup uses binary search on sorted scopes instead
    of linear scan, reducing complexity from O(R × S) to O(R × log S).
  - **Cache:** Persistent cache split into per-file entries under
    `.pike-lsp/cache/<contentHash>.json` with atomic writes (temp file +
    rename). Loading validates each entry individually — only changed files
    are rebuilt. Format version bumped to 2.
  - **Cache:** Forward dependencies serialized per entry, enabling reverse-dep
    graph reconstruction from cache without async resolution.
  - ADR 0024: documents the offset map and binary search scope lookup decision.
  - ADR 0025: documents Q3 profiling results and M1 per-file cache architecture.
  - ADR 0026: documents two-phase startup and pruned cache invalidation.
  - **Startup:** Cache load and background indexing now run sequentially
    (cache first, then background). Previously both ran in parallel,
    causing background indexing to re-index files that were about to be
    loaded from cache.

### Fixed

  - **Bug:** Feature handlers (workspace/symbol, hover, definition, etc.)
    returned empty results because they captured the placeholder index at
    registration time. `handleInitialize` replaced the index, but handlers
    still held the stale reference. Fixed by using getters that delegate
    to the live context object.
  - **Bug:** Background indexing ran concurrently with cache loading,
    wasting CPU on files that would be served from cache moments later.
    Now chained sequentially: cache load → stale refresh → background index.

## [0.8.1] — 2026-05-18

### Added

  - Pike-language test suite (`tests/pike/`) — 487 tests covering language
    analysis, LSP protocol handling, and server behavior via PUnit framework
    and Pike's `compile_string` introspection.
  - `scripts/test-pike.sh` — test runner for the Pike suite with verbose mode
    and single-file selection. Replaces the `pmp run` invocation.
  - `bun run test:all` — runs TypeScript and Pike tests together.
  - Testing section in README with directory structure, usage examples, and
    guide for adding new Pike tests.

### Changed

  - Project structure in README updated to reflect the three test directories
    (`tests/pike/`, `tests/lsp/`, `tests/perf/`).

## [0.8.0] — 2026-05-18

### Added

  - VSCode settings for Pike path configuration: `pikeHome`, `modulePaths`,
    `includePaths`, `programPaths`. When all four are set, auto-detection is
    skipped entirely — no `pike --show-paths` subprocess spawned.

### Changed

  - **Lazy on-demand indexing (ADR 0023).** Background indexing no longer
    resolves dependencies — it builds symbol tables only (synchronous, fast).
    Dependencies are resolved lazily when cross-file queries need them. This
    follows the pattern used by rust-analyzer and gopls.
  - Open files are indexed first with full dependency resolution before
    background workspace indexing starts. The files you're looking at get
    full features immediately.
  - Background indexing is now cancellable — accepts a `CancellationToken`
    and checks it between batches. User-facing requests always take priority.
  - Cache restoration (`upsertCachedFile`) is now synchronous and skips
    dependency resolution entirely. Previously it called `extractDependencies`
    for every cached entry, triggering hundreds of async filesystem operations
    at startup.
  - `depsResolved` sentinel on `FileEntry` distinguishes "not yet resolved"
    from "resolved, found nothing" — prevents redundant re-resolution for
    files with no imports/inherits.
  - `resolveCrossFileDefinition` now calls `ensureDependenciesResolved`
    internally before following import/inherit edges — cross-file go-to-def
    works even for background-indexed files.

### Fixed

  - Startup delay: `onInitialized` no longer blocks on cache loading.
    Previously, `loadCache()` was awaited, blocking background indexing
    from starting until every cached file's dependencies were resolved
    (async fs operations per entry). Now fire-and-forget.
  - `ensureDependenciesResolved` no longer re-runs for files with zero
    dependencies. Previously, `deps.size === 0` was used as the "not resolved"
    check, causing repeated resolution attempts on every cross-file query.

## [0.7.5] — 2026-05-18

### Fixed

  - Initial release of startup performance improvements (superseded by
    lazy indexing in [Unreleased]).
  - Pike path auto-detection runs only when needed — user-configured paths
    bypass the `pike --show-paths` subprocess and filesystem scanning.
  - Removed `.pike-lsp/pike-paths.json` disk cache — no workspace directory
    pollution. Detection results are cached in-memory per session only.

## [0.7.4] — 2026-05-18

### Added

  - `upsertBackgroundFile()` — synchronous fast path for background indexing
    that builds symbol tables without async dependency resolution. ~10× faster
    bulk indexing by eliminating per-file `warmResolverCache` + `extractDependencies`
    async fs operations.
  - `ensureDependenciesResolved()` — lazy dependency resolution that upgrades
    background-indexed files on demand when opened. Cross-file features
    (go-to-def, reference counts) light up without blocking startup.
  - Generation-based reference count cache in code lens provider. Code lens
    requests return cached results instantly when the workspace index hasn't
    changed, avoiding redundant cross-file reference walks.
  - `tests/perf/large-workspace.test.ts` — synthetic 1000-file workspace
    profiling test measuring indexing throughput, code lens, and cross-file
    reference performance with budget assertions.
  - `tests/perf/micro-upsert.test.ts` — per-operation breakdown benchmark
    isolating parse, buildSymbolTable, and upsert costs.

### Changed

  - Background indexer (`backgroundIndex.ts`) now uses `upsertBackgroundFile()`
    instead of `upsertFile()`, making batch insertion synchronous and
    eliminating async bottlenecks from the critical startup path.
  - `didOpen` handler triggers `ensureDependenciesResolved()` fire-and-forget,
    so dependency edges are populated without blocking the editor.

### Fixed

  - Performance regression on workspaces with 1000+ files: background indexing
    no longer blocks the LSP server during startup. Users see completions,
    highlights, and diagnostics immediately while dependency resolution
    continues in the background.
  - VSIX build version format: replaced dot-separated `build.NNNNNN` with
    single alphanumeric identifier `buildNNNNNN` to avoid semver leading-zero
    validation errors in vsce 3.x.

## [0.7.3] — 2026-05-16

### Added

  - `scripts/quality-gates.sh` — automated anti-pattern detection covering
    function length, non-null assertions, silent catches, rootNode.text usage,
    unbounded Maps, import.meta assertions, and file length. Derived from 3
    audit iterations (99 findings).

## [0.7.2] — 2026-05-16

### Changed

  - Audit documentation updated: `docs/audits/iteration-3.md` with full
    remediation status table, `docs/audits/README.md` updated.
  - Added `scripts/quality-gates.sh` — automated anti-pattern detection
    (function length, non-null assertions, silent catches, rootNode.text,
    unbounded Maps, import.meta assertions, file length) derived from
    3 audit iterations (99 findings).

### Fixed

  - Architecture audit iteration 3 remediation: 1 Critical, 5 High, 13 Medium,
    13 Low findings resolved across server, scripts, and test infrastructure.
  - **C1**: Stale `package-lock.json` regenerated via `bun install`.
  - **H1**: `resolveCrossFileDefinition` now has `maxRetries` depth limit to
    prevent unbounded recursion on concurrent indexer updates.
  - **H3**: `indexWorkspaceFiles` split from 162 to 49 lines (6 helpers).
  - **H4**: `registerAdvancedHandlers` split from 179 to 17 lines (6 handlers).
  - **H5**: `declForHover` split from 160 to 34 lines (7 helpers).
  - **M1**: Idle-eviction and memory-ceiling extracted to `pikeWorkerLifecycle.ts`.
  - **M2**: `detectPikePaths` split into 5 phase-based functions.
  - **M3**: `formattingHandler` extracted into named handler functions.
  - **M4**: `parseXml` split into 9 module-level parsing functions.
  - **M5**: `extractInitializerType` split into 4 focused helpers.
  - **M6**: `produceGetterSetterActions` split into 3 helpers.
  - **M7**: Extracted `synthesizeFileClassDecl()` — eliminated 4 duplicated blocks.
  - **M8**: `registerCompletionHandlers` split from 117 to 21 lines.
  - **M9**: `createSyntheticScope` split from 97 to 30 lines.
  - **M10-M12**: Non-null assertions on tree-sitter nodes replaced with null guards.
  - **M13**: `scopedResolver` cached by version string to bound memory.
  - **L1-L4**: Logging added to 4 silent catch blocks.
  - **L5**: `root.text` replaced with `content` parameter in `parsePikeVersion`.
  - **L7**: `import.meta.dirname!` replaced with nullish coalescing fallback.
  - **L8**: Segfault detection in `smoke-test.sh` uses process exit code.
  - **L9**: Shell quoting bug fixed in `test-vscode.sh`.
  - **L10**: CHANGELOG `[Unreleased]` moved to correct position.
  - **L11**: Sed escape in `release.sh` switched to `|` delimiter.
  - **L12**: 87 golden snapshot files regenerated.
  - Performance benchmark `completion_cold` baseline raised to 200ms (shared
    server reality), eliminating flaky CI failures.

## [0.7.1] — 2026-05-16

### Changed

  - Audit documentation restructured into `docs/audits/` with per-iteration
    files (`iteration-1.md`, `iteration-2.md`) replacing monolithic
    `architecture-audit.md`.

### Fixed

  - Architecture audit iteration 2 remediation: 3 Critical, 9 High, 18 Medium,
    10 Low findings resolved across server, client, and CI.
  - **C1**: `createPikeServer` split from 417-line monolith into 5 focused
    modules (`serverContext`, `serverInitHandler`, `serverFileWatchHandler`,
    `serverShutdownHandler`, `serverDocumentHandler`).
  - **C2**: Silent cache-save catch now logs via `logWarn()`.
  - **C3**: Client restart notification name fixed from `pike/serverLog` to
    `pike/log`; param shape aligned with server (`{ level, lines }`).
  - **H1–H2**: Non-null `child(0)!` assertions replaced with null guards in
    diagnostics and reference collector.
  - **H3**: `rootNode.text` eliminated from 8 of 10 hot paths (remaining 2 are
    test-only fallbacks with explicit `source` override).
  - **H4**: `require()` calls replaced with static ES imports in code actions.
  - **H5–H8, M17**: 15+ function-length violations split across 7 files.
    New `completionTriggerResolve.ts` extracted from `completionTrigger.ts`.
  - **H9**: CHANGELOG version ordering fixed to follow Keep a Changelog.
  - **M4–M6**: Bare `as` casts replaced with runtime validation
    (`staticDataValidation.ts`, `codeActionKinds.ts`).
  - **M7–M8**: `q.shift()!` / `queue.shift()!` replaced with null guards.
  - **M9–M10**: Silent catch blocks improved with descriptive comments.
  - **M11**: Client restart handler param shape fixed to match server output.
  - **M12–M16**: CI/build fixes — pike-fmt job added, esbuild path corrected,
    VSIX filename format fixed, bash prefix added.
  - **L2, L4, L6–L8**: `as never` casts replaced, zero-byte `=` file deleted,
    fetch-depth fixed, @types/node aligned, CHANGELOG ordering corrected.
  - **L9**: `known-limitations.md` restructured into Current/Resolved sections.

## [0.7.0] — 2026-05-16

### Added

  - Selection range tests: 12 tests for `getSelectionRange()` covering basic
    cases, nested constructs, deduplication, and edge cases (T4.1).
  - Call hierarchy tests: 11 tests for prepare/incoming/outgoing call
    hierarchy. Documents known bug: `collectCallExpressions` looks for
    `call_expression` but tree-sitter-pike produces `postfix_expr` nodes (T4.2).
  - Runtime JSON validation for Pike subprocess responses (`jsonValidation.ts`):
    6 validator functions replace bare `as unknown as` casts with fail-fast
    type guards.
  - `completionItem/resolve` provider for lazy stdlib markdown documentation
    loading on demand instead of eagerly during completion.
  - `workspaceResolution.ts`, `workspaceDependencies.ts`, `workspaceTypes.ts`:
    extracted from `workspaceIndex.ts` for focused module boundaries.
  - `pikeWorkerProcess.ts`, `pikeWorkerTypes.ts`: extracted from
    `pikeWorker.ts`.
  - `serverCapabilities.ts`, `serverLifecycle.ts`: extracted from `server.ts`.
  - `completion-chain.ts`, `completion-callArgs.ts`, `completion-scopeAccess.ts`,
    `completion-snippets.ts`, `completion-stdlib.ts`, `completion-items.ts`:
    extracted from `completionTrigger.ts` and `completion.ts`.
  - `navigationGoTo.ts`, `navigationRefactoring.ts`, `navigationCompletion.ts`,
    `navigationDocumentFeatures.ts`, `navigationAdvanced.ts`,
    `navigationInclude.ts`: extracted from `navigationHandler.ts`.
  - `codeActionSourceActions.ts`, `diagnosticUtils.ts`,
    `declarationBlockCollectors.ts`, `hoverContent.ts`,
    `signatureHelp-resolve.ts`, `pikeDetection.ts`, `completion-scope.ts`,
    `xml-renderer-blocks.ts`, `xml-renderer-inline.ts`, `xml-renderer-types.ts`:
    further module boundary extractions.
  - Golden-file diagnostics test infrastructure: `harness/src/diagnosticsGolden.ts`
    runner produces LSP diagnostic snapshots from tree-sitter parse + lint rules.
    93 tests across 87 corpus files in `harness/__tests__/diagnostics-golden.test.ts`
    (Tier 3.1).
  - `positionConverter.ts` utility: `utf8ToUtf16()` and `utf16ToUtf8()` functions
    with 53 unit tests for UTF-8/UTF-16 position encoding conversion (P1.7).
  - `typeHierarchy` LSP provider: `prepareTypeHierarchy`, `supertypes`, and
    `subtypes` for Pike class hierarchies with 10 tests. Supports cross-file
    inheritance resolution via WorkspaceIndex (Tier 3.5).

### Changed

  - Auto-import completion now uses prefix-indexed binary search
    (`getAutoImportByPrefix`) instead of O(n) linear scan over all stdlib
    entries. Per-keystroke filtering is O(log n + k) where k is the number
    of matching symbols (X3.6).
  - All 13 source files that exceeded the TigerStyle 500-line limit have been
    split into focused modules. Largest file is now 500 lines (was 1166).
  - `outputChannel.clear()` replaced with session separator in client — crash
    logs from previous sessions are preserved.
  - FileSystemWatcher now properly disposed before recreation on config change,
    preventing watcher leaks across restarts.
  - Modernized README.md with complete feature inventory (23 LSP providers),
    architecture overview, and development section.
  - Symbol table pipeline (`toLoc`/`toRange` → `toLocUtf16`/`toRangeUtf16`) and
    19 feature files converted to use UTF-16 position encoding for correct
    non-ASCII character handling (P1.7). Both tree-sitter→LSP and LSP→tree-sitter
    directions covered.

### Fixed

  - Tree-sitter UTF-8 byte offsets are no longer used directly as LSP character
    positions. All position conversions now go through `positionConverter.ts`,
    fixing latent incorrect column values for non-ASCII Pike source files.
  - Removed non-null assertion `targetDecl!` in `workspaceIndex.ts` — replaced
    with narrowed local after null check.
  - Fixed `export { FileEntry }` → `export type { FileEntry }` in
    `workspaceIndex.ts` re-export — bun's ESM loader crashes on runtime
    re-export of type-only symbols.

## [0.6.6] — 2026-05-15

### Added

  - CodeLens provider tests: 7 tests covering reference count lenses, self-
    reference exclusion, singular/plural titles, and mixed declaration scenarios.

### Changed

  - `implementationProvider` and `diagnosticProvider` capabilities are now
    declared in the server's initialize response, enabling clients to discover
    these features correctly.
  - `safeParse()` in `DiagnosticManager` now passes the document URI to the
    parser cache, avoiding redundant re-parses on every diagnostic cycle.
  - PikeWorker priority queue replaced with three FIFO sub-queues (interactive,
    normal, background). Dequeue is now O(1) instead of O(n) linear scan.

### Fixed

  - Rename now returns a descriptive `ResponseError` instead of silent `null`
    when no renamable symbol is at the given position or the new name matches
    the old name.
  - Autodoc renderer sanitizes HTML entities (`<`, `>`, `&`) and escapes
    markdown metacharacters in inline content to prevent injection from
    user-written Pike doc comments.

## [0.6.5] — 2026-05-15

### Fixed

  - Unreachable code lint (P3003) no longer flags `break` after `return` or
    `continue` in a switch case segment. Break-after-return is a common
    defensive pattern (prevents accidental fallthrough if return is later
    removed) and is harmless.
  - Unreachable code lint (P3003) no longer flags comments after a terminator.
    Comments are not executable code and were incorrectly included in the
    named-children scan. Affects both regular blocks and switch case segments.

## [0.6.4] — 2026-05-15

### Added

  - Directory module convention: files inside `Foo.pmod/` now automatically
    see symbols from `Foo.pmod/module.pmod` without explicit `inherit`/`import`.
    This works for hover, go-to-definition, and completions. Pike's module
    system treats `module.pmod` as the implicit parent of all files in the
    same directory module.

## [0.6.3] — 2026-05-15

### Fixed

  - Unreachable code lint (P3003) no longer flags subsequent `case`/`default`
    clauses in a `switch` statement after a `return` or `break`. Each case
    is an independent control-flow entry point. Unreachable code within a
    single case segment is still correctly flagged.

## [0.6.2] — 2026-05-15

### Fixed

  - Hover on cross-file inherited members (e.g. `d->speak()` where `speak`
    comes from an inherited class in another file) now resolves correctly.
    The reference position matcher was using exact character match instead
    of range-based matching, so hovering anywhere other than the start of
    the identifier would fail.
  - Cross-file hover range now highlights the identifier in the requesting
    document instead of pointing to the declaration in the target file.


## [0.6.1] — 2026-05-15

### Added

  - **Intelligent LSP features**: Complete implementation of the intelligent
    features plan (E1-E5, F1-F5, G1-G2, H1-H2, AU1, GS1):

  - **Fast lint layer** (E1-E5): Real-time syntax diagnostics on every keystroke
    via tree-sitter — unused variables/parameters (P3001/P3002), unreachable
    code (P3003), missing return statements (P3004), unused imports (P3005).
    Suppressed on lines where Pike compiler provides diagnostics.

  - **Type-aware completion** (F1): Chained call type inference via
    `resolveChainedType` and `decomposePostfixChain`. Completes members through
    multi-step `d->get_dog()->bark()` chains.

  - **Constructor and method signature help** (F2-F3): Resolves `Dog("Rex",`
    to constructor `create()` params, and `d->bark("hi",` to method signature
    via type -> class -> method lookup.

  - **Commit characters** (F4): `.` and `(` as commit characters in completion
    items for immediate acceptance.

  - **Auto-import suggestions** (F5): When typing an unqualified identifier
    matching a stdlib symbol (e.g., `get_v`), offers completion with
    `additionalTextEdits` that inserts `inherit Module;`. Uses reverse index
    from stdlib-autodoc.json. Suppresses when module is already inherited.

  - **Inlay type hints** (G1): Shows inferred types for untyped variable
    declarations.

  - **Parameter name inlay hints** (G2): Shows `param:` labels at call sites.
    Handles `comma_expr` unwrapping and arrow/dot method resolution. Requires
    tree-sitter-pike v1.2.2+ (issue #18 fixed).

  - **PikeWorker pre-warming** (H1): `warmUp()` during initialization eliminates
    ~200ms cold start on first completion/hover request.

  - **Arity quick-fix** (H2): Code action for "Wrong number of arguments to foo()"
    diagnostics — adds or removes argument slots.

  - **Autodoc template generation** (AU1): Type `//!!` above a function, method,
    class, or variable declaration. Code action replaces it with a `//!` autodoc
    skeleton populated with parameter names and return type sections.

  - **Getters/setters generation** (GS1): Code action on class member variables
    generates `get_name()` / `set_name(value)` methods. Uses declared type for
    return/parameter types. Skips if method already exists.

  - **Call hierarchy**: Incoming/outgoing call hierarchy support
    (`textDocument/callHierarchy`).

  - **Complex type rename support**: `collectTypeRefsRecursive()` now recurses
    `function_type` nodes, ensuring rename propagates through compound type
    annotations like `array(Dog)` and `mapping(Dog:int)`.

  - **Recursive `.pmod` directory discovery**: The harness now recurses into
    `.pmod` directories (which are directories, not files) to discover nested
    Pike sources like `module.pmod` and `helpers.pike`.

  - Updated tree-sitter-pike WASM to v1.2.2 (fixes bare function call parsing,
    issue #18).

### Changed

  - **SignatureHelp rewrite**: `extractCalleeInfo()` now returns `objectName`
    for method calls. `resolveMethodOnType()` does type -> class -> method
    lookup. `resolveConstructor()` uses range overlap for scope discovery.

  - **Removed client-side tree-sitter syntactic provider**
    (`TreeSitterSyntacticProvider`): Server semantic tokens and VSCode TextMate
    grammar already cover all highlighting. The client-side provider was
    redundant and has been deleted.

  - **Hardened `build-vsix.sh`**: `vsce` binary is now resolved from `$PATH`
    with fallback to `$HOME/.bun/bin/vsce` instead of using a hardcoded
    absolute path.

  - **`release.yml` uses `.latest-vsix`**: The upload step now reads the exact
    VSIX path written by `build-vsix.sh`, eliminating BUILD_NUM skew between
    build and release steps.

  - **`ci.yml` uses `$PIKE_VERSION` variable**: Replaced hardcoded `8.0.1116`
    in PATH and PIKE_BINARY entries with the existing `PIKE_VERSION` env var.

### Fixed

  - **Parser cache corruption in tests**: `parse()` uses incremental parsing
    with old tree cache keyed by URI. Tests reusing the same URI across
    different sources got garbled parse trees. Fixed with unique URIs per test.

  - **Non-null assertion safety in completion**: Replaced unsafe `child(0)!`
    with a null-checked loop in dot-access completion, preventing potential
    crashes on unexpected tree-sitter node structures.

  - **Harness uses `PIKE_BINARY` for outer invocation**: `runIntrospect()` was
    passing `PIKE_BINARY` to the introspect script (correct) but using a
    hardcoded `"pike"` string for the outer process that runs the script.

  - **Removed dead `getErrorCount` import** from `client/extension.ts`.

  - **Removed dead `treeSitterProvider` tests**: Two `it.skip` tests that
    referenced the deleted provider have been removed. The remaining output
    channel test is documented as a manual smoke test.

## [0.5.1] — 2026-05-14

### Fixed

  - **Angle-bracket `#include <file>` navigation**: CTRL+CLICK and document links
    now resolve `#include <stdio.h>` directives against Pike's system include paths
    (from `pike --show-paths`). Previously these were explicitly skipped with a
    `return null` bail-out.

  - **UriError on Windows paths**: Replaced fragile `"file://" + encodeURI(path)`
    URI construction with Node.js `pathToFileURL()` across all handlers
    (definition, document link, background index). The old pattern produced
    malformed URIs on paths containing special characters, causing VSCode to
    throw "UriError: Scheme contains illegal characters".

  - **Fact-check audit of `docs/known-limitations.md`**: Corrected 5 factual
    errors — stale "PARTIALLY RESOLVED" / "MOSTLY RESOLVED" statuses for
    `for_statement` and `switch_statement` (both fully resolved), removed a
    fabricated `BLOCK_SCOPES` constant reference, removed stale line-number
    anchors from `typeof_()` entries, and fixed corrupted severity table headers.

## [0.5.0] — 2026-05-14

### Added

  - **Clickable `#include` navigation**: CTRL+CLICK on `#include "file"` directives
    now navigates to the target file. Also exposed as document links (underlined
    clickable path). Requires tree-sitter-pike v1.1.3+ for structured `preproc_include`
    node with `path` field.

  - **Corpus manifest management tool** (`scripts/manifest.ts`): Scans `corpus/files/`,
    parses `manifest.md`, detects drift between disk state and manifest entries.
    Supports `--sync` to apply changes, `--version <VERSION>` to bump the manifest
    version. Registered as `pike-corpus-manifest` Hermes skill.

  - **4-space indentation default**: New Pike files now default to 4-space
    indentation via `configurationDefaults` in the extension manifest. Configurable
    per-workspace and per-file through VSCode settings.

  - **Repository-based TextMate grammar**: Rewrote `pike.tmLanguage.json` with a
    repository-based structure using standard scope names (`storage.type.pike`,
    `entity.name.function.pike`, `entity.name.type.class.pike`, `variable.parameter`).
    Ensures consistent syntax highlighting across all VSCode themes.

### Changed

  - **Formatter default tab size**: Changed from 2-space to 4-space fallback when
    VSCode does not pass explicit formatting options.

  - **PikeWorker idle eviction**: Now calls `this.stop()` instead of raw
    `this.proc.kill("SIGTERM")`, ensuring SIGKILL escalation and proper cleanup
    on idle timeout.

  - **PikeWorker pending rejection**: `stop()` now rejects all pending promises
    in the response map before clearing it, preventing leaked promises on restart.

### Fixed

  - **EACCES during background indexing**: Permission errors (EACCES, EPERM, ENOENT)
    during workspace file indexing are now logged as warnings instead of errors
    and excluded from the error count. Expected on shared servers with inaccessible
    directories.

  - **Cross-file go-to-definition**: Navigation on imported/inherited symbols now
    uses `decl.sourceUri` to navigate to the original source file, not the file
    where the symbol was inherited into.

  - **Implicit class navigation fallback**: `import Foo` and `inherit Animal` now
    navigate to the top of the target `.pike`/`.pmod` file when no explicit `class`
    declaration is found (covers the common case where a `.pike` file IS the class).

  - **Corpus manifest sync**: 10 new corpus files that were on disk but not in the
    manifest have been added: `basic-int-ranges.pike`, `basic-string-types.pike`,
    `basic-type-conversions.pike`, `cross_import_a.pmod`, `err-syntax-partial.pike`,
    `err-type-member.pike`, `import-relative.pike`, `stdlib-array.pike`,
    `stdlib-mapping.pike`, `stdlib-string.pike`.

  - **Updated tree-sitter-pike WASM** to v1.1.3 with structured `preproc_include`
    node (upstream fix for TheSmuks/tree-sitter-pike#17).

## [0.4.3] — 2026-05-14

### Added

  - **SIGKILL escalation in PikeWorker.stop()**: If the Pike subprocess does not
    exit within 3 seconds of SIGTERM, the server escalates to SIGKILL. This
    prevents zombie Pike processes on shared SSH dev servers where resources are
    limited.

  - **Process signal handlers in server main.ts**: `process.on('exit')`,
    `process.on('SIGTERM')`, and `process.on('SIGINT')` handlers now call
    `worker.stop()` as a last resort, ensuring the Pike subprocess is cleaned up
    even when the Node server process is force-killed.

  - **Stale VSIX cleanup**: `build-vsix.sh` removes old VSIX files from `out/`
    before creating a new one. Previously they accumulated indefinitely.

  - **Shutdown test suite** (`tests/lsp/shutdown.test.ts`): 22 tests covering
    PikeWorker.stop() (subprocess termination, SIGKILL escalation, queue cleanup,
    idempotency), server onShutdown (diagnosticManager disposal, index clearing,
    autodoc cache clearing, LSP shutdown protocol), force-close resilience, and
    createPikeServer interface contract.

### Changed

  - **install-extension.sh**: Removed redundant `bun run build:extension` step
    (already done by `build-vsix.sh`). Cleaned up phase numbering.

### Fixed

  - **Build suffix doubling**: `build-vsix.sh` now strips any existing `+NNNNNN`
    build suffix from the version string before appending a new one, preventing
    corrupted version strings like `0.4.2+704238+704238`.

  - **VSIX install path mismatch**: `install-extension.sh` reads the actual VSIX
    path from a `.latest-vsix` marker file produced by `build-vsix.sh`, instead of
    guessing the filename. Previously it looked for `pike-language-server-0.4.2.vsix`
    (no suffix) but the build produced suffixed names.

  - **Stale OutputChannel logs**: `activate()` now calls `outputChannel.clear()`
    before logging anything. VSCode OutputChannel content survives window reloads,
    which caused old version entries from previous installs to accumulate and appear
    as if multiple versions were running simultaneously.

## [0.4.2] — 2026-05-13

### Added

  - **Structured init logging**: The entire extension startup sequence is now
    logged as numbered steps across both client and server. Each step logs
    before and after execution, so the last logged step identifies where
    startup failed. Client logs to the "Pike Language Server" output channel
    (`[init] step 1/6` through `step 6/6`). Server logs to stderr before
    connection (`[init] step 1/5` through `5/5`) and to the LSP console after
    (`[init] step 6` through `7e`). Tree-sitter initialization on the client
    side logs `[tree-sitter] step 1/4` through `4/4` to the VSCode console.

  - **Centralized error logging**: All server-side errors now route through
    `server/src/util/errorLog.ts` (`logInfo`, `logWarn`, `logError`). The format
    is `<ISO timestamp> <LEVEL> <message>`. Zero `connection.console.log/error`
    calls remain outside the logging module itself.

  - **Status bar error badge**: The status bar shows `(N errors)` with error
    styling when the server reports errors. Clicking opens the output channel.

  - **Global error handlers**: `main.ts` installs `uncaughtException` and
    `unhandledRejection` handlers before any other code runs, ensuring startup
    crashes are logged instead of silently swallowed.

### Fixed

  - **Dual connection.listen() crash**: Removed the `isDirectExecution()` entry
    block from `server.ts`. When esbuild bundled both `server.ts` and `main.ts`,
    two `connection.listen()` calls executed on the same stdio transport,
    corrupting LSP protocol state and causing `FullTextDocument._content` to
    become `undefined` — the root cause of "Cannot read properties of undefined
    (reading 'charAt')" on file open.

  - **Portable snapshot paths**: The harness now normalizes absolute paths
    embedded in Pike diagnostic messages (e.g. include resolution errors)
    using a `<ROOT>` placeholder. The `cpp-include.pike` snapshot no longer
    contains a machine-specific path, fixing CI on different environments.

## [0.4.1] — 2026-05-13

### Fixed

  - **Client-side tree-sitter initialization**: `TreeSitterSyntacticProvider.#init()`
    now calls `Parser.init()` before `Language.load()`. Without this call, the
    Emscripten WASM runtime (`C`) was never initialized, causing all tree-sitter
    operations on the client side to fail silently. This was the root cause of
    missing syntax highlighting and the "Unable to open: Cannot read properties of
    undefined (reading 'charAt')" error in v0.4.0.

  - **VSIX packaging**: `build-vsix.sh` now copies `web-tree-sitter.wasm` to
    `client/dist/` in addition to `server/dist/`. The client resolves WASM paths
    relative to `extension.cjs` (which lives in `client/dist/`), so the runtime WASM
    must be present there for `Parser.init()` to succeed.

## [0.4.0] — 2026-05-13

### Added

  - **pike-fmt integration**: `scripts/fmt.sh` wrapper and `fmt:check`/`fmt:write`
    npm scripts for formatting Pike source files in the repo. CI checks formatting on
    every push/PR via the `pike-fmt` job in `.github/workflows/ci.yml`.
  - **tree-sitter highlights for Neovim/Helix**: `queries/highlights.scm` provides
    syntax highlighting queries for nvim-treesitter and Helix via tree-sitter.
    Captures include `@keyword.import` for inherit/import, `@function.method`,
    `@variable.parameter`, `@constant`, and `@preproc`.

  - **TextMate grammar test**: `harness/__tests__/tmLanguage.test.ts` validates
    that the grammar JSON contains all required keyword patterns.

  - **languageConfiguration test**: `tests/lsp/languageConfiguration.test.ts`
    validates that `language-configuration.json` is valid JSON with all required keys.

  - **Skipped cross-file completion test**: `tests/lsp/completion.test.ts` includes
    a skipped test for cross-file inherited member completion, referencing the
    known limitation entry in `docs/known-limitations.md`.

  - **Open Issues tracked**: `TRACKING.md` Open Issues table now tracks
    TextMate grammar tokenization coverage and cross-file inherited member completion.

  - **tree-sitter workarounds annotated**: `server/src/features/declarationCollector.ts`
    now includes `TODO(tree-sitter-pike#2)` and `TODO(tree-sitter-pike#4)` markers
    on the remaining tree-sitter-pike grammar workarounds.

  - **Cross-file inheritance gap documented**: `docs/known-limitations.md` now
    documents that `Dog d; d->` returns only same-file members when `Dog`
    inherits from a cross-file class.

  - **AI agent scaffolding documented**: `CONTRIBUTING.md` now includes an
    "AI Agent Scaffolding" section describing `.omp/skills/` conventions.

  - **Neovim/Helix highlights documented**: `docs/other-editors.md` now includes
    setup instructions for nvim-treesitter and Helix tree-sitter queries.

### Changed

  - **Text document sync**: Switched from Full to Incremental sync
    (`TextDocumentSyncKind.Incremental`). Client now sends only the changed
    range per keystroke instead of the entire document, reducing latency on
    large files. Decision 0023.

  - **PikeWorker priority queue**: Converted the PikeWorker FIFO queue to a
    priority queue. Interactive requests (hover, completion, navigation) are
    now serviced before background work (diagnostics), preventing visible
    latency when the diagnostic manager is busy. Decision 0024.

  - **Completion quality**: Added `filterText` to all completion items so the
    client fuzzy-matches against the plain identifier regardless of label
    content. Added `detail` (type annotation) to declaration completions.

  - **Cancellation propagation**: Added `CancellationToken` checks to all LSP
    request handlers that were missing them: documentSymbol, documentHighlight,
    foldingRange, signatureHelp, codeAction, workspace/symbol, and formatting.
    All handlers now bail early when a newer request supersedes them.

  - **Selection range**: Implemented `textDocument/selectionRange` for
    shrink/expand selection. Walks the tree-sitter AST from cursor position
    upward, collecting ranges for meaningful node types (declarations, blocks,
    expressions). Decision 0025.

  - **On-type formatting**: Added `documentOnTypeFormatting` provider triggered
    by `}` and `;`. Reuses the existing pike-fmt formatter but returns only
    the edits near the trigger line for responsiveness. Decision 0025.

  - **Completion textEdit**: All completion items now include a `textEdit`
    that replaces the identifier prefix being typed. Fixes the "foo.bbar"
    doubling bug when completing after a dot. Decision 0025.

  - **Completion snippets**: Function and method completions now include
    LSP snippet tab stops for parameters (e.g., `write(${1:string})`).
    Gracefully degrades to plain insertion when type info is unavailable.
    Decision 0025.

  - **Call hierarchy**: Implemented `textDocument/prepareCallHierarchy`,
    `callHierarchy/incomingCalls`, and `callHierarchy/outgoingCalls`.
    Incoming calls use the cross-file reference index. Outgoing calls walk
    the tree-sitter AST to find `call_expression` nodes and resolve callees.
    Decision 0026.

  - **Code lens**: Added reference count annotations above function and
    method declarations. Uses the workspace index to count references across
    the workspace. Decision 0026.

  - **Code actions**: Added three new code action kinds:
    `source.fixAll` (apply all quick-fixes at once),
    `source.organizeImports` (sort and deduplicate import statements),
    `refactor.extract.variable` (extract selected expression to a local
    variable with auto-generated name). The codeActionProvider now
    advertises all supported kinds for VSCode's lightbulb menu.

  - **Syntax highlighting**: Expanded TextMate grammar (`client/syntaxes/pike.tmLanguage.json`)
    from 6 patterns (comments + strings only) to 21 patterns covering keywords
    (control flow, declaration, other), modifiers, type keywords, built-in constants,
    preprocessor directives, operators, and punctuation. Keywords, types, operators,
    and constants are now colorized immediately on file open with zero indexing delay.
    Previously only comments and strings were highlighted.

  - **Removed build artifacts**: `out/pike-language-server-*.vsix` and scratch
    files `test2.md`, `test-changelog.md` are no longer tracked by git.

  - **pike-fmt upgraded to v0.1.5**: Uses npm semver (`^0.1.5`). The npm package
    bundles `tree-sitter-pike.wasm` in `dist/`. `.pmod` files are now discovered
    by `pike-fmt` ([TheSmuks/pike-fmt#17]). `scripts/fmt.sh` sets `PIKE_FMT_WASM`
    to bypass a bundled-`__dirname` bug in `dist/cli.js` ([TheSmuks/pike-fmt#16]).
    A `postinstall` script (`scripts/postinstall-pike-fmt.js`) symlinks
    `web-tree-sitter.wasm` into `dist/` for the bundled tree-sitter runtime.

### Fixed

  - **Critical: client-side tree-sitter WASM loading broken** — esbuild's CJS output
    set `import.meta` to an empty object, making `import_meta.url` undefined.
    `web-tree-sitter` could not locate its WASM runtime, silently breaking
    semantic token highlighting in the editor.  The build script now patches
    the bundled output so `import_meta.url` resolves to the bundle's real path.

  - **Server `isMain` detection broken in Node.js** — `import.meta.main` is a
    Bun-only property; in Node.js it is always `undefined`, so the fallback
    branch never called `connection.listen()`.  Production use was unaffected
    (the `PIKE_LSP_STDIO` env-var guard in `main.ts` covers that), but running
    the server standalone under Node.js silently exited.  Replaced with a
    `process.argv[1]` comparison that works in both runtimes.

  - **Typecheck errors**: Fixed 21 TypeScript errors introduced in Phases B–D
    that were not caught locally. Added `'method'` to the `DeclKind` union type
    and all `Record<DeclKind, ...>` maps. Fixed `Reference` property access
    (`ref.line` → `ref.loc.line`) in call hierarchy and code lens. Fixed
    `SelectionRange` property access (`lastRange.start` →
    `lastRange.range.start`) in selection range. Fixed wrong variable name
    (`stdlibTopLevel` → `stdlibTopLevelNames`) in completion cache reset.

  - **Cross-file inherited member completion tests**: Fixed two structural syntax
    errors in `tests/lsp/completion.test.ts` that prevented cross-file inheritance
    completion tests from executing:
    1. Missing `});` closing brace on the US-001 test (~line 988), causing it to
       merge with the subsequent test.
    2. Extra `});` at end of file (~line 1286), causing a parse error.
    Removed the `describe.skip("Cross-file inherited member completion")` placeholder
    — the feature was already fully implemented; only the tests were broken.
    All cross-file inheritance tests now pass (US-001, CB-2, US-002, US-007, US-008).

  - **sigHelp.second-param SKIP → PASS**: `resolveSignature()` in
    `server/src/features/signatureHelp.ts` was looking up the class scope
    with `table.scopes.find(s => s.declarations.includes(classDecl.id))`.
    `Dog`'s `scopeId` is the file scope, not the class scope, so this
    returned the file scope — which does not contain `create`'s ID. The
    `createDeclId` was always `undefined`, causing the constructor lookup
    to fall through to stdlib (no `predef.Dog`) and return `null`.
    Fix: use `findClassScope(table, classDecl)` from `typeResolver.ts`,
    which correctly finds the class body scope via `kind === 'class'`
    and range containment.

  - **textDocument/references respects includeDeclaration**: The `onReferences`
    handler now adds the declaration location to the results when
    `params.context.includeDeclaration` is `true`, in both cross-file and
    same-file paths with duplicate-avoidance logic.

  - **documentLink fallback for unresolvable modules**: `collectInheritLink`
    in `documentLink.ts` now emits a `pike://modules/...` link even when the
    module cannot be resolved, instead of silently omitting the link.

  - **health-check.ts test suite**: Fixed 6 needle/position issues and 1 test
    structure error in the LSP health-check test file (`tests/health-check.ts`):
    `refs.method`, `refs.parameter`, `rename.prepare-valid`, `rename.execute`,
    `highlight.variable`, `hover.variable-type`, and `codeAction.unused-var`.

## [0.3.3-beta] — 2026-05-05
## [0.3.5-beta] — 2026-05-06

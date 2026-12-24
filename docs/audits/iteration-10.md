# Audit Iteration 10 — What a Production Server Has That This One Lacks, and What Pike Tooling Lacks

Date: 2026-12-24

Scope: the released 0.10.2 server and extension, the published pike-fmt 0.1.10,
and the wider Pike tooling ecosystem. Earlier iterations asked "does what we
advertise answer?". This one asks three other questions: what does a production
language server have that this one lacks, which developer tools does Pike lack,
and which bold ideas does stock Pike 8.0.1116 make cheap.

The work that follows from this record is tracked in
[the production backlog](../plans/2026-12-24-production-backlog.md).

## Method

Four finders worked in parallel, then one verifier tried to refute every claim.

| Slice | Question | Findings |
|---|---|---|
| A | The server against rust-analyzer, gopls, clangd and the LSP specification | 45 |
| B | The Pike ecosystem against Go, Rust, Python, Zig, Lua, Elixir and others | 49 |
| C1 | Eight runtime probes run on stock Pike 8.0.1116 | 13 |
| C2 | Nine static and platform probes run against the built server | 14 |

Every finding carries a repository `file:line`, a URL that was read in full, or
a command with its real output. The verifier re-ran the probes, re-read the
code and re-checked the ecosystem claims live. Of 121 findings it confirmed
111, confirmed 10 in part, and refuted none. Its corrections are printed under
each finding and they take precedence over the finder's text.

Prototypes from the probes are small scripts, not products. They show that a
mechanism works on stock Pike; they were written against hand-picked inputs.

## Headline

**The largest problem is not a missing feature. Several advertised features do
not work with real Pike or real clients, and one of them damages working code.**

- **Rename changes what programs do.** Renaming every declaration in the corpus
  through the server and re-running the programs changed 29 of the 234 renames
  that a runnable program exercises: 16 no longer compile, 10 fail at run time
  and 3 print something different.
- **Find References misses uses that Go to Definition resolves**: 10 of 354 in
  the corpus, and 312 of 1,992 (15.7%) on a sample of 400 Roxen definitions.
- **Two of the three compiler quick fixes can never fire**, because they match
  messages Pike 8.0 does not print. Their tests pass on hand-written messages.
- **Extract to variable can write code that does not compile**, and in a loop
  condition writes code that never terminates.
- **"Refactor…" never offers Extract to variable**, because requested kinds are
  compared as exact strings.
- **The reference-count lens opens nothing** in VS Code (read from the code and
  the documentation, not clicked).
- **Completion after `->` is empty where Go to Definition already knows the
  type**, because the two features use different type engines.
- **A Roxen marker file switches off compiler diagnostics** for its folder and
  every folder below it, without telling the user.
- **Opening a file can execute code** when compiler diagnostics are on. VS Code
  is covered by Restricted Mode; other editors have no gate. Details are
  withheld here until the fix ships.

**The best bold result** is that the compiler will hand over the exact type of
any expression at a position, locals included, in about 0.1–0.2 ms on top of a
compile. That is a real path out of issue #233 and the remaining part of #235.

**The cheapest reach** is distribution: the extension had 31 installs against
1,539 for a 2019 syntax-only extension, it is not on Open VSX, and no editor
registry lists the server.

## pike-fmt 0.1.10: measured separately

The published 0.1.10 (the same source the server imports) was run over the 90
corpus files and 463 Roxen 6.1 files (198,511 lines) in both modes. Token
streams before and after were compared with Pike's own `Parser.Pike.split`.

| Check | Default mode | `--operator-spacing` |
|---|---|---|
| Crashes | 0 of 553 | 0 of 553 |
| Not idempotent | 0 | 37 Roxen files |
| Corpus files whose tokens change | 0 of 90 | 20 of 90 |
| Roxen files whose tokens change | 5 (string contents) | 312 of 463 |

- **Default mode changes string values.** Trailing spaces inside multi-line
  `#"…"` strings are stripped: 15 strings in 5 Roxen files.
- **Default mode flattens alignment.** Interior runs of spaces collapse, in
  code and in 652 `#define` lines across 151 files, and continuation lines lose
  their alignment. It rewrote 421 of the 463 Roxen files.
- **CRLF files are converted to LF** without an option.
- **`pike-fmt -w` corrupts files that are not UTF-8.** It reads and writes
  UTF-8 only, so a Latin-1 `©` came back as the replacement character. 241 of
  the 463 Roxen files are not valid UTF-8. The editor path is not affected.
- **The installed `pike-fmt` command does not start**: `dist/cli.js` has no
  `#!/usr/bin/env node` line.
- **`--operator-spacing` breaks code.** `int f() { return 1; }` becomes
  `int f(){return1;}`, and `"a.  b"` becomes `"a. b"`.
- **Nothing in its test suite asserts that tokens are preserved**, and nothing
  runs it against a large real codebase.
- Speed was measured under load (average 23) and is to be re-measured: 1.3–1.5 s
  in-process for a 14,296-line file.

The harness (`harness.ts`, `tokcmp.pike`, `kinds.pike`) is kept with the probe prototypes named in the backlog until its checks land in both repositories.


## A. Language server against production servers

The orchestrator's capability diff is correct. I confirmed it at server/src/serverCapabilities.ts:43-137 and by sending the missing requests to the built server, which answered "Unhandled method" for textDocument/diagnostic, workspace/diagnostic, moniker, linkedEditingRange, executeCommand and willRenameFiles. The only dynamic registration is didChangeWatchedFiles.

The missing protocol methods are not the most important gap. Several features that are already advertised do not work with real Pike or real clients:
- Two of the three quick fixes match messages that Pike 8.0 never prints.
- The reference-count lens runs a VS Code command that shows no UI.
- "Refactor..." never offers Extract to variable.
- Extract to variable can write code that does not compile, or that loops forever.
- Completion uses a weaker type engine than Go to Definition, so it is empty where definition and hover answer.
- One Roxen file in a folder silently turns off compiler diagnostics for its neighbours.

Corrections to the brief:
- Upstream Pike contains no .mmod files (0, against 70 .cmod files), so .mmod should be questioned, not supported.
- A missing Workspace Trust declaration is safe in VS Code, because the default disables the extension in Restricted Mode. The exposed users are those on other editors.
- Pike has no "implicit mixed" or sprintf gap to fill from scratch. The compiler already checks sprintf argument counts, and `#pragma strict_types` gives the mixed warnings.
- Issue #257 looks stale: npm serves 0.10.2 with SLSA provenance.

The best bold idea is A-typed-probe. Assigning an expression to an impossible type makes Pike print its real type, and one compile typed 7 of 9 expressions, including the result of `map()`. With compile-verified refactorings (A-verified-edits) it uses the compiler in a way I have not seen in another server.

How I probed: node server/dist/server.mjs --stdio through tools/lsp-audit/lsp-stdio.mjs, a fresh XDG_CACHE_HOME per run, and Pike 8.0.1116. Each finding quotes its own input. The fixtures are deleted. Seven small probe scripts remain in the slice-A scratch directory.

### Completion after -> is empty where Go to Definition and hover already know the type

`A-completion-second-engine` · area: 2 Semantics · effort M · value high · table-stakes · verifier: **confirmed**

**Gap.** The server has two type engines. Definition and hover follow expressions through ExpressionTyper. Completion uses the older assignedType/resolveTypeName path. For the same receiver, definition lands on the member while completion offers nothing. This is a larger everyday gap than #233, and #235 does not describe it.

**Evidence.** Probe with `class Dog { int age; Dog pup() { return this; } } Dog make() { return Dog(); }`. Completion after `->ag` lacks `age` for `mixed a = make()`, `mixed b = ds[0]` (array(Dog) ds), `foreach (ds, mixed c)`, `mixed d = make()->pup()` and `object g = Dog()`. Definition and hover on `->age` answer for all five (definition at line 0, character 16; hover `int age`). Only `Dog h = make()` completes. Code: server/src/features/completion-items.ts:250-300 (resolveTypeMembers) against server/src/features/expressionType.ts:51.

**Proposal.** Give completion the values that ExpressionTyper.values() returns for the receiver node, and list the members of the programs it finds. Delete the assignedType path for member access once the audit sweep shows no loss. Add a parity test: wherever definition resolves `expr->name`, completion after `expr->` must contain `name`.

**Caveats.** Tested on one-file cases, not on Roxen.

**Verifier checked.** My own LSP probe against server/dist: for mixed a=make(), ds[0], foreach mixed c, make()->pup(), and object g=Dog(), completion after ->ag returned 0 items, while definition (0:16) and hover (int age) answered on all five. Dog h=make() completed. ExpressionTyper is imported only by accessTarget.ts; completion-items.ts:252-296 uses resolveTypeName/resolveType.

### Two of the three compiler quick fixes can never fire with real Pike

`A-quickfix-dead` · area: 3 Code actions · effort S · value high · table-stakes · verifier: **confirmed**

**Gap.** "Add import" needs the message `Undefined identifier 'X'` with quotes. Pike prints `Undefined identifier X.` The arity fix needs `Wrong number of arguments to f()` or `Expected N, got M`. Pike prints `Too few arguments to f (got 1).` The tests pass because they feed hand-written messages, which the repository's own oracle rule forbids. In practice 1 of about 225 distinct compiler message strings has a fix: `Unused local variable`.

**Evidence.** server/src/features/codeAction.ts:66, 154-161 (regexes). Real output of `pike` 8.0.1116: `Undefined identifier Sttdio.` and `Too few arguments to add (got 1).` Codeaction requests on 11 real compiler diagnostics returned 0 quick fixes. Pike 8.0 source language.yacc:4031 has "Undefined identifier %S.", and grep for "Wrong number of arg" in language.yacc, las.c, program.c, lex.c, pike_types.c and cpp.c finds nothing. Invented messages: tests/lsp/codeaction-arity.test.ts:58, tests/lsp/codeAction.test.ts:285.

**Proposal.** Fix the patterns and generate the test messages by running `pike`. Then add fixes for the frequent messages: undefined identifier (did you mean, add import), `Index 'flaten' not present in module Array` (nearest member name), too few or too many arguments, bad type in assignment (insert cast), wrong return type, deprecated `static` to `protected` and `nomask` to `final`.

**Caveats.** 225 is a grep count of distinct string literals in six C files, not a count of reachable messages. Even when repaired, the arity fix would insert the word `mixed` as an argument (codeAction.ts:243).

**Verifier checked.** Opened a file with real errors: `Undefined identifier Sttdio.`, `Too few arguments to add (got 1).`, `Index 'flaten' not present in module Array.`. codeAction with those diagnostics returned []. Regexes: codeAction.ts:66 (needs quotes) and 154-161. Pike 8.0 language.yacc:4031 is `Undefined identifier %S.` and has no `Wrong number of arg`.

**Verifier correction.** I checked only language.yacc, not the other five C files, and did not recount the 225 message strings. Also, 'Sttdio' would get no import fix even with a repaired regex: codeAction.ts:127 requires an exact stdlib module name. The useful fix is did-you-mean, not add import.

### Extract to variable can write code that does not compile or never ends

`A-extract-breaks-code` · area: 3 Code actions · effort M · value high · table-stakes · verifier: **confirmed**

**Gap.** The action works on one line of text and puts the declaration at the start of that line. In a call that spans lines it lands inside the argument list. In a one-line function it lands outside the function. In a braceless if/else it splits the statement. In a while condition it takes the value once, so the loop never ends. The validity check parses only the new declaration, never the result.

**Evidence.** server/src/features/codeActionSourceActions.ts:113-152 and 220-231. Applied edits compiled with pike 8.0.1116: `max(a,\n    b + 1)` gives `syntax error, unexpected TOK_MIXED_ID, expecting ')'`. `int add(int a, int b) { return a + b; }` gives `Undefined identifier a.` `if (a) total = a * b; else total = a - b;` with `a - b` selected gives `else without if.` `while (a + b < 10) a++;` becomes `mixed extracted = a + b; while (extracted < 10) a++;`, which compiles and never terminates.

**Proposal.** Work on the syntax tree. Accept only a selection that is exactly one expression node, find the enclosing statement in a block, insert there, add braces for a single-statement body, and decline loop conditions and short-circuit operands. Reparse the whole edited text before offering it. Use the inferred type instead of `mixed`.

**Verifier checked.** The server returned the wrong edits for the multi-line call, the while condition and the one-line function (declaration inserted at column 0). Compiled the results with pike 8.0.1116: `syntax error, unexpected TOK_MIXED_ID, expecting ')'`, `Undefined identifier a.`, and `else without if.`. codeActionSourceActions.ts:113-152 parses only the new declaration.

**Verifier correction.** The if/else case was built by hand from findStatementStart (line 220); my selection for that one was misaligned, so I did not get its edit from the server.

### Read any expression's type out of the compiler by provoking a type error

`A-typed-probe` · area: 2 Semantics · effort M · value high · moonshot · verifier: **confirmed**

**Gap.** #233 treats runtime type inference as a choice between formatting typeof() and deleting it. The `typeof` constant is written at file scope, so it cannot see locals. The compiler does know local expression types, but no request asks for them.

**Evidence.** With `class __K { int __k; } typedef multiset(__K) __Probe;` and `{ __Probe p = EXPR; }` inside a function, one pike 8.0.1116 compile printed `Got     :` lines for 7 of 9 probes: `ds[0]` as Dog, `make()->pup()` as Dog, `m["x"]` as array(int), `m["x"][0]` as int, `Stdio.File()->read` as its full function type, `argv / 2` as array(array(string)), and `map(ds, lambda(Dog d) { return d->age; })` as array(int). A variable declared mixed and a bare lambda gave no line. File-scope wrapper: server/pike/worker.pike:322-325.

**Proposal.** Replace the `typeof` worker method with `types_at`. The server inserts one probe per wanted expression on the original line numbers, sends one compile, and reads the types from the messages it already parses as expected_type and actual_type. Use it for hover on any selection, inferred-type hints on `mixed` locals, typed extract-variable, and a fallback receiver type for completion. Cache by content hash.

**Caveats.** Costs one compile per request, so it belongs behind a cache or on idle. Not usable for Roxen files that stock Pike cannot compile. Classes print as anonymous implements-types with the name in front, which needs parsing.

**Verifier checked.** One compile with `typedef multiset(__K) __Probe` printed Got lines for ds[0], make()->pup(), m["x"], argv/2, map(ds, lambda), and Stdio.File()->read. A mixed variable printed none. File-scope wrapper: worker.pike:243.

**Verifier correction.** A lambda with declared types does give a line (`function(int : int)`). Build that one, not both. The cost is about 0.1-0.2 ms plus compiling the file, not a moonshot.

### Only offer refactorings that Pike has compiled

`A-verified-edits` · area: 3 Code actions · effort L · value high · differentiator · verifier: **confirmed**

**Gap.** No code action or rename checks its result with the compiler, although a warm Pike worker is running. The extract-variable failures above reach the user for that reason.

**Evidence.** server/src/features/navigationRefactoring.ts:117-126 returns edits directly, and 152-168 returns a rename edit without any compile. The worker can already compile unsaved text with unsaved dependencies: server/pike/worker.pike:109-162.

**Proposal.** In codeAction/resolve and in rename, compile the edited files in memory and compare the diagnostics before and after. Refuse, or mark as disabled with a reason, any edit that adds an error. A later step for renames: compare the dumped programs before and after with names normalised, which would show that behaviour did not change.

**Caveats.** The program-comparison step is an untested idea. Adds one compile per resolved action. Does not apply to Roxen files.

**Verifier checked.** navigationRefactoring.ts:114-126 returns actions directly; 150-168 returns the rename edit with no compile. worker.pike handle_diagnose accepts unsaved source plus `dependencies`.

**Verifier correction.** A compile check cannot catch the infinite loop from extract-variable, since that code compiles. Files that already have errors need a before/after comparison. It also needs the trust gate, because compiling runs code.

### One Roxen file in a folder silently turns off compiler errors for every other file there

`A-roxen-silences-neighbours` · area: 8 Roxen · effort S · value high · table-stakes · verifier: **confirmed**

**Gap.** In the default auto mode a plain Pike file next to a Roxen module counts as Roxen, and the diagnose step skips the compiler for Roxen files. The user sees a clean file with real type errors and no message.

**Evidence.** Folder with col.pike containing `int a = 1; string b = "x"; a = b;`. Without a Roxen file the server reports `Bad type in assignment. Expected: int Got: string`. After adding tag.pike (`#include <module.h> inherit "module";`) to the folder, the same open gives an empty list. Code: server/src/features/diagnosticManager.ts, runDiagnose, `if (this.isRoxenDocument?.(uri) || namesRoxenRuntime(source))`. Directory rule: server/src/features/roxenActivation.ts:7-20.

**Proposal.** Do not let directory inheritance decide diagnostics. Skip the compiler only when the file itself carries a marker or names the Roxen runtime. Alternatively compile neighbours and drop only the errors that name Roxen globals. Show "Roxen file: compiler checks are off" in the status bar when they are off.

**Verifier checked.** Same col.pike opened twice: alone it gives `Bad type in assignment`; beside tag.pike with `#include <module.h>` it gives []. diagnosticManager.ts:298; roxenActivation.ts inheritsFromDirectory.

**Verifier correction.** Wider than stated: the walk goes up to the workspace root, so one marked file in a parent folder silences every folder below it.

### Clicking "N references" does nothing in VS Code, and other editors do not know the command

`A-codelens-no-ui` · area: 5 Client UX · effort S · value high · table-stakes · verifier: **confirmed**

**Gap.** The lens calls `vscode.executeReferenceProvider`, which returns locations and opens no view. The result is dropped. In every other client the command name `pike.showReferences` does not exist.

**Evidence.** client/extension.ts:480-489. VS Code commands reference (https://raw.githubusercontent.com/microsoft/vscode-docs/main/api/references/commands.md, line 113): "Execute all reference providers ... (returns) A promise that resolves to an array of Location-instances." The peek command is separate: `editor.action.peekLocations` (line 384). Server side: server/src/features/codeLens.ts:92-96. The only lens test checks the command name: tests/lsp/codeLens.test.ts:118.

**Proposal.** Await the locations and pass them to `editor.action.peekLocations`. Let clients say in initializationOptions whether they support the command, and send a title-only lens otherwise. Add a VS Code integration test that runs the command.

**Caveats.** Read from code and documentation. I did not click it in a running VS Code.

**Verifier checked.** client/extension.ts:481-489 calls vscode.executeReferenceProvider and drops the result. VS Code commands.md:113-117 says it returns Location[]; peekLocations is a separate command at line 384. codeLens.ts:94 sends pike.showReferences. codeLens.test.ts:118 checks only the name.

**Verifier correction.** Read, not clicked in a running VS Code. The code comment claiming 'same UI as Shift+F12' contradicts the documentation.

### "Refactor..." never offers Extract to variable, because code action kinds are compared by exact string

`A-only-filter` · area: 1 Protocol · effort S · value high · table-stakes · verifier: **confirmed**

**Gap.** The specification says kinds are hierarchical. The server compares `context.only` with exact strings, so `refactor`, `source` and even its own advertised `refactor.extract.variable` match nothing. The getter/setter and AutoDoc actions ignore the filter completely and are returned for `quickfix` and `source` requests.

**Evidence.** server/src/features/codeAction.ts:333-336. Probe on a selected expression: only ["refactor"], ["refactor.extract.variable"] and ["source"] each return no extract action, while ["refactor.extract"] and no filter return it. On a member, ["quickfix"] and ["source"] return the getter and setter actions. VS Code's RefactorAction (Ctrl+Shift+R) requests CodeActionKind.Refactor: vscode src/vs/editor/contrib/codeAction/browser/codeActionCommands.ts:133-170. grep for `only` in getterSetter.ts and autodocTemplate.ts finds nothing.

**Proposal.** Add one helper, `kindRequested(only, kind)`, that matches equal kinds or dotted prefixes. Use it in all three action producers.

**Verifier checked.** Probe: only=[refactor], [refactor.extract.variable] and [source] return no extract action; [refactor.extract] and no filter do. Getter/setter actions came back for quickfix and source. codeAction.ts:333-336. VS Code RefactorAction uses CodeActionKind.Refactor.

### Compile-time code execution when a file is opened, and only VS Code has a gate

`A-code-execution-on-open` · area: 7 Security · effort M · value high · differentiator · verifier: **confirmed**

Details are withheld from this public record until the trust gate (backlog item S1) is released, as `.github/SECURITY.md` asks. The full finding is kept with the maintainer.

### Declare Workspace Trust as limited, so syntax features survive Restricted Mode

`A-workspace-trust-limited` · area: 5 Client UX · effort S · value medium · table-stakes · verifier: **confirmed**

**Gap.** There is no `capabilities` block. In VS Code this is safe by default: an undeclared extension is disabled in Restricted Mode. The cost is that a user browsing an untrusted Pike repository gets nothing, not even outline or go to definition, and no explanation.

**Evidence.** grep for untrustedWorkspaces in extension.package.json finds nothing. The VS Code Workspace Trust guide (https://raw.githubusercontent.com/microsoft/vscode-docs/main/api/extension-guides/workspace-trust.md, read in full): "It will be disabled when a workspace is in Restricted Mode ... it is a best practice to set the appropriate value". rust-analyzer declares supported: false with a description (editors/code/package.json).

**Proposal.** Set `untrustedWorkspaces: { supported: "limited" }` with restrictedConfigurations for path, pikeHome, modulePaths, includePaths, programPaths and worker.ldLibraryPath. Start the server with the worker off until onDidGrantWorkspaceTrust fires. `pike --show-paths` must also use only the user-level path setting.

**Verifier checked.** No `capabilities` or `untrusted` in extension.package.json. workspace-trust.md:66 confirms that undeclared means disabled in Restricted Mode. rust-analyzer declares supported:false with a description.

**Verifier correction.** The path settings are scope machine-overridable, so a workspace can choose the Pike binary. That makes restrictedConfigurations necessary, not optional.

### Only the first folder of a multi-root workspace is served

`A-multi-root` · area: 1 Protocol · effort L · value medium · table-stakes · verifier: **confirmed**

**Gap.** The server reads rootUri or rootPath and ignores workspaceFolders. A second folder is never on the module path and never searched. A client that sends only workspaceFolders gets no workspace at all. rootUri is deprecated in the protocol.

**Evidence.** server/src/serverInitHandler.ts:111 `params.rootUri ?? params.rootPath ?? ""`. grep for workspaceFolders in server/src and client/*.ts finds nothing. Probe with folders ws and ws2: workspace/symbol for a function in ws2 returns 0 results. With rootUri null and one workspace folder: 0 results.

**Proposal.** First use workspaceFolders[0] when rootUri is missing. Then keep a list of roots: each contributes to scanning and to the module, include and program paths, with per-folder settings, and handle didChangeWorkspaceFolders. pike.languageServer.modulePaths would become resource-scoped.

**Verifier checked.** Probe: workspace/symbol for a function in the second folder returns []; rootUri null plus one workspaceFolder returns []; control with rootUri set finds it. serverInitHandler.ts:111. grep workspaceFolders finds nothing.

**Verifier correction.** The null-rootUri fallback is a few-line fix with real value for other editors. Split it from the large multi-root work.

### A header changed on disk is never noticed, and hover then shows an empty box

`A-header-watch` · area: 7 File watching · effort S · value high · table-stakes · verifier: **confirmed**

**Gap.** No watcher covers `.h` files, so a git checkout or an edit in another program leaves the includer with old positions. The file text is read fresh while the position is old, so the answer is garbage instead of merely stale.

**Evidence.** Watchers: server/src/serverLifecycle.ts:239-243 (`**/*.pike`, `**/*.pmod`) and client/extension.ts:399 (`**/*.{pike,pmod,mmod}`). Probe: hdr.pike includes defs.h with `#define HDR 5`, and hover shows it. After rewriting defs.h as two blank lines and `#define HDR 99`, hover returns an empty code block. After a manual didChangeWatchedFiles event for the .h file it shows `#define HDR 99`.

**Proposal.** Watch `**/*.h` and the exact paths of all files that are actually included, whatever their extension, using relative patterns registered as the include graph grows. Return no hover when the text at a stored position no longer holds the name.

**Caveats.** Related to #248 and #251, but neither describes the missing watcher.

**Verifier checked.** Reproduced exactly: hover `#define HDR 5`, then an empty code block after rewriting defs.h, then `#define HDR 99` after a manual didChangeWatchedFiles. Watchers: serverLifecycle.ts:239-243, client/extension.ts:399.

### Diagnostic codes are line numbers

`A-diagnostic-codes-are-lines` · area: 1 Protocol · effort M · value high · table-stakes · verifier: **confirmed**

**Gap.** A compiler message gets the code P2 plus its line number, and a parse error gets P1 plus its index in the file. The same mistake has a new code on every line, so codes cannot be looked up, filtered, suppressed or linked to documentation. There is no codeDescription.

**Evidence.** server/src/features/diagnosticUtils.ts:172 and 234: `code: pd.code ?? \`P2${String(pd.line).padStart(4, "0")}\``. server/src/features/diagnostics.ts:194 `P1${String(index)...}`. Live: line 9 gives P20009, line 11 gives P20011 for the same kind of message. The worker already computes a category (server/pike/Common.pike:98-116) that the server does not use.

**Proposal.** Give each compiler message family a stable name such as `undefined-identifier` or `too-few-arguments`, taken from the category code in Common.pike. Publish one documentation page per code with a bad and a good example checked by Pike, and link it with codeDescription.href.

**Verifier checked.** diagnosticUtils.ts:155 and 221. Live: line 6 gives P20006, line 8 gives P20008, and three different messages on line 8 share P20008.

**Verifier correction.** Line numbers are 155 and 221, not 172 and 234. Lint diagnostics do have stable codes (P3001). Stable codes alone are S; the documentation pages make it M.

### Pike's strict checks are already wired in and never switched on

`A-strict-types-lint` · area: 4 Lint · effort S · value high · differentiator · verifier: **confirmed**

**Gap.** `#pragma strict_types` makes the compiler report assignments from mixed and similar risks. The worker accepts a `strict` flag, but no caller sends it and no setting exists. If it were switched on today, every line number would be off by one.

**Evidence.** server/pike/worker.pike:147-150 prepends the pragma as an extra line. server/src/features/pikeWorker.ts:212 and 226 pass `strict ?? false`. diagnosticManager.ts requestDiagnose sets no strict. Direct worker call with `string s = m;` on line 3: strict 0 gives no diagnostics, strict 1 gives `An expression of type mixed cannot be assigned to a variable of type string.` reported at line 4.

**Proposal.** Add the setting `pike.languageServer.strictTypes: off | hint | warning`. Follow the pragma with a line directive, or subtract one. Show messages that appear only in strict mode at the chosen severity. Offer a code action that adds the pragma once a file is clean.

**Verifier checked.** worker.pike:147-150 prepends a line; pikeWorker.ts:226 is the only place strict appears; no setting exists. Direct test: `string s = m` on line 3 gives nothing without the pragma and is reported at line 4 with it.

### Four lint rules, no configuration, no suppression

`A-lint-depth` · area: 4 Lint · effort M · value medium · table-stakes · verifier: **confirmed**

**Gap.** Only unused symbols, unreachable code, missing return and unused imports exist. Rules cannot be turned off or suppressed. lua-language-server documents more than 60 diagnostics with per-code settings. Some families do not need building: Pike already reports sprintf argument counts, deprecated calls, private-but-unused members and noop soft casts.

**Evidence.** server/src/features/lintRules/index.ts:43-77. The options exist, but diagnosticManager.ts calls runLintRules(tree, table, source) without them. LuaLS list: https://luals.github.io/wiki/diagnostics/. Pike output: `Too few arguments to sprintf (got 2).`, `Warning: Calling a deprecated value.`. `if (x = 3)` gives no message from pike -w or the server.

**Proposal.** Add rule settings and a `// pike-lsp: ignore <code>` comment. First new rules, in order: assignment in a condition, a local that shadows a member or an outer local, a comparison that is always constant, an empty branch from a stray `;`, a duplicate mapping key or case, a mapping changed while iterated, UNDEFINED compared with ==. Skip naming and complexity rules.

**Verifier checked.** lintRules/index.ts runs four rules; diagnosticManager.ts:473 passes no options. `if (x = 3)` produced no message from the server.

**Verifier correction.** I did not count the LuaLS rules exactly. The proposed ignore comment depends on stable codes, so do A-diagnostic-codes-are-lines first.

### No pull diagnostics and no whole-workspace check

`A-pull-diagnostics` · area: 1 Protocol · effort L · value high · table-stakes · verifier: **confirmed**

**Gap.** Errors exist only for open files. After changing a base class the user cannot see what broke elsewhere. Pushed diagnostics carry no document version, so a client cannot drop late ones.

**Evidence.** textDocument/diagnostic and workspace/diagnostic answer "Unhandled method". server/src/features/diagnosticManager.ts, publishDiagnostics: `sendDiagnostics({ uri, diagnostics: truncated })` with no version, and the probe confirmed the field is absent. onDidClose publishes an empty list.

**Proposal.** First add the version. Then add diagnosticProvider with resultId set to the content and dependency hash the server already computes. Finally add a command "Check workspace" that compiles files in dependency order at background priority and reports progress. Expose the same thing as `pike-language-server check` for CI.

**Verifier checked.** textDocument/diagnostic and workspace/diagnostic answered `Unhandled method`. Published params had no version key. diagnosticManager.ts:440 and :213 (empty list on close).

### The compiler's unused-variable warning hides the better lint message

`A-unused-local-range` · area: 1 Protocol · effort S · value medium · table-stakes · verifier: **confirmed**

**Gap.** When Pike warns `Unused local variable unused.`, the server drops its own lint message for that line. That one marks the exact name and fades it. The replacement has a zero-width range at the start of the line and no Unnecessary tag. The message does name the symbol, so #230 does not cover it.

**Evidence.** Probe line `  int unused;`: with other errors in the file the lint gives range 6-12 with tag 1. In a clean file the published diagnostic is range 2-2, source pike, no tags. No pattern for this message in PIKE_MSG_PATTERNS, server/src/features/diagnosticUtils.ts:250-277. Suppression by line: 125-135.

**Proposal.** Add patterns for `Unused local variable X.` and `X is private but not used anywhere.`, and set DiagnosticTag.Unnecessary for them. Suppress a lint message only when the compiler reported the same thing, not whenever it reported anything on the line.

**Verifier checked.** clean.pike: `Unused local variable unused.` at 2-2 with no tags. The same variable in a file with errors: lint range 6-12, tags [1]. PIKE_MSG_PATTERNS has no pattern for it.

**Verifier correction.** Extra defect seen: `width is private but not used anywhere.` lands on the class's closing brace line, so the user gets it twice, once in the wrong place.

### Deprecation is known but shown almost nowhere

`A-deprecated-everywhere` · area: 1 Protocol · effort S · value medium · table-stakes · verifier: **confirmed**

**Gap.** Pike has `__deprecated__` and AutoDoc has `@deprecated`. The server's semantic token legend declares a deprecated modifier but never sets it. Outline, completion and the deprecated-call warning carry no deprecated tag. Only hover for `//! @deprecated` says it.

**Evidence.** server/src/features/semanticTokens.ts passes only isClassScope to tokenModifiersForDecl, never isDeprecated. Probe: 0 tokens with the bit, documentSymbol for `//! @deprecated int oldfn()` has no tags, completion has 0 tagged items, and `Calling a deprecated value.` is published with range 0-0 and no tag. Hover on a method declared `__deprecated__ void old()` shows plain `void old()`.

**Proposal.** Record deprecated on the Declaration from the modifier and the doc comment. Feed it to semantic tokens, SymbolTag, CompletionItemTag, hover and DiagnosticTag.Deprecated. Place the compiler warning on the called name.

**Verifier checked.** 0 tokens with the deprecated bit; documentSymbol has no tags; `Calling a deprecated value.` published at 0-0 without a tag; hover on `__deprecated__ void old()` shows `void old()`.

**Verifier correction.** Semantic tokens are off by default for Pike in VS Code (extension.package.json:102), so the outline, completion and DiagnosticTag parts matter more than the token modifier.

### The server ignores what the client says it supports

`A-client-capabilities` · area: 1 Protocol · effort S · value medium · table-stakes · verifier: **confirmed**

**Gap.** Only two client capabilities are read. A client without snippet support gets raw `${1:int w}` text inserted, and a client that asked for plain text gets markdown. No position encoding is announced. The UTF-16 positions themselves are correct for non-ASCII source.

**Evidence.** server/src/serverInitHandler.ts:113-116 reads watched files and semantic token refresh only. Probe with snippetSupport:false and contentFormat ["plaintext"]: completion returns insertTextFormat 2 with newText `Shape(${1:int w})`, and hover returns kind markdown. Definition after `"åäö😀"` on the same line lands correctly.

**Proposal.** Store a small ClientFeatures record at initialize and use it for snippets, markup kind, tags, relatedInformation and hierarchical symbols. Answer positionEncoding "utf-16" explicitly. UTF-8 negotiation has little value here, because tree-sitter positions are already UTF-16.

**Verifier checked.** With snippetSupport:false and contentFormat [plaintext]: completion returned insertTextFormat 2, `Shape(${1:int w})`; hover kind markdown; positionEncoding undefined. Definition after a string holding an emoji was correct. grep for snippetSupport/contentFormat in server/src finds nothing.

### Compiler messages lose their context: no related information, and one mistake shows as three errors

`A-related-information` · area: 1 Protocol · effort M · value medium · table-stakes · verifier: **partly**

**Gap.** Errors never point to the declaration they concern, and errors from an included file have no link to that file. Follow-up lines are published as separate errors.

**Evidence.** grep for relatedInformation in server/src finds nothing. Probe: `Array.flaten(({1}))` publishes three errors on one line: `Index 'flaten' not present in module Array.`, `Indexed module was: Array.` and ``Too many arguments to `() (function call)``. Included-file errors are flattened to `name:line: message` in server/src/features/diagnosticUtils.ts:160-174.

**Proposal.** Fold `Indexed module was` into the previous message in Common.pike. Drop the follow-on `() error when the callee was already reported on that line. Attach relatedInformation with the called function's declaration, and the real location for errors in headers.

**Verifier checked.** grep: server/src/features/lintRules/unreachableCode.ts:153 sets relatedInformation. Probe: Array.flaten gives three separate errors on one line, including `Indexed module was: Array.`.

**Verifier correction.** The claim 'grep for relatedInformation finds nothing' is false: the unreachable-code lint uses it. The core claim stands for compiler messages: none has relatedInformation, and header errors are flattened to text (diagnosticUtils.ts:140-157).

### Refactorings stop at extract variable and getters/setters

`A-refactor-catalogue` · area: 3 Code actions · effort L · value high · table-stakes · verifier: **confirmed**

**Gap.** Missing against gopls or rust-analyzer: extract function, inline variable or call, change signature, move to a new file, fill a switch, implement missing members, invert an if. The Pike-specific ones nobody else would write are also missing: generate create() from the member variables, implement prototype methods of an inherited class, turn `static` into `protected`, and turn a mapping used as a record into a class.

**Evidence.** All registered actions: server/src/features/codeAction.ts:262-296, getterSetter.ts, autodocTemplate.ts. gopls list: https://raw.githubusercontent.com/golang/tools/master/gopls/doc/features/transformation.md. rust-analyzer documents 168 assists (count of h3 anchors on https://rust-analyzer.github.io/book/assists.html).

**Proposal.** Build in this order: generate create(), implement missing inherited prototypes, fill switch for an enum, inline variable, extract function, replace the inferred type for mixed. Return cheap titles first and compute the edit in codeAction/resolve. Skip `->` to `.` conversion, because the two are not interchangeable in general.

**Verifier checked.** codeAction.ts:262-296, getterSetter.ts, autodocTemplate.ts are the only producers. gopls transformation.md lists the named refactorings. rust-analyzer assists page has 168 h3 headings.

**Verifier correction.** Organize imports and fix-all also exist. The whole list is XL, not L. Fix the broken extract-variable before adding any.

### Renaming a file does not update the inherit, import and include lines that name it

`A-will-rename-files` · area: 1 Protocol · effort M · value medium · table-stakes · verifier: **confirmed**

**Gap.** The server is told after a rename and only refreshes its index. The user's code is left broken. Header renames are not reported at all.

**Evidence.** server/src/serverCapabilities.ts:64-87 has only didRename for *.pike and *.pmod. handleFileRenames in server/src/serverFileWatchHandler.ts:182-225 re-indexes and returns no edits. willRenameFiles answers "Unhandled method".

**Proposal.** Support willRename for files and folders, including .h. The reverse dependency graph lists the affected files. Rewrite the path string or the module path segment, then check the result with the worker. Moving a file into or out of a .pmod folder needs a changed module path, so start with plain renames in one folder.

**Verifier checked.** serverCapabilities.ts:64-87 registers only didRename for .pike and .pmod. workspace/willRenameFiles answered `Unhandled method`. serverFileWatchHandler.ts:182-225 only re-indexes.

### .mmod is not a Pike extension, and .cmod, the real one, is not handled

`A-mmod-cmod` · area: 1 Protocol · effort M · value low · differentiator · verifier: **confirmed**

**Gap.** The extension claims `.mmod`, but upstream Pike has no such file. C modules are written in `.cmod`, which contain Pike declarations and AutoDoc. `.h` files that hold Pike code open as C.

**Evidence.** File tree of pikelang/Pike master (gh api git/trees?recursive=1, not truncated): 0 files end in .mmod, 70 in .cmod. No .mmod under /usr/local/pike or roxen-6.1. GitHub Linguist lists only .pike and .pmod for Pike. extension.package.json contributes .mmod. zed-pike's README lists .cmod.

**Proposal.** Drop .mmod everywhere, or document where it comes from. Add .cmod with a small injection grammar (Pike declarations around C bodies) for outline and as definition targets. Add a `#!/usr/bin/env pike` firstLine rule and a file association hint for Pike headers.

**Caveats.** I did not search private codebases for .mmod.

**Verifier checked.** pikelang/Pike master tree (not truncated): 0 .mmod, 70 .cmod. None in Roxen 6.1 or the local install; master.pike never mentions mmod. The caveat is now settled for public code: all 25 GitHub .mmod files returned are chemistry or music data (openbabel, bintracker).

**Verifier correction.** Dropping .mmod is S. It stops the extension claiming MacroModel chemistry files. Only the .cmod grammar is M.

### Go to Definition on C-implemented symbols could open the real source

`A-c-symbol-source` · area: 2 Semantics · effort M · value medium · differentiator · verifier: **confirmed**

**Gap.** Definition returns nothing for symbols implemented in C (#228). The issue proposes a generated signature page. The better target exists upstream, because the .cmod files hold the declaration and its documentation.

**Evidence.** #228 shows hover works on `_Stdio` and `Fd` while definition is null. 70 .cmod files in pikelang/Pike. Pike ships `pike -x extract_autodoc` ("Extracts autodoc from Pike or C code"), listed by `pike -x`.

**Proposal.** When building the bundled index, record file and line for each C symbol. Serve a read-only virtual document through workspace/textDocumentContent, or a client content provider, with the signature, the docs and a link to the exact line at the matching Pike tag. In editors without virtual documents, write the same text into the cache folder and point there.

**Caveats.** I did not check that extract_autodoc output carries usable line numbers for every C file.

**Verifier checked.** #228 is open and matches. I settled the caveat: Tools.AutoDoc.CExtractor on Pike 8.0's _Stdio/file.c gave 112 source-position entries with first-line, and on pcre_glue.cmod gave 31. Fd is at a real line in file.c.

**Verifier correction.** Many symbols live in plain .c files (file.c), not only .cmod, so index both.

### No flow-sensitive typing: assignments and type tests are ignored

`A-untyped-receivers` · area: 2 Semantics · effort L · value high · table-stakes · verifier: **confirmed**

**Gap.** ExpressionTyper reads the declared type or the initializer. It does not use a later assignment or a type test, and mapping keys used as members (`args->title`) are unknown. Roxen code is full of all three.

**Evidence.** Probe: `mixed e; e = Dog(); e->age` gives null for definition and hover. `if (objectp(x) && Program.inherits(object_program(x), Dog)) x->age` gives null. Code: expressionType.ts, initialized(). #235 counts 204 hover and 313 completion positions on Roxen 6.1.

**Proposal.** Three bounded steps: use the last assignment that dominates the cursor inside the same function; narrow after stringp, arrayp, objectp and similar tests; and offer the mapping keys that the function already uses on that variable. Each needs only the open file's tree.

**Verifier checked.** Probe: definition is null for `mixed e; e = Dog(); e->age` and for the Program.inherits test; completion on `args->ti` returned [] although the function uses args->title and args->language.

**Verifier correction.** #235 is CLOSED as completed (2026-12-19), yet its behaviour remains. This work needs a new issue or a reopened one. Offering the mapping keys already used is the cheap first step (S).

### Learn the types of mixed values from test runs

`A-runtime-shapes` · area: 2 Semantics · effort XL · value medium · moonshot · verifier: **confirmed**

**Gap.** #235 ends with "The rest has no static answer". For `mapping args` and `object o` the shape exists only at run time, and nothing collects it.

**Evidence.** #235 text. PUnit runs the user's code in Pike and writes JUnit and TAP reports (TheSmuks/punit-tests README lines 22 and 151-152). Pike can inspect values at run time through `indices`, `_typeof` and object_program.

**Proposal.** An opt-in recorder for PUnit runs notes, per function parameter, the program names and mapping keys seen, and writes `.pike-shapes.json`. The server uses it as a clearly labelled last source: "seen in tests: Dog, Cat". The same file can drive a code action that replaces `mixed` with the observed type.

**Caveats.** An idea, not prototyped. Recording parameters needs source instrumentation or trace hooks whose cost I did not measure. Answers from it must never look like facts.

**Verifier checked.** Nothing in server/src reads runtime data. The C1 prototype (run.pike types) already records parameter types on stock Pike; I re-ran it and got the reported object, int and string types.

**Verifier correction.** Less speculative than labelled: the instrumentation exists as a prototype, so L, not XL. Same idea as C1-observed-types and B-type-recorder.

### Tested on one Pike build only, and Pike 9 would be called too old

`A-multi-version-check` · area: 7 Compatibility · effort M · value medium · differentiator · verifier: **confirmed**

**Gap.** CI runs 8.0.1116 and nothing else, while Homebrew and AUR ship 8.0.1956. The server warns that any version not starting with "8." "predates 8.0", so a Pike 9 user is told the opposite of the truth.

**Evidence.** .github/actions/setup-pike-introspect/action.yml (default 8.0.1116). https://formulae.brew.sh/api/formula/pike.json (8.0.1956), AUR pike 8.0.1956-2. server/src/serverLifecycle.ts:256-257 `if (version && !version.startsWith("8.")) logWarn(... predates 8.0 ...)`.

**Proposal.** Compare version numbers properly. Add CI jobs for 8.0.1956 and current master, allowed to fail at first. Then turn it into a feature with pvm: "Check with other Pike versions" compiles the open file with every installed Pike and marks messages that appear only on some.

**Caveats.** I read the version check but did not run a Pike 9 build.

**Verifier checked.** serverLifecycle.ts:256-257 `!version.startsWith("8.")` logs 'predates 8.0'. brew.sh and AUR both list 8.0.1956. setup-pike-introspect pins 8.0.1116.

**Verifier correction.** It is a log line, not a pop-up, and appears only when background indexing is enabled. Debian stable also ships 8.0.1956.

### RXML templates have no support, although the old extension advertised them

`A-rxml` · area: 8 Roxen · effort XL · value medium · differentiator · verifier: **partly**

**Gap.** The server handles Pike only. TheSmuks/pike-lsp claims "Roxen-oriented support for .pike, .inc, .html, .xml, and .rjs". Nothing here reads RXML in files or in Pike strings.

**Evidence.** grep for rjs or RXML parsing in server/src finds only symbol indexes. extension.package.json has one language. Old README, Key Features (gh api repos/TheSmuks/pike-lsp/readme). Roxen 6.1 server/ holds 30 .html and 100 .xml files and no .rjs or .inc.

**Proposal.** Start inside Pike: treat multi-line strings with RXML tags as embedded RXML for highlighting and tag completion. Then add an opt-in `rxml` language for .html, .xml and .inc in Roxen workspaces, with tag and attribute completion from the TagX index below. Leave .rjs out, since the 6.1 tree has none.

**Caveats.** How many people still write RXML is unknown. Ask Roxen users before starting.

**Verifier checked.** The current server has none: one language in the manifest, no RXML parser. Counts match: 30 .html, 100 .xml, 0 .rjs/.inc. But TheSmuks/pike-lsp has packages/pike-lsp-server/src/features/rxml/ with parser, completion, hover, definition, references, rename, diagnostics, tag catalog, module scanner and mixed-content files.

**Verifier correction.** The owner already wrote this once in TypeScript. It is a port plus verification against real Roxen, so M to L, not XL from scratch. I did not run the legacy code; its quality is unverified.

### Roxen's two string-based links are not followed: defvar to query, and tag name to class

`A-roxen-tags-defvar` · area: 8 Roxen · effort M · value high · differentiator · verifier: **confirmed**

**Gap.** `query("greeting")` refers to `defvar("greeting", ...)`, and an RXML tag `<hello>` is a class TagHello with `constant name = "hello"`. Definition, references, rename and completion treat both as plain strings.

**Evidence.** Probe on a module with both: definition inside `query("greeting")` is null, definition on `<hello` in a string is null, completion inside the quotes gives 0 items. Roxen 6.1 server/ has 608 `defvar(` calls, 1,166 `query("` calls and 280 `class Tag...` lines (grep).

**Proposal.** Index defvar names per module and tag names per workspace. Provide definition, references, completion and an "unknown module variable" warning for query("x"). Tag definition then works from templates as well.

**Caveats.** Some defvars live in inherited files or are built from variables, so the warning must stay quiet when any name is dynamic.

**Verifier checked.** Probe: definition inside query("greeting") null, completion []. Counts in Roxen 6.1: 608 defvar(, about 1,244 query(" (whitespace allowed), 285 class Tag lines.

**Verifier correction.** The legacy pike-lsp module-scanner.ts and tag-catalog may hold reusable code for the tag half.

### The extension has three commands, and none restarts the server

`A-client-commands` · area: 5 Client UX · effort S · value high · table-stakes · verifier: **confirmed**

**Gap.** After repeated crashes the log says "Reload window to retry". There is no restart, no cache clear, no state report, no run file and no open in Hilfe.

**Evidence.** extension.package.json contributes pike.moveLinesUp, pike.moveLinesDown and pike.showErrorLog. client/extension.ts:275 has the give-up message. For comparison: Ruby LSP contributes restart, diagnoseState, runTest, debugTest and showSyntaxTree (vscode/package.json), and rust-analyzer contributes 47 commands.

**Proposal.** Add: Restart Server, Clear Cache and Restart, Run File in Terminal, Open Selection in Hilfe (`pike -x hilfe`), Show Server Status (Pike path, version, module paths, Roxen detection, index size), and Copy Report for an Issue with redacted paths. Implement status and cache clearing as executeCommand, so other editors get them too.

**Verifier checked.** extension.package.json contributes exactly three commands. client/extension.ts:280 says 'Reload window to retry'. rust-analyzer has 47 commands. Ruby LSP contributes restart, diagnoseState, runTest, debugTest and showSyntaxTree.

### No task type and no problem matcher for Pike output

`A-tasks-problem-matcher` · area: 5 Client UX · effort S · value medium · table-stakes · verifier: **confirmed**

**Gap.** Running pike in a terminal task gives plain text. The errors are not clickable and do not reach the Problems panel.

**Evidence.** No taskDefinitions or problemMatchers in extension.package.json. Pike's output is regular: `file:line:message` and `file:line: Warning: message` (seen in every run here). docs/pike-interface.md:101 calls the format unchanged since 7.8. rust-analyzer contributes problemMatchers and a cargo task type.

**Proposal.** Contribute a `$pike` problem matcher covering error, warning and backtrace lines, and a `pike` task type with run, check and test. Mostly manifest work.

**Verifier checked.** No taskDefinitions or problemMatchers in extension.package.json. Real output in my runs: `t/e1.pike:4:syntax error...` and `t/dep.pike:2: Warning: ...`. rust-analyzer contributes 4 matchers and a cargo task.

### PUnit is not connected to the editor's test view

`A-test-explorer` · area: 5 Client UX · effort M · value high · table-stakes · verifier: **confirmed**

**Gap.** The owner ships a test framework with test listing, name filters and JUnit output, but the editor shows no test tree, no run button above a test and no failure at the failing line.

**Evidence.** No `tests` API use in client/extension.ts. punit-tests README lines 142-152 list `--filter=GLOB`, `--list=verbose`, `--junit=FILE` and `--tap`. Ruby LSP contributes runTest and debugTest commands.

**Proposal.** Let the server find PUnit test classes from the syntax tree and offer Run lenses. The client fills VS Code's TestController from `--list` and maps `--junit` results to lines. The class discovery also serves Neovim through neotest.

**Caveats.** Another slice may own the runner side. This covers only the editor integration.

**Verifier checked.** grep for `tests.` and registerDebug in client/*.ts finds nothing. PUnit README documents --filter, --list=verbose, --junit and --tap.

**Verifier correction.** Same as B-test-explorer.

### There is no debugging in the editor

`A-debugger` · area: 5 Client UX · effort XL · value high · moonshot · verifier: **confirmed**

**Gap.** The extension contributes no debugger, so users have only print statements and backtraces.

**Evidence.** No `debuggers` or `breakpoints` in extension.package.json. `pike --help` offers -d and -t trace levels. Ruby LSP's manifest contributes debuggers and breakpoints.

**Proposal.** Start with what needs no VM support: a debug adapter that rewrites the source in memory at breakpoint lines to call a stop function with the visible locals, whose names and scopes the symbol table already knows. That gives breakpoints, locals and evaluate, but no stepping into code that was not rewritten. The server would supply inlineValue data for it.

**Caveats.** Not prototyped, and another slice may cover the VM side. Whether Pike 8.0 has usable step hooks is unverified.

**Verifier checked.** No debuggers or breakpoints in the manifest. The C1 instrumenting prototype works on stock 8.0.1116; I re-ran breakpoint, locals, set, next and back.

**Verifier correction.** The proposal is no longer unproven, and stepping works across all files the custom master loads. L, not XL. Same as B-instrumenting-debugger and C1-debugger-instrumented.

### The Zed extension starts a different language server, and is not in Zed's registry

`A-zed-second-server` · area: 6 Distribution · effort S · value medium · table-stakes · verifier: **confirmed**

**Gap.** zed-pike looks for a binary called `pike-lsp` and downloads its own Rust server from its own releases. Zed users do not get this server, and two servers have to be maintained.

**Evidence.** crates/zed-pike-bridge/src/lib.rs:46 `worktree.which("pike-lsp")` and line 88 downloads from "TheSmuks/zed-pike". The repository has a crate crates/pike-lsp with its own analysis.rs. This project's binary is `pike-language-server` (package.json bin). No pike entry in https://raw.githubusercontent.com/zed-industries/extensions/main/extensions.toml.

**Proposal.** Make the bridge run `pike-language-server --stdio` from PATH, else install the npm package or download this project's release binaries, which already exist for Linux, macOS and Windows. Retire or clearly separate the Rust server, then submit the extension.

**Verifier checked.** crates/zed-pike-bridge/src/lib.rs: `worktree.which("pike-lsp")` and latest_github_release("TheSmuks/zed-pike"). crates/pike-lsp has its own analysis.rs, daemon.rs and more. No Pike in Zed extensions.toml.

**Verifier correction.** Do this before B-zed-submit; otherwise the registry would ship the other server.

### Not on Open VSX, so VSCodium and Cursor users have to install by hand

`A-open-vsx` · area: 6 Distribution · effort S · value high · table-stakes · verifier: **confirmed**

**Gap.** The README admits it. Open VSX has no Pike extension at all, so the name is free and there is no competition.

**Evidence.** https://open-vsx.org/api/thesmuks/pike-language-server returns 404 "Extension not found". A search for pike lists no Pike language extension. README "The extension is not published there." The Marketplace has 0.10.2 with 31 installs, against 1,539 for undeadfish.vscode-pike-lang 0.2.0 from 2019 (gallery API, 2026-12-24).

**Proposal.** Create the namespace and add an `ovsx publish` step to release.yml with the VSIX that is already built. Extend scripts/check-published.ts to check it. Contact the owner of the 2019 extension about marking it deprecated in favour of this one.

**Caveats.** Creating the namespace needs the owner's account.

**Verifier checked.** open-vsx.org API: `Extension not found: thesmuks.pike-language-server`; search shows no Pike language extension. README:192. Gallery API: ours 0.10.2 with 31 installs, undeadfish.vscode-pike-lang 0.2.0 (2019-04-01) with 1,539.

### No editor registry knows this server

`A-editor-registries` · area: 6 Distribution · effort S · value high · table-stakes · verifier: **confirmed**

**Gap.** The server is absent from mason-registry, nvim-lspconfig, Helix's languages.toml, Emacs lsp-mode and eglot, the Sublime LSP package list, Kate's defaults and the Microsoft server list. Every non-VS Code user writes the configuration by hand.

**Evidence.** Checked 2026-12-24 by listing the repository trees (none truncated) or searching the raw files: mason-org/mason-registry packages/pike-language-server 404 and no pike path; neovim/nvim-lspconfig no pike path; helix-editor/helix languages.toml 0 matches; emacs-lsp/lsp-mode none; emacs eglot.el none; sublimelsp/repository repository.json none; KDE/kate addons/lspclient/settings.json none; https://microsoft.github.io/language-server-protocol/implementors/servers/ none.

**Proposal.** Submit in this order: nvim-lspconfig, then mason (npm package source), the implementors list, Helix (language, grammar and server together), eglot, lsp-mode, Sublime. Neovim already maps .pike and .pmod to the filetype `pike` (runtime/lua/vim/filetype.lua:1038-1039), so the lspconfig entry is about ten lines.

**Caveats.** These are pull requests to other projects, so they need the owner's go-ahead. Some registries ask for a minimum of users.

**Verifier checked.** Trees or raw files for mason-registry, nvim-lspconfig, lsp-mode, helix languages.toml, eglot.el, sublimelsp, kate and the LSP implementors page: 0 Pike hits, with controls present in Helix, Sublime, Kate and the implementors page. Neovim filetype.lua has 2 Pike entries.

### tree-sitter-pike is in no parser list, and GitHub colours Pike with an older TextMate grammar

`A-highlighting-registries` · area: 6 Distribution · effort S · value medium · table-stakes · verifier: **confirmed**

**Gap.** nvim-treesitter and the tree-sitter wiki do not list the grammar, so `:TSInstall pike` fails although the documentation recommends it. GitHub's highlighting comes from hww3/pike-textmate.

**Evidence.** nvim-treesitter main SUPPORTED_LANGUAGES.md and lua/nvim-treesitter/parsers.lua: 0 matches. Tree-sitter wiki List-of-parsers.md: 0 matches. github-linguist/linguist vendor/README.md:519 `Pike: hww3/pike-textmate`. docs/other-editors.md ("via `:TSInstall pike`"). The tree-sitter-pike README says the grammar is not on npm, crates.io or PyPI.

**Proposal.** Submit the parser to nvim-treesitter and the wiki list. Offer Linguist this project's TextMate grammar, with a side-by-side on Pike's own library showing what it fixes. Correct the documentation until the parser is listed.

**Caveats.** I did not compare the quality of the two TextMate grammars.

**Verifier checked.** nvim-treesitter SUPPORTED_LANGUAGES.md and parsers.lua: 0 Pike, gleam found. Wiki list: 0. Linguist grammars.yml, .gitmodules and vendor README use hww3/pike-textmate. docs/other-editors.md:204 tells users to run `:TSInstall pike`.

### No Homebrew, AUR or Nix package for the server

`A-os-packages` · area: 6 Distribution · effort S · value low · table-stakes · verifier: **confirmed**

**Gap.** Pike itself is in Homebrew and the AUR, but the server is in none, so terminal-editor users need npm or a manual download.

**Evidence.** https://formulae.brew.sh/api/formula/pike-language-server.json 404. AUR search for pike returns the package `pike` 8.0.1956-2 and no server. GitHub code search in NixOS/nixpkgs for pike-language-server: 0 results. MELPA recipes: no pike.

**Proposal.** Publish an AUR `-bin` package and an owner-run Homebrew tap, both updated by release.yml from the existing release binaries. Leave nixpkgs to a user who asks for it.

**Verifier checked.** formulae.brew.sh has no server formula. AUR search shows `pike 8.0.1956-2` and no server. nixpkgs code search 0. MELPA tree has no Pike.

### npm releases have provenance, but the downloadable binaries and the VSIX have nothing to verify

`A-supply-chain` · area: 7 Supply chain · effort S · value medium · table-stakes · verifier: **confirmed**

**Gap.** The seven GitHub release files have no checksums, signatures, attestations or SBOM. The README points users without Node to exactly those binaries. Private vulnerability reporting is off, although the security policy tells people to use it.

**Evidence.** gh release view v0.10.2 assets: VSIX, 5 binaries and a tarball only. `npm view pike-language-server dist.attestations` shows SLSA provenance v1. .github/workflows/release.yml has no attest step. `gh api repos/TheSmuks/pike-language-server/private-vulnerability-reporting` returns {"enabled":false}, while .github/SECURITY.md says to use it.

**Proposal.** Add actions/attest-build-provenance and a SHA256SUMS file to the binary, tarball and VSIX jobs, and one SBOM step. Turn on private vulnerability reporting. Pin third-party actions by commit.

**Verifier checked.** v0.10.2 assets: VSIX, 5 binaries, tarball, no checksums. No attest/sbom/SHA256 in release.yml. npm shows SLSA provenance v1. private-vulnerability-reporting is {"enabled":false}, while SECURITY.md tells reporters to use it.

**Verifier correction.** Turning on private reporting is one click and urgent, given the code-execution finding.

### No fuzzing of edits and no generated check of the protocol surface

`A-fuzz-conformance` · area: 7 Testing · effort M · value high · differentiator · verifier: **confirmed**

**Gap.** The audit sweeps ask many questions of unchanged files. Open bugs #232, #247, #248, #251 and #261 are all about state after a sequence of edits, which the sweeps do not generate.

**Evidence.** grep for fuzz or fast-check in tests, tools, scripts and package.json finds no fuzz harness. The audit positions come from fixed files: tools/lsp-audit/positions.ts, iteration-9.md. Issue #261: "Incremental parsing can leave a wrong tree in one valid Roxen file".

**Proposal.** A seeded edit fuzzer: apply random edits, undo, file changes, opens and closes to corpus files. After each burst compare every answer with a fresh server given the same final text; any difference is a bug and the seed is its reproduction. Run a few minutes in CI and hours at night.

**Caveats.** The comparison needs both servers idle and separate cache folders.

**Verifier checked.** The only grep hits for fuzz are a function name and a comment. tools/lsp-audit has sweeps over fixed positions; matrix.ts:184 itself says such bugs 'are invisible until a specific edit sequence'. docs/audits/iteration-7.md:233 says the same.

### Windows binaries ship, but nothing on Windows is tested against Pike

`A-windows` · area: 7 Compatibility · effort M · value medium · table-stakes · verifier: **confirmed**

**Gap.** Releases include a Windows executable and the README offers it, but the Windows CI job runs only type checks and six test files that need no Pike. Library paths are passed through LD_LIBRARY_PATH only.

**Evidence.** .github/workflows/ci.yml unit-tests job runs `bun run test:non-pike` (package.json lists six files). build-binaries verifies only "the host binary" on ubuntu. Worker environment: server/src/features/pikeWorkerPaths.ts (buildSpawnCommand, LD_LIBRARY_PATH merge) and Common.pike base_name splits on "/" only.

**Proposal.** Start the built .exe on windows-latest and run the standalone check with it. Add one job with the official Windows Pike installer for diagnostics, imports and rename. Until then, say in the README that Windows is untested.

**Caveats.** No Windows failure was observed, only the missing test. The same non-Pike limit applies to the macOS job.

**Verifier checked.** ci.yml unit-tests runs test:non-pike on Windows (six files). The distributions, smoke and vscode-integration jobs are ubuntu-latest only. The release ships windows-x64.exe.

**Verifier correction.** No Windows failure was shown. Only the missing test is established.

### The first workspace symbol search blocks for five seconds and streams nothing

`A-workspace-symbol-stream` · area: 1 Protocol · effort M · value medium · table-stakes · verifier: **confirmed**

**Gap.** The first query indexes the whole workspace (#246). The server reports progress but no partial results, and has no workspaceSymbol/resolve.

**Evidence.** #246: 5.4 s on Roxen 6.1. grep for partialResult in server/src finds nothing. workspaceSymbolProvider is the plain value `true` in server/src/serverCapabilities.ts.

**Proposal.** Answer workspace symbols from the outlines (declarations without function bodies) that fileOutline.ts already produces. Persist only names and positions in the manifest. Stream batches when the client sends a partialResultToken, and resolve exact ranges later.

**Verifier checked.** workspaceSymbolProvider: true; no partialResult in server/src; #246 is open with 5.4 s after #245.

**Verifier correction.** I did not re-time it. Latest documented number is from #246. Already tracked there.

### Settings work only through start-up options, and other clients' changes are ignored silently

`A-config-pull` · area: 1 Protocol · effort M · value medium · table-stakes · verifier: **confirmed**

**Gap.** The server never requests workspace/configuration, and the change handler reads flat names that VS Code settings do not use. The VS Code client hides this by restarting the server on every settings change. Neovim users who write `settings = {...}` get no effect and no warning. Unknown or invalid options are not reported.

**Evidence.** grep for getConfiguration in server/src finds nothing. server/src/serverLifecycle.ts:433-498 reads `pikeBinaryPath` and `workerRequestTimeoutMs`, while the settings are `path` and `worker.requestTimeoutMs`. docs/other-editors.md: "a settings block is silently ignored". client/extension.ts:517-590 restarts on change.

**Proposal.** Define one settings schema and use it for initializationOptions, didChangeConfiguration and workspace/configuration. Apply cheap settings live and restart only the worker for path changes. Log unknown keys with the nearest valid name.

**Verifier checked.** No getConfiguration in server/src. serverLifecycle.ts:442-495 reads pikeBinaryPath and workerRequestTimeoutMs, while the manifest names path and worker.requestTimeoutMs. docs/other-editors.md states settings are silently ignored.

### The page for other editors sends users down an outdated path

`A-docs-other-editors` · area: 9 Documentation · effort S · value medium · table-stakes · verifier: **confirmed**

**Gap.** README says to install from npm or take a binary. The linked page says Bun is required, tells the user to clone and build, and uses the old lspconfig API. Its capability table lists 7 of about 25 features.

**Evidence.** docs/other-editors.md sections "Prerequisites", "Setup with nvim-lspconfig" and "Server capabilities", against README "Other editors" and docs/helix-installation.md step 2 ("Nothing here requires cloning or building"). There is no section for Emacs, Zed, Kate or Sublime.

**Proposal.** Rewrite the page around `npm install -g pike-language-server`. Use `vim.lsp.config`/`vim.lsp.enable` for Neovim 0.11 and newer. Add short tested blocks for eglot, Zed, Kate and Sublime. Generate the capability table from serverCapabilities.ts so it cannot go stale.

**Verifier checked.** docs/other-editors.md requires Bun, a clone and a build; uses lspconfig.configs; its capability table has 7 rows. Headings cover only Neovim, Helix and generic clients. README installs from npm or a binary.

### A new user without Pike gets one pop-up and no next step

`A-walkthrough` · area: 5 Client UX · effort S · value medium · table-stakes · verifier: **confirmed**

**Gap.** There is no walkthrough, no install link in the warning and no snippets contribution. If Pike is missing, the message says to install it but not how.

**Evidence.** extension.package.json has no walkthroughs or snippets. server/src/serverLifecycle.ts:220-226 is the warning text, with no action button. rust-analyzer contributes walkthroughs.

**Proposal.** A three-step walkthrough: find or install Pike (package manager commands per system, pvm for several versions), open the sample from the README, run it. Give the warning two buttons, "Set path" and "How to install".

**Verifier checked.** No walkthroughs or snippets in extension.package.json. serverLifecycle.ts:219-223 shows a warning with no action button. rust-analyzer contributes one walkthrough.

### Defects noticed in passing

- Tests assert invented compiler messages: tests/lsp/codeAction.test.ts:285,337,381, tests/lsp/real-codebase-verification.test.ts:257, tests/lsp/codeaction-arity.test.ts:57-194 and tests/pike/DiagnosticsTests.pike:85 use "Undefined identifier 'X'" and "Wrong number of arguments to f(). Expected 3, got 2." Pike 8.0.1116 prints "Undefined identifier X." and "Too few arguments to f (got 1)."
- Issue #257 (npm publish fails) looks stale: `npm view pike-language-server version` answers 0.10.2 with SLSA provenance, modified 2026-12-23, and the latest Release run succeeded.
- A `mixed f = Stdio.File();` receiver completes with the 80 members of module Stdio (BlockFile, Buffer, FILE...) instead of those of Stdio.File. `Stdio.File g` completes correctly with 44 members including read.
- docs/architecture.md says the arity quick fix handles "Wrong number of arguments" and "Adds/removes argument slots". The code never removes arguments (codeAction.ts, fixArityMismatch returns [] when there are too many).
- extension.package.json describes indexing.mode auto as "Index open files first, then background-scan the rest". The code does a full scan only when the file count is at or below fullScanFileLimit (server/src/features/backgroundIndex.ts:335-352), as the README says.
- client/extension.ts makeErrorHandler and MANUAL_SMOKE_TESTS.md cover no CodeLens click, so the lens that opens nothing was not caught. The comment at client/extension.ts:482 states the wrong behaviour of vscode.executeReferenceProvider.
- .github/SECURITY.md scopes the policy to `harness/`, a directory that no longer exists (the Pike code is in server/pike/), and recommends GitHub private vulnerability reporting, which is disabled for the repository.
- docs/other-editors.md recommends `:TSInstall pike`, but nvim-treesitter has no pike parser.
- docs/other-editors.md lists the trigger characters as `.`, `>`, `:`. The server also registers `!` (server/src/serverCapabilities.ts).
- The Ubuntu-only build job verifies just the host binary, while the release also publishes darwin and windows binaries (release.yml, build-binaries).

## B. Pike tooling ecosystem

Pike itself is busier than its tooling suggests. Commits landed on the day of this survey. Stable is 8.0.1956 (source dated 2025-02-08), and 9.0.16 beta was tagged on 2026-10-24. Outside TheSmuks' own projects, though, the tools are old or missing.

Three conclusions matter most.

1. The big missing developer tools do not need a patched Pike. On stock 8.0.1116 I got these working as small prototypes: a breakpoint that prints locals and the call stack, line coverage of an imported module, a sampling profiler with coarse resolution, a heap histogram, a console inside a running program, search by type using the compiler's own type rules, and test data generated from declared types. One source-instrumentation library would serve the debugger, coverage, inline values, trace recording and type recording. The prototypes used hand-picked or indentation-based statement positions, so they show the mechanism, not a finished tool.

2. Pike 9 is the event to prepare for. The current tree-sitter-pike reports errors on 8 of 12 one-line Pike 9 constructs, and pvm cannot see any 9.x release. A migration tool plus a compile run over all public Pike code would make this toolchain the reason people can upgrade.

3. Reach is held back by cheap omissions. The extension is not on Open VSX. The Zed extension pull request was closed as stale while the contributor agreement was unsigned. None of nvim-treesitter, Helix, mise, ctags, Shiki, Chroma, tokei or Compiler Explorer knows Pike.

Audience size limits every value rating: a GitHub search for Pike repositories returns 194 (some mislabelled), the old syntax extension has 1,539 installs, and this one had 31 on the day of the survey.

Worth doing first: the instrumentation library with coverage and then the debugger, the Test Explorer integration, Pike 9 grammar support, setup-pike, the Open VSX and Zed submissions, and type search.
Mostly fun: whole-program trace recording, a WebAssembly Pike, notebooks, and differential compiler fuzzing.

Prototype scripts are in /tmp/claude-1000/-home-smuks-work-pike-language-server/b809e4f4-49ff-4082-a253-186b92f59c1b/scratchpad/B/inst/, a temporary location.

### A VS Code debugger that works on stock Pike, by instrumenting source

`B-instrumenting-debugger` · area: Debugger · effort L · value high · differentiator · verifier: **confirmed**

**Gap.** No debugger works on an ordinary Pike install. hww3's vscode-debugger-pike has a single commit from 5 years ago and needs a Pike with debugger support built --with-debug. That support lives in the unmerged branch bill/debugger-concept, last commit 2019-02-07. On stock 8.0.1116 Debug.Debugger does not resolve. The extension contributes no debugger.

**Evidence.** https://hg.sr.ht/~hww3/vscode-debugger-pike read in full. `gh api repos/pikelang/Pike/commits?sha=bill/debugger-concept` gives 2019-02-07 as newest; its tree has lib/modules/Debug.pmod/Debugger.pmod/. Local: resolv("Debug.Debugger") is 0. Prototype inst/cov.pike on stock Pike 8.0.1116 printed `BREAK line 5 locals=(["a": 1, "n": 2])`, then frames target.pike:5 and target.pike:4.

**Proposal.** Write a debug adapter. A custom master, started with `pike -m`, inserts a probe before each statement in user files. The probe receives a lambda that returns the locals in scope. When the line has a breakpoint, the probe blocks on a socket and serves stack, variables and evaluate requests. Stepping is a stop at the next probe at the same depth or less. tree-sitter gives statement positions and scopes. Roxen-style compile_string code, which the old debugger could not break in, can be covered by hooking the same call.

**Caveats.** The breakpoint was shown on one file with hand-listed lines and scopes. Writing locals back, threads, macros, #include and unbraced if bodies are untested. Instrumented code will run slower; the slowdown was not measured.

**Verifier checked.** Debug.Debugger resolves to 0. Branch bill/debugger-concept newest commit 2019-02-07, with Debug.pmod/Debugger.pmod files. The sr.ht page exists. B's cov.pike printed `BREAK line 5 locals=(["a":1,"n":2])`; the fuller C1 prototype also works.

**Verifier correction.** Missed prior art: mkrawczuk/pike-debug-adapter-playground (2019) has the debug protocol types generated in Pike and a partial adapter. The slowdown is known from C1: about 2.4x.

### One shared instrumentation library behind coverage, debugging, tracing and type recording

`B-instrument-core` · area: Debugger · effort M · value high · differentiator · verifier: **confirmed**

**Gap.** Coverage, breakpoints, inline values, call tracing and type recording all need the same thing: a probe at every statement that keeps line numbers. Nothing in the Pike toolchain offers this, so each tool would build its own.

**Evidence.** Prototype inst/covmaster.pike and inst/drv.pike: `COV_ROOT=$PWD/lib2 pike -m $PWD/covmaster.pike -M $PWD/lib2 drv.pike` printed `DA Util.pmod:2,1`, `DA Util.pmod:3,1`, `DA Util.pmod:6,0`, for a module loaded through normal resolution. The hook sits just before compile_string in low_findprog, near lib/master.pike:1517.

**Proposal.** Publish a package with two parts: a rewriter driven by tree-sitter that puts probes on the same line, so line numbers never move, and a small Pike runtime with pluggable probe handlers. Build coverage first, because it is the simplest and proves the rewriter, then the debugger.

**Caveats.** The prototype found statements by indentation. Hooking compile_file alone missed module imports, so the hook point matters. The prototype copies and patches master.pike; a real one needs an approach that survives different Pike versions.

**Verifier checked.** Re-ran covmaster.pike with COV_ROOT: `DA Util.pmod:2,1`, `3,1`, `6,0`.

**Verifier correction.** C1's run.pike is the better base. It inherits /master and overrides master_read_file instead of patching a copy of master.pike, and uses tree-sitter. 62 of 62 compilable corpus files still compiled.

### Line coverage for Pike, reported in lcov format

`B-coverage` · area: Coverage and profiling · effort M · value high · table-stakes · verifier: **confirmed**

**Gap.** No Pike coverage tool turned up. PUnit's options have JUnit and TAP reports but no coverage. Go, Rust, Python and Elixir all have it.

**Evidence.** The PUnit README, read in full (https://github.com/TheSmuks/punit-tests), lists every option and none is coverage; grepping run_tests.pike for coverage, watch or json gives nothing. Working prototype: see B-instrument-core.

**Proposal.** Add `--coverage=lcov.info` to PUnit using the instrumentation library. lcov output feeds existing coverage services, and VS Code can show it through its test coverage API as marks in the gutter.

**Caveats.** Branch coverage needs probes inside conditions and is a second step. The VS Code coverage API was not re-read for this survey.

**Verifier checked.** PUnit README lists no coverage option; no coverage path in the punit-tests tree. GitHub search for a Pike coverage tool returned nothing. Prototype lcov output reproduced.

### PUnit in the VS Code Test Explorer, with run and debug buttons

`B-test-explorer` · area: Test tooling · effort M · value high · table-stakes · verifier: **confirmed**

**Gap.** The extension has no test integration. PUnit already has listing, name filters, JUnit and TAP output, but nothing connects it to the editor.

**Evidence.** Searching client/*.ts in the repo for TestController, vscode.tests and registerDebug finds nothing. package.json contributes only languages, grammars, semantic tokens, commands, keybindings and configuration. The PUnit README lists --list, --filter, --junit and --tap.

**Proposal.** Discover test_ methods in classes that inherit PUnit.TestCase from the parse tree the server already has, so opening a file never runs code. Run with --filter plus a machine-readable result stream. Show failures at the file and line PUnit already prints. Expand test_data rows as child tests.

**Caveats.** The extension targets stock Pike, so the module path to PUnit has to come from the existing modulePaths setting.

**Verifier checked.** Same check as A-test-explorer.

### PUnit: JSON event stream, watch mode, and failure when no tests run

`B-punit-protocol` · area: Test tooling · effort M · value medium · table-stakes · verifier: **confirmed**

**Gap.** PUnit has no live machine-readable output and no watch mode. When it finds no test class it exits with 0, for example because the only test file does not compile. One slow test with --timeout aborts the whole run in 1.3.0.

**Evidence.** PUnit README: "it prints `No test classes found.` and exits with 0" and "in 1.3.0 this aborts the whole run with an error".

**Proposal.** Add `--json`, one line per event with test id, file, line, status, expected and actual. Exit non-zero for zero tests unless `--allow-empty` is given. Run each file in its own process so a timeout or crash stops only that file. Add `--watch`, using the server's dependency map to rerun only affected tests.

**Verifier checked.** PUnit README quotes verified: exits 0 with `No test classes found.`; --timeout aborts the whole run in 1.3.0; no --json or --watch option.

**Verifier correction.** Exit 0 when nothing ran is a CI trap worth fixing first, as a separate S item. The issue tracker does not mention it.

### Support Pike 9 syntax before 9.0 becomes stable

`B-pike9-grammar` · area: Type tooling · effort L · value high · table-stakes · verifier: **confirmed**

**Gap.** Pike 9.0.16 is in beta and adds generics, generators, async functions, annotations, a power operator, typed constants and more. The current grammar cannot parse most of it.

**Evidence.** tree-sitter-pike HEAD on 2026-12-24, one-line files, 8 of 12 with ERROR or MISSING nodes: generator `continue return`, `Bar(<float,int>)(17)`, `2 ** 3`, `@Pike.Annotations.Override:`, `constant int(0..1) flag = 0;`, `array(3: int)`, `0x1.8p+2`, `+3`. No errors: __async__, generic class header, default argument, auto. Syntax from https://raw.githubusercontent.com/pikelang/Pike/9.0/CHANGES. The keywords are already listed in server/src/features/pikeKeywords.ts:31.

**Proposal.** Build a corpus from the examples in the 9.0 CHANGES file and the 9.0 test suite, and extend the grammar until it parses. Add a 9.x column to the oracle tests. Let the server choose rules from the version of the configured Pike binary.

**Caveats.** The snippets were not compiled with a real Pike 9, because none was installed. Absence of parse errors does not prove the tree is right. Whether existing Pike 9 users are many is unknown.

**Verifier checked.** Parsed with the vendored grammar: errors on `continue return`, Bar(<float,int>)(17) in a body, `**`, annotations, typed constant, array(3: int), 0x1.8p+2 and +3. No error on __async__, class (<T>), default argument, auto. Stock 8.0.1116 rejects all of them, so these are Pike 9 gaps and not current grammar bugs.

**Verifier correction.** Value is medium until 9.0 is stable: distributions I could check ship 8.0. I did not have a Pike 9 to compile with.

### `pike-migrate`: find and fix what breaks between Pike 8 and Pike 9

`B-pike9-migrate` · area: Type tooling · effort L · value high · differentiator · verifier: **confirmed**

**Gap.** Pike 9 changes behaviour that compiles silently or produces new type errors: 0 must be declared in types, iterator methods are renamed, glob and hash behave differently, HTTPS servers are verified by default, String.trim_all_whites is renamed. I found no migration tool.

**Evidence.** https://raw.githubusercontent.com/pikelang/Pike/9.0/CHANGES, section "Incompatible changes" and the entry "Major changes to the compiler type checker".

**Proposal.** Provide a list of rewrite rules, each tied to a CHANGES entry and each with a test run on both compilers. Deliver them as a command line tool with `--check` and `--write`, and as quick fixes in the editor. For new type errors, add `|zero` where the 9.0 compiler asks for it. Behaviour changes that cannot be fixed safely become warnings.

**Caveats.** The value depends on when 9.0 becomes stable, and no date was found. Pike keeps an 8.0 compatibility mode, which lowers the pressure to migrate.

**Verifier checked.** 9.0 CHANGES read: `Incompatible changes` at line 451 (zero must be declared, stricter checker, named classes, iterator API), trim_all_whites renamed at 626, `Major changes to the compiler type checker` at 130.

**Verifier correction.** CHANGES says code in 8.0 compat mode does not need the zero declaration, so pressure is low now. Medium value today.

### Compile all public Pike code on every Pike build

`B-crater` · area: Bold: ecosystem science · effort M · value high · moonshot · verifier: **confirmed**

**Gap.** Rust checks compiler changes against published packages with Crater. No comparable run for Pike was found, so a regression shows up only when a user hits it. Pike is small enough to test everything, which larger languages cannot do.

**Evidence.** `gh api search/repositories?q=language:Pike` returned 194 repositories on 2026-12-24, some of them mislabelled. tools/roxen-lab/oracle.pike in this repo already sorts compile results into ok, semantic, cpp_error and syntax.

**Proposal.** Clone every public Pike repository nightly, compile each file on 8.0 stable and 9.0 HEAD, and publish the differences with a minimal example for each. Send real regressions upstream. The same corpus tests tree-sitter-pike, pike-fmt and the language server.

**Caveats.** Compiling Pike can run code, because constants are evaluated at compile time. It needs a sandbox without network access. Many old repositories depend on missing C modules and will need a baseline of known failures.

**Verifier checked.** gh search language:Pike total_count 194. tools/roxen-lab/oracle.pike sorts ok/semantic/cpp_error/syntax.

**Verifier correction.** Medium value for the owner; most of the benefit goes upstream.

### Search Pike's library by type, using the compiler's own type rules

`B-type-search` · area: Bold: search by type · effort S · value high · differentiator · verifier: **confirmed**

**Gap.** There is no way to ask which function takes an array of strings and a string and returns a string. Haskell has Hoogle for this. Pike has the needed type checker available at run time.

**Evidence.** Stock 8.0.1116 exposes __low_check_call, __get_return_type and _typeof. Prototype inst/hoogle.pike searched 358 functions for (array(string), string) returning string. It returned String.implode_nicely, `* (which joins an array) and `[], the last being a false hit.

**Proposal.** Add it as a command in the editor, a command line tool and a tool for agents. Type a signature, or select an expression and ask for functions that accept it. Rank exact matches above matches through mixed. Because Pike's checker decides, unions, ranges and subtypes come for free.

**Caveats.** Functions typed as mixed match too much and need ranking. The prototype covered five modules plus the global functions, not object methods.

**Verifier checked.** hoogle.pike re-run: 358 functions; hits String.implode_nicely, `* and the false hit `[].

**Verifier correction.** S is only the prototype. With ranking, object methods and an editor command it is M.

### Property tests generated from Pike's range types

`B-type-property-tests` · area: Bold: tests from types · effort M · value medium · differentiator · verifier: **confirmed**

**Gap.** PUnit has data tables but no generated inputs. Pike's types carry value ranges such as int(0..15) and string(8bit), so they can drive a generator with no extra code. Most languages need the user to describe ranges separately.

**Evidence.** Prototype inst/prop.pike read argument types through __get_first_arg_type and __low_check_call. It produced valid calls: a function of two int(0..15) arguments gave 190, 55 and 254, and a string(8bit) function received random byte strings.

**Proposal.** Add `PUnit.check(function, property)` that reads argument types, favours the edges of each range, shrinks failures and prints a seed. A code action could offer to generate a property test for the current function. A mode with no property can still assert that the return value fits the declared type.

**Caveats.** The prototype parsed printed type names. Objects, functions and mixed need user-supplied generators.

**Verifier checked.** prop.pike re-run: argument types int(4bit), int(4bit) and string(8bit) with valid random samples.

### Attach the editor to a running Pike process

`B-live-attach` · area: Bold: live process · effort M · value high · differentiator · verifier: **confirmed**

**Gap.** There is no supported way to open a console inside a live Pike server from an editor. Pike's REPL, Hilfe, is a library that can run inside any program, so this is within reach.

**Evidence.** Prototype inst/attach.pike ran Tools.Hilfe.Evaluator inside a program and executed `app->state->requests++`. The program's own state then read 42 instead of 41. Hilfe also provides GenericAsyncHilfe, Tools.pmod/Hilfe.pmod:3041.

**Proposal.** Ship a small module that opens a Unix socket and serves Hilfe. In the editor, add `Pike: Attach` with a console, send-selection, and hover that shows the current value of a global. For Roxen this means inspecting a live site without a restart.

**Caveats.** This runs arbitrary code in the target process. Use a socket readable only by its owner, keep it off by default and never listen on a network port. The prototype was in-process; the socket layer is not built.

**Verifier checked.** attach.pike re-run: state changed from 41 to 42 through Tools.Hilfe.

**Verifier correction.** The proposed GenericAsyncHilfe has a replay bug (C1-asynchilfe-replay), so it cannot be used unpatched. For Roxen, see C1-live-attach.

### Publish the extension on Open VSX

`B-open-vsx` · area: Packaging and distribution · effort S · value high · table-stakes · verifier: **confirmed**

**Gap.** Users of VSCodium, Cursor and other editors that use Open VSX cannot install the extension.

**Evidence.** https://open-vsx.org/api/TheSmuks/pike-language-server returns "Extension not found". README.md:192 states "The extension is not published there."

**Proposal.** Add an Open VSX publish step to release.yml after the Marketplace job, and extend scripts/check-published.ts to require the same version there.

**Caveats.** Creating the publisher account and accepting its agreement needs the owner. Whether Open VSX accepts a login without a stored token was not checked.

**Verifier checked.** Same check as A-open-vsx.

### Reopen the Zed extension submission

`B-zed-submit` · area: Editor grammars and highlighters · effort S · value medium · table-stakes · verifier: **confirmed**

**Gap.** zed-pike exists but is not in Zed's extension list. The submission was closed as stale after the contributor agreement check failed.

**Evidence.** https://github.com/zed-industries/extensions/pull/6805: opened 2026-07-13, closed 2026-09-02. A bot said the agreement was not on file, a re-check was requested, and a maintainer wrote "feel free to submit another PR". Zed's extensions.toml has no Pike entry; gleam was found there as a control.

**Proposal.** Sign the agreement at zed.dev/cla, fix the commit email the bot could not match, and resubmit pinned to the current grammar version.

**Caveats.** Signing needs the owner.

**Verifier checked.** gh pr view 6805: created 2026-07-13, closed 2026-09-02, CLA bot 'we don't have @TheSmuks on file', maintainer 'feel free to submit another PR'.

**Verifier correction.** The extension should first launch pike-language-server (A-zed-second-server).

### Get tree-sitter-pike into nvim-treesitter, Helix, difftastic and the parser list

`B-registries-treesitter` · area: Editor grammars and highlighters · effort M · value medium · table-stakes · verifier: **confirmed**

**Gap.** The grammar is good and already has highlight, fold, indent, injection, locals and tag queries, but these distributors do not carry it. It is not on npm or crates.io either.

**Evidence.** No Pike in nvim-treesitter SUPPORTED_LANGUAGES.md, helix languages.toml, the tree-sitter parser wiki list, tree-sitter-language-pack or the difftastic tree. Gleam appears in the text files checked as a control. `npm view tree-sitter-pike` returns nothing and crates.io returns 404. The query files are in the grammar repo under queries/.

**Proposal.** Publish to npm and crates.io first. Then submit to the parser list, Helix together with a language server entry, nvim-treesitter and difftastic. Keep one checklist in the grammar repo.

**Caveats.** Each project's acceptance rules were not read, and some may refuse small languages.

**Verifier checked.** npm 404, crates.io 404. No Pike in nvim-treesitter, Helix, the wiki list, tree-sitter-language-pack or the difftastic tree. queries/ holds folds, highlights, indents, injections, locals and tags. The grammar's README says it is on GitHub only.

### Pike highlighting for modern web documentation tools

`B-registries-highlighters` · area: Editor grammars and highlighters · effort S · value medium · table-stakes · verifier: **confirmed**

**Gap.** Pike code blocks are uncoloured in sites using Shiki, highlight.js, Prism, Chroma or Rouge. Pygments does support Pike.

**Evidence.** A path search over the full, untruncated file trees of shikijs/textmate-grammars-themes, highlightjs/highlight.js, PrismJS/prism, alecthomas/chroma and rouge-ruby/rouge finds no Pike. Pygments maps PikeLexer to *.pike and *.pmod in pygments/lexers/_mapping.py.

**Proposal.** Submit this repo's client/syntaxes/pike.tmLanguage.json to Shiki first, because that format needs no rewrite. Port the Pygments rules to Chroma next.

**Caveats.** highlight.js and Prism prefer separate plugin packages, which was not checked. bat was not verified, because its syntaxes are submodules.

**Verifier checked.** Full trees, not truncated, for shikijs, highlight.js, prism, chroma and rouge: 0 Pike paths. Pygments _mapping.py has PikeLexer.

### Replace the 2014 grammar GitHub uses to colour Pike

`B-linguist-grammar` · area: Editor grammars and highlighters · effort S · value medium · table-stakes · verifier: **confirmed**

**Gap.** GitHub colours Pike with hww3/pike-textmate, last changed in 2014. The better grammar in this repo is used only by VS Code.

**Evidence.** github-linguist grammars.yml maps vendor/grammars/pike-textmate to source.pike. `gh api repos/hww3/pike-textmate` gives pushed_at 2014-11-15. This repo has client/syntaxes/pike.tmLanguage.json. Linguist's CONTRIBUTING.md has a section "Changing the source of a syntax highlighting grammar".

**Proposal.** Move the TextMate grammar to its own small repo with a licence file and tests, use it here as the source, and propose it to Linguist. That repo can also feed Shiki.

**Caveats.** The two grammars were not compared side by side, so "better" is an assumption until sample files are rendered with both.

**Verifier checked.** Linguist .gitmodules points to hww3/pike-textmate, last pushed 2014-11-15. This repo has client/syntaxes/pike.tmLanguage.json.

**Verifier correction.** Which grammar is better is still unmeasured.

### A `setup-pike` GitHub Action

`B-setup-pike` · area: Version management and CI · effort M · value high · table-stakes · verifier: **confirmed**

**Gap.** Every Pike repo solves installing Pike in CI by itself. Most of the owner's repos use the Ubuntu package, two compile from source. This repo's own action needs special compiler flags to build Pike 8.0 on new GCC versions.

**Evidence.** ci.yml in pmp, punit-tests, pike-introspect and pike-ast runs `apt-get install -y pike8.0`; pike-ai-kb builds from source. .github/actions/setup-pike-introspect/action.yml documents the GCC 14+ failure and the gnu17 workaround. A GitHub search for setup-pike finds no such action.

**Proposal.** Extract that action to TheSmuks/setup-pike with a `pike-version` input, cached prebuilt binaries for Linux and macOS, optional pmp install, and a check that key C modules loaded. Then use it in every family repo, with 8.0 and 9.0 in the matrix.

**Caveats.** The binaries must be built and hosted somewhere, for example as release files. That storage is shared with pvm.

**Verifier checked.** ci.yml in pmp, punit-tests, pike-introspect and pike-ast uses apt pike8.0; pike-ai-kb builds from source. action.yml documents the GCC 14+ failure and the gnu17 flags. GitHub search for setup-pike finds only unrelated repositories.

### pvm cannot install Pike 9, and stock binaries are scarce

`B-pvm-nine` · area: Version management and CI · effort M · value high · table-stakes · verifier: **confirmed**

**Gap.** pvm reads only the `all` download folder, which stops at 8.0.1956. The 9.0 betas are in a different folder and come as source only.

**Evidence.** pvm.sh lines 26-27 set both URLs to .../pub/pike/all. That listing has no 9.x folder. https://pike.lysator.liu.se/download/pub/pike/beta/9.0.16/ lists only Pike-v9.0.16.tar.gz. Stable 8.0.1956 offers one Linux x86_64 build, one macOS 10.14 x86_64 build and Windows installers.

**Proposal.** Teach pvm the alpha and beta channels. Build relocatable Linux x86_64, Linux arm64 and macOS arm64 binaries once in CI, publish them with checksums, and let pvm, setup-pike and mise use the same files.

**Caveats.** Whether a Pike binary can be moved to another path without patching was not tested.

**Verifier checked.** pvm.sh sets both URLs to .../pub/pike/all. beta/9.0.16/ offers only Pike-v9.0.16.tar.gz. all/8.0.1956/ has one Linux x86_64 build, one MacOS-10.14 x86_64 build and Windows installers.

### `mise use pike`

`B-mise-plugin` · area: Version management and CI · effort S · value medium · table-stakes · verifier: **confirmed**

**Gap.** Neither mise nor asdf knows Pike, although mise is what the owner uses.

**Evidence.** The file tree of jdx/mise has registry/gleam.toml and registry/crystal.toml but no Pike file. asdf-vm/asdf-plugins has none either.

**Proposal.** Once prebuilt binaries exist, a mise registry entry pointing at those releases may be enough. Until then, wrap pvm's installer in a small plugin. Read .pikerc for the version.

**Caveats.** mise's rules for accepting new registry entries were not read.

**Verifier checked.** Full trees of jdx/mise and asdf-vm/asdf-plugins: no Pike path.

**Verifier correction.** Depends on the prebuilt binaries from B-pvm-nine.

### Refresh the official Docker image and distro packages

`B-distro-freshness` · area: Version management and CI · effort S · value medium · table-stakes · verifier: **partly**

**Gap.** The official Docker image is almost three years old and its `stable-latest` tag is documented as Pike 8.0.1116. Packages differ widely between systems.

**Evidence.** Docker Hub API: pikelang/pike last updated 2024-01-08, 54,730 pulls. Repology on 2026-12-24: nixpkgs unstable 9.0.16, Alpine edge 8.0.2040, Homebrew and AUR 8.0.1956, MacPorts 7.6.112. Debian madison: stable has 8.0.1956-1.

**Proposal.** Offer pikelang/pike-docker a scheduled workflow that rebuilds when a new version appears, adds arm64 and a 9.0 beta tag, and skips pushing when nothing changed. Open issues for the packages that lag.

**Caveats.** The repo belongs to the pikelang organisation, so its maintainers must accept the change. winget was not verified.

**Verifier checked.** Docker Hub: last_updated 2024-01-08, 54,745 pulls; stable-latest and 8.0.1116 pushed 9 seconds apart. Debian madison: trixie 8.0.1956-1. Homebrew and AUR 8.0.1956.

**Verifier correction.** The Nix, Alpine and MacPorts versions are unverified: Repology did not answer me. The image also has 8.0.1738 tags, newer than stable. The claim that the Docker image is stale holds.

### One modern, searchable documentation site for Pike and its packages

`B-docs-rs` · area: Documentation · effort L · value high · differentiator · verifier: **confirmed**

**Gap.** The official reference is a static generated manual. Packages installed through pmp have no generated documentation site. No Dash docset or devdocs entry exists.

**Evidence.** https://pike.lysator.liu.se/generated/manual/modref/ serves the tree reference. No Pike path in freeCodeCamp/devdocs. Kapeli/feeds and Dash-User-Contributions contain Elixir, Crystal and Nim but not Pike. Stock Pike extracts structured docs: Tools.AutoDoc.PikeExtractor.extractNamespace returned full XML for a test function.

**Proposal.** Generate pages from AutoDoc XML for every Pike version and every pmp package tag. Add instant search, type search (B-type-search), source links and a version switch that shows what changed. Export a Dash docset from the same data. The server already ships stdlib-autodoc.json, so hover can link to the page.

**Verifier checked.** Modref page answers 200. No Pike path in devdocs, Kapeli/feeds or Dash-User-Contributions. The worker already uses Tools.AutoDoc.PikeExtractor (handle_autodoc).

**Verifier correction.** Stock Pike already ships extract_autodoc, join_autodoc and autodoc_to_split_html (`pike -x`), so the pipeline exists. What is missing is hosting, search and versions.

### Run the examples in AutoDoc comments as tests

`B-doctest` · area: Documentation · effort M · value medium · differentiator · verifier: **confirmed**

**Gap.** No tool was found that checks code examples in Pike documentation. Elixir, Rust and Python can run theirs.

**Evidence.** PUnit's README documents no such feature. AutoDoc extraction with positions works on stock Pike, see B-docs-rs. The pike-ai-kb README says its examples are verified against 8.0.1116, so the owner already does this by hand for one repo.

**Proposal.** Collect @example and code blocks through Tools.AutoDoc, run each one, and compare with a comment holding the expected value. Report through PUnit. In the editor, show a run button above the example and the real result beside it. Running it on Pike's own library would find stale examples to report upstream.

**Caveats.** Existing examples have no expected-output convention, so at first this only proves that they compile and run.

**Verifier checked.** PUnit README has no such feature. AutoDoc extraction yields file and first-line positions.

**Verifier correction.** pike-ai-kb's pike-validate-example already compiles and optionally runs one example. Reuse it.

### A package index for pmp that needs no server

`B-package-index` · area: Packaging and distribution · effort M · value medium · differentiator · verifier: **confirmed**

**Gap.** pmp installs from any git repo but offers no way to find packages. The old repository, modules.gotpike.org, still answers but is nearly unused. Users cannot search either from an editor.

**Evidence.** pmp --help lists no search or publish command, and its README says "No registry, no sign-up". http://modules.gotpike.org/rss/recent shows Public.USB on 2026-02-17, then entries from 2020 and 2019.

**Proposal.** Keep git as the source and add a generated index: a nightly job finds repos with pike.json, records versions, licence, minimum Pike, documentation and compile status per Pike version, and publishes static JSON plus a web page. `pmp search` and editor completion in pike.json read that file. Import the gotpike modules that still compile.

**Caveats.** Few packages carry pike.json today, so the index starts almost empty unless old modules are imported.

**Verifier checked.** The pmp README lists no search or publish command and says 'No registry, no sign-up'. The gotpike RSS shows Public.USB 2026-02-17, then 2020 and 2019.

**Verifier correction.** Stock Pike already has clients for the old repository: `pike -x monger` and `pike -x module`.

### Dependency lists and security notices for pmp projects

`B-advisories-sbom` · area: Packaging and distribution · effort S · value low · table-stakes · verifier: **confirmed**

**Gap.** pmp has a lock file with hashes but no SBOM export and no check for known vulnerabilities. Dependabot and Renovate do not support Pike.

**Evidence.** pmp --help shows no audit or sbom command. No Pike in the Dependabot ecosystem page, the Renovate manager list or the OSV schema page; Bundler, Gleam and Hex were found there as controls. pmp already has its own update workflow, dep-update.yml.

**Proposal.** Add `pmp sbom` that writes CycloneDX from pike.lock. Dependencies are git commits, so check them against OSV by commit. A Renovate custom rule for pike.json is smaller than a full manager.

**Caveats.** With so few packages this matters mainly to companies that must provide an SBOM, such as Roxen users. OSV's commit lookup was not tested.

**Verifier checked.** The pmp command list has no sbom or audit. No Pike on the Dependabot, Renovate or OSV ecosystem pages (the OSV hits are 'pikepdf'). pike.lock records versions, hashes and commits for direct installs.

**Verifier correction.** Low value is right. pike.lock records the commit only for directly installed packages, so indirect ones cannot be looked up by commit.

### Check a release for breaking API changes, using the compiler as judge

`B-api-diff` · area: Type tooling · effort M · value medium · differentiator · verifier: **confirmed**

**Gap.** Package authors choose version numbers by hand. Elm and Rust can detect breaking changes. pmp resolves by semantic version, so a wrong number breaks its users.

**Evidence.** Prototype inst/api.pike listed the typed API of the Array module, 42 entries, for example `Array.columns: function(array, array : array(array))`. The type check functions are available on stock Pike, see B-type-search.

**Proposal.** Add `pmp semver-check`: dump typed APIs of the last tag and the working tree, compare with Pike's subtype rules, and name the smallest valid version bump with the reason. Run the same tool between Pike 8.0 and 9.0 to publish an exact list of library changes.

**Caveats.** Listing members loads the module and runs its code. Object members and constants need extra work.

**Verifier checked.** `pike api.pike Array` printed typed entries. C2's api.pike is the complete version of this idea.

**Verifier correction.** Merge with C2-api-semver.

### Replace `mixed` with types observed while the tests run

`B-type-recorder` · area: Bold: types from real runs · effort L · value high · moonshot · verifier: **confirmed**

**Gap.** Much Pike code is loosely typed, and the server cannot infer more: runtime type inference always answers mixed. No tool suggests annotations.

**Evidence.** docs/known-limitations.md lists issue #233, "Runtime type inference always answers mixed". The probe prototype already receives real local values, `locals=(["a": 1, "n": 2])`. Stock Pike has `-rT`, which turns on strict types for all files (`pike --help=options`).

**Proposal.** Record the types of arguments, returns and variables during a test run. Join them per declaration, propose the narrowest type that the compiler accepts, and offer it as a code action with how often it was seen. Never write a type unless the file still compiles with strict types.

**Caveats.** Observed types are only as complete as the tests. Range types such as int(0..255) should be suggested, not applied, because a test never proves an upper limit.

**Verifier checked.** #233 is open and listed in known-limitations.md. `pike --help=options` lists -rT. C1's recorder reproduces.

**Verifier correction.** C1-mixed-codemod shows that automatic replacement qualifies in few places. Ship the observed-type hover first and treat rewriting as optional.

### A Pike rule pack for ast-grep, with security rules

`B-ast-grep-rules` · area: Linters and static analysis · effort S · value high · table-stakes · verifier: **partly**

**Gap.** No separate Pike linter was found that people can run in CI. The server has four lint rules. ast-grep and Semgrep do not list Pike, but ast-grep accepts custom grammars.

**Evidence.** server/src/features/lintRules/index.ts runs unused symbols, unreachable code, missing return and unused imports. Tested with ast-grep 0.45.0 and tree-sitter-pike: with `expandoChar: _`, pattern `Process.system($A + $B)` matched `Process.system("rm "+foo)` and not `Process.system("ls")`. With the default setting it matched nothing.

**Proposal.** Publish a repo with the ready configuration, prebuilt grammar libraries and tested rules: shell commands built from strings, SQL built by concatenation, disabled TLS checks, unescaped output in Roxen tags. Let teams add their own rules in YAML.

**Caveats.** Pattern rules have no type knowledge. CodeQL and SonarQube support was not verified.

**Verifier checked.** tree-sitter-pike already ships sgconfig.yml with expandoChar _, rules/example.yml and README instructions. A scan with ast-grep 0.51.4 works on demo.pike.

**Verifier correction.** The configuration and a sample rule already exist. What is missing is the rule pack, prebuilt libraries and the `--custom-languages allow` flag needed since ast-grep 0.50. C2-ast-grep-rules states this correctly.

### `pike-language-server check`: the editor's diagnostics in CI

`B-check-cli` · area: Linters and static analysis · effort M · value high · table-stakes · verifier: **confirmed**

**Gap.** The diagnostics users see in the editor cannot be run as a normal command with an exit code. Teams therefore cannot stop a pull request on the same findings.

**Evidence.** bin/pike-language-server documents only `--stdio` use. package.json has internal scripts such as audit:sweep and probe, not a user command.

**Proposal.** Add `check [paths]` that runs the compiler and the lint rules over a tree and prints text, JSON or SARIF, so GitHub can show results on a pull request. Add a baseline file so an old project can start with zero new findings. Provide a pre-commit hook that runs it beside pike-fmt.

**Caveats.** The full argument handling in the bin file was read only partly.

**Verifier checked.** Read bin/pike-language-server in full: only --stdio, --version and --help.

### pre-commit hooks for pike-fmt and the checker

`B-precommit` · area: Build and project tooling · effort S · value medium · table-stakes · verifier: **confirmed**

**Gap.** pike-fmt cannot be used from the pre-commit framework, because its repo has no hook definition. The npm command also does not start by itself in 0.1.10, so a hook would fail.

**Evidence.** The file trees of TheSmuks/pike-fmt and punit-tests contain no .pre-commit-hooks.yaml. The pike-fmt README says "the command npm installs does not start by itself" and asks users to add an alias. npm shows 0.1.10 as current.

**Proposal.** Fix the npm command first, with a test that installs the packed file and runs it. Then add .pre-commit-hooks.yaml with format, format-check and check entries.

**Verifier checked.** No .pre-commit-hooks.yaml in pike-fmt or punit-tests. Installed pike-fmt@0.1.10 from npm: `./node_modules/.bin/pike-fmt` fails with `import: command not found`, rc 2; `node dist/cli.js` works.

**Verifier correction.** The cause is a missing `#!/usr/bin/env node` line in dist/cli.js, so a one-line fix. The published command is broken for everyone and has no open issue. High value.

### Export the index as SCIP and ctags

`B-ctags-scip` · area: Code intelligence beyond the editor · effort M · value medium · table-stakes · verifier: **confirmed**

**Gap.** No indexer turns Pike code into data for code search. Universal Ctags has no Pike parser and SCIP lists no Pike indexer. GitHub's code navigation page does not list Pike.

**Evidence.** No Pike in universal-ctags main/parsers_p.h, in the SCIP README's list of indexers (read in full), or on GitHub's code navigation page; Elixir was found on the ctags and GitHub pages as a control. tree-sitter-pike has queries/tags.scm. The SCIP README offers TypeScript bindings.

**Proposal.** Add `pike-language-server index --format scip|ctags`. The server already resolves definitions and references across files, so this is an exporter. SCIP serves Sourcegraph-style search and lets agents read references without a running server. ctags serves Vim, Emacs and less.

**Caveats.** Open issues such as #250, #252 and #272 mean some references are wrong today, and an export would repeat those errors. GitHub navigation is chosen by GitHub and may not take outside requests.

**Verifier checked.** universal-ctags tree and parsers_p.h: no Pike. SCIP README: none. GitHub's rendered navigation page: Elixir listed, Pike not. queries/tags.scm exists.

### Flame graphs from a stock Pike process

`B-profiler` · area: Coverage and profiling · effort M · value medium · differentiator · verifier: **confirmed**

**Gap.** Pike's own profiling needs a special build, and nothing produces a format that modern viewers open. Debug.Profiling requires get_profiling_info, which is absent in the tested build.

**Evidence.** all_constants()["get_profiling_info"] is 0 on local 8.0.1116. lib/modules/Debug.pmod/Profiling.pmod in the Pike source starts with `#require constant(get_profiling_info)`. Prototype inst/prof.pike sampled another thread's backtrace: 48 of 49 samples showed main > work > slow > quick.

**Proposal.** Build a module started with `pike -m` that samples all threads and writes speedscope JSON or folded stacks. Add an exact mode using probes for short functions. In the editor, show time per line beside the code.

**Caveats.** Resolution was poor: 49 samples in 2.44 seconds of CPU with a 2 ms timer, because Pike switches threads rarely. Good for long jobs, not for short ones. Distribution builds were not checked for profiling support.

**Verifier checked.** get_profiling_info is 0. prof.pike re-run: 47 samples in 2.32 s, 46 of them main;work;slow;quick.

### Find memory leaks by comparing two heap counts

`B-heap-diff` · area: Coverage and profiling · effort S · value medium · differentiator · verifier: **confirmed**

**Gap.** Pike can already count live objects per class, but nothing presents it. Long-running Roxen servers are the case that needs it.

**Evidence.** Prototype inst/heap.pike: Debug.count_objects() returned `"/main()->Leak" 1000` for 1,000 live objects. Debug.memory_usage() returned 48 counters. Debug.find_all_clones and Debug.size_object also exist on stock 8.0.1116.

**Proposal.** Add two commands to the live attach console: take a snapshot, then compare. Show classes that grew, their size and a jump to the class. For one object, search the heap for what still refers to it.

**Caveats.** count_objects gives counts, not reasons. The reference search has not been built and may pause a large process.

**Verifier checked.** heap.pike re-run: `/main()->Leak` 1000; memory_usage has 48 counters.

### Record a run and step backwards through it in the editor

`B-trace-record` · area: Bold: recorded runs · effort L · value medium · moonshot · verifier: **confirmed**

**Gap.** No Pike tool lets you go back to an earlier state. Even well-served languages often lack this.

**Evidence.** The probe prototype sees each statement with its locals. Stock `pike -t2 script.pike` already logs calls and returns with file and line, for example `t.pike:4: ...->fib() returns: 1`.

**Proposal.** Save each statement, its changed locals and call depth to a compact file during one test run. The debug adapter then serves the file instead of a live process, with step back and "when did this variable last change". Limit recording to one test and a fixed size.

**Caveats.** Changing arrays, mappings and objects must be copied or summarised, which costs time and memory. Build it only after the debugger. More fun than need for most users.

**Verifier checked.** The prototype sees statements and locals. C1 already steps back using fork().

**Verifier correction.** C1's fork-based step back gives part of this without recording. Agree it is mostly fun.

### Show real values from the last test run beside the code

`B-inline-values` · area: Bold: live examples · effort M · value high · differentiator · verifier: **confirmed**

**Gap.** Hover can only show types, and often mixed. The developer still has to add write() calls to see values.

**Evidence.** docs/known-limitations.md lists #235, no hover or completion for members of an untyped receiver. The probe prototype captured `"a": 1, "n": 2` at a source line.

**Proposal.** After a run, keep one sample of locals per line. Show it as faint text at the end of the line and in hover, labelled with the test it came from. Clear it when the line changes. Use the sampled class of an untyped receiver to offer completion, marked as observed.

**Caveats.** Values may contain secrets, so keep them in memory and off by default for code outside tests.

**Verifier checked.** Locals capture reproduced in both prototypes. Nothing in the extension provides inline values.

**Verifier correction.** #235 is closed, though its behaviour remains.

### Generate random valid Pike programs and compare compilers

`B-diff-fuzz` · area: Bold: compiler fuzzing · effort M · value medium · moonshot · verifier: **confirmed**

**Gap.** No fuzzer for the Pike compiler was found. The 9.0 compiler is changing fast and is still getting crash fixes.

**Evidence.** Commit "Compiler: Fix division by zero error in peephole optimizer" is dated 2026-12-23 on branch 9.0. The 9.0 CHANGES file lists many compiler crash and machine code fixes. A search for LLVMFuzzer in src/ of the Pike source finds nothing.

**Proposal.** Generate small typed programs from the tree-sitter grammar and the type rules. Run each on 8.0, on 9.0 with machine code and on 9.0 without it, and compare output. Shrink differences automatically and report them upstream. The same generator tests pike-fmt: formatted code must compile to the same behaviour.

**Caveats.** This mostly helps upstream Pike and builds goodwill there. Known differences between 8.0 and 9.0 must be filtered out.

**Verifier checked.** The commit 'Compiler: Fix division by zero error in peephole optimizer' is on branch 9.0. Code search for LLVMFuzzer in pikelang/Pike: 0.

**Verifier correction.** The commit date is 2026-12-24 UTC, not 12-23. Value to the owner is low to medium.

### Shrink a failing Pike file to a minimal example in one click

`B-reducer` · area: Bold: automatic bug reports · effort S · value medium · differentiator · verifier: **confirmed**

**Gap.** Reports against the compiler, the grammar and the server need a minimal example, and making one is manual. This repo's rules require it for every upstream issue.

**Evidence.** AGENTS.md, Operating Principle 8: an issue "must include: (a) a minimal reproduction". tools/roxen-lab/oracle.pike gives an automatic verdict that a reducer can test against.

**Proposal.** Remove tree-sitter nodes step by step while the same symptom remains: same compiler message, same parse error, or same wrong server answer. Rename identifiers so private code can be shared. Offer it as `Pike: Report this diagnostic`, which opens an issue draft with the small file and versions.

**Caveats.** Existing generic reducers may be enough and should be tried first. The user must see the reduced file before anything is sent.

**Verifier checked.** AGENTS.md principle 8 quoted correctly. oracle.pike exists. No reducer in tools/.

### Hover that shows how real code uses a function

`B-corpus-usage` · area: Bold: usage from real code · effort M · value medium · differentiator · verifier: **confirmed**

**Gap.** AutoDoc often describes a function without a realistic call. No Pike code search with usage examples was found.

**Evidence.** GitHub code search on 2026-12-24 reports 6,200 files with extension .pike and 1,082 with .pmod. Rosetta Code has 163 Pike pages.

**Proposal.** Index public Pike code with its licence and link. For each library function keep the most typical calls and the arguments people pass. Hover shows two examples with links. The counts also tell the owner which functions deserve better docs and completion ranking.

**Caveats.** Store links and short excerpts only, and respect licences. Extension counts may include other languages.

**Verifier checked.** GitHub code search: .pike 6,200 and .pmod 1,082. Rosetta Code API: 163 pages in Category:Pike.

### Give coding agents the language server, not only a knowledge base

`B-agent-lsp` · area: AI tooling · effort S · value high · differentiator · verifier: **partly**

**Gap.** pike-ai-kb offers seven tools that evaluate code, check syntax and describe symbols. None can answer project questions such as references, callers, rename or diagnostics across files. The server has those answers.

**Evidence.** pike-ai-kb README lists pike-evaluate, pike-check-syntax, pike-describe-symbol, pike-list-modules, pike-list-methods, pike-validate-example and pike-signature. Claude Code's plugin reference documents an `lspServers` field with command and extensionToLanguage: https://code.claude.com/docs/en/plugins-reference.

**Proposal.** Publish a small Claude Code plugin that registers pike-language-server and the existing Pike skills together. Then add project tools to the MCP server for other agents: diagnostics, definition, references, callers, type search and rename preview, all using the same server.

**Caveats.** The plugin was not built or tested here. The plugin reference was searched for its LSP parts, not read in full.

**Verifier checked.** The pike-ai-kb README lists exactly the seven tools. The plugin reference documents lspServers. But pike-agent-skills 2.1.0 and roxen-agent-skills 1.4.0 already are Claude Code plugins with plugin.json and marketplace.json; neither has lspServers.

**Verifier correction.** Do not publish a new plugin. Add an lspServers entry to pike-agent-skills. That is minutes of work; the MCP tools are the separate item C2-pike-query-mcp.

### A Pike benchmark for language models, graded by the real compiler

`B-llm-benchmark` · area: AI tooling · effort M · value medium · differentiator · verifier: **confirmed**

**Gap.** No benchmark measures how well models write Pike. The owner's skills and knowledge base therefore have no score to improve against.

**Evidence.** nuprl/MultiPL-E has no Pike file in its tree. pike-ai-kb verifies its own examples but reports no model results. This repo's AGENTS.md says "agent priors on Pike are unreliable".

**Proposal.** Write about 150 tasks with hidden PUnit tests: syntax traps, library use, Roxen modules and Pike 9 features. Grade by compiling and running in a sandbox. Report each model with and without the skills. Every common mistake becomes a lint rule or a line in the knowledge base.

**Caveats.** Translating existing benchmark tasks is quicker but those answers may already be in training data.

**Verifier checked.** nuprl/MultiPL-E tree (not truncated): no Pike path.

### A shareable Pike playground

`B-playground` · area: REPL and notebooks · effort M · value medium · table-stakes · verifier: **partly**

**Gap.** Pike has no official playground. Compiler Explorer, Wandbox and Piston do not support it. Try It Online lists Pike, and Tutorialspoint has a page for it. None offers types, docs or a choice of Pike versions.

**Evidence.** https://godbolt.org/api/languages has no Pike. Wandbox's list of 35 languages and Piston's 82 package folders have none. TIO's languages.json contains pike. https://tutorialspoint.com/compilers/online-pike-compiler.htm answers 200.

**Proposal.** Run Pike 8.0 and 9.0 in short-lived containers without network, with memory and time limits. Use the browser editor with this repo's grammar and the server's hover. Give each snippet a link and embed it in the cookbook and docs. Show 8.0 and 9.0 results side by side, which also explains the migration.

**Caveats.** Running strangers' code needs real isolation and someone to operate it. `pike -q#`, which should limit instructions, had no effect on the tested build. The Tutorialspoint page was not tested by running code.

**Verifier checked.** godbolt, Wandbox and Piston have no Pike; TIO does; the Tutorialspoint page answers 200. `pike -q1000` on a 100M loop stopped in 0.04 s without printing; without -q it printed `done 100000000` in 0.9 s.

**Verifier correction.** The caveat that `-q#` has no effect is wrong. It stops execution, silently and with exit code 0, so a playground must detect the cut-off itself. The gap claim holds.

### Compile Pike to WebAssembly

`B-wasm-pike` · area: REPL and notebooks · effort XL · value medium · moonshot · verifier: **partly**

**Gap.** No WebAssembly build of Pike was found. It would allow a playground with no server and an extension that needs no Pike installed, including in the browser version of VS Code.

**Evidence.** In the Pike master source of 2026-12-24, only src/post_modules/SDL/SDL.cmod mentions emscripten or wasm. One web search found no such port.

**Proposal.** Start with the smallest useful target: the interpreter without machine code, threads, processes or C libraries beyond GMP, able to compile a file and report errors. If that works, use it as a fallback checker when `pike` is not on the PATH.

**Caveats.** Feasibility is unproven. Dynamic modules, signals and the build system's need for an existing Pike are likely obstacles. Try for a few days, then decide.

**Verifier checked.** Code search in pikelang/Pike: emscripten 0; wasm 1 hit, in lib/modules/MIME.pmod/ext_to_media_type.pmod.

**Verifier correction.** The one hit I found is a MIME table, not SDL.cmod. Code search can miss files. No port was found, so the conclusion stands.

### Pike notebooks inside VS Code, without Jupyter

`B-notebooks` · area: REPL and notebooks · effort M · value low · differentiator · verifier: **confirmed**

**Gap.** Two Jupyter kernels exist and both look abandoned. One dates from 2016 and needs IPython 3. The other, by hww3, was last changed in 2021 and needs a ZeroMQ module from the old package site.

**Evidence.** https://github.com/kevinior/jupyter-pike-kernel, last push 2016-11-21. https://github.com/hww3/pike-kernel-jupyter, last push 2021-03-24; both READMEs read in full. Tools.Hilfe.Evaluator evaluated code from a script, see B-live-attach.

**Proposal.** Use VS Code's notebook interface with a Hilfe process behind it and plain text files on disk. Render images and tables. With live attach, a notebook can run against a live server as an operations runbook. hww3's kernel already has result types worth reusing.

**Caveats.** Neither kernel was run. Demand is unknown; the runbook use is the interesting part.

**Verifier checked.** gh api pushed_at: kevinior/jupyter-pike-kernel 2016-11-21, hww3/pike-kernel-jupyter 2021-03-24. The Hilfe evaluator works from a script.

**Verifier correction.** I did not re-read the kernels' READMEs. Agree on low value.

### `pmp new`: a project that is ready to run, test and publish

`B-pike-new` · area: Build and project tooling · effort S · value medium · table-stakes · verifier: **confirmed**

**Gap.** `pmp init` creates only pike.json. poppa/pike-project makes module skeletons but was last changed in 2021. There is no equivalent of `cargo new` with tests and CI.

**Evidence.** pmp README: "`pmp init` Create `pike.json`". `gh api repos/poppa/pike-project` gives last push 2021-06-19; its README says it generates CMOD and PMOD skeletons.

**Proposal.** Add `pmp new app|module|roxen-module|cmod <name>` with source, one passing test, .editorconfig, formatter check and a CI file that uses setup-pike. Test every template by creating it and running its tests.

**Verifier checked.** The pmp README command table has init ('Create pike.json') and no new. poppa/pike-project last pushed 2021-06-19.

### Ship a Pike program as one file

`B-single-binary` · area: Build and project tooling · effort M · value medium · table-stakes · verifier: **confirmed**

**Gap.** No current tool was found that packages a Pike program with its modules and interpreter. Go, Rust, Deno and Bun users expect it. Pike once had work in this direction: loading modules from ZIP files.

**Evidence.** Branch bill/master_archive_support has "master: add support for adding include and program paths from within ZIP files", 2014-02-14. pmp --help has no build or bundle command.

**Proposal.** Start simply: `pmp bundle` writes a self-extracting file with Pike, the locked modules and the script, unpacked once to a cache folder keyed by hash. Later, load directly from the archive with a custom master.

**Caveats.** C modules link to system libraries, so a portable file needs builds against an old glibc or static libraries. The 2014 branch was not tried.

**Verifier checked.** Branch bill/master_archive_support has the quoted commit. pmp has no build or bundle command.

**Verifier correction.** The commit's committer date is 2014-12-04, not 2014-02-14.

### Editor support for .cmod files and bindings from C headers

`B-cmod-tools` · area: Build and project tooling · effort L · value medium · differentiator · verifier: **confirmed**

**Gap.** Pike's C modules are written in .cmod files. The language server does not register that extension, and Go to Definition stops at C symbols. No header-to-binding generator turned up.

**Evidence.** package.json registers only .pike, .pmod and .mmod. docs/known-limitations.md lists #228, no definition for symbols implemented in C. Stock Pike has Parser.C and Tools.Standalone.precompile. Upstream branch grubba/gobject-introspection-compiler was active on 2026-09-29.

**Proposal.** Phase 1: parse PIKEFUN and PIKECLASS declarations and map each symbol to its line in Pike's source, which solves #228 for the library. Phase 2: highlighting and outline for .cmod. Phase 3: read a C header and write a first .cmod with matching types and a test stub.

**Caveats.** Standard installs ship no .cmod source, so phase 1 needs a prebuilt index per version or links to GitHub.

**Verifier checked.** The manifest lists only .pike, .pmod and .mmod. #228 is open. grubba/gobject-introspection-compiler last commit 2026-09-29.

**Verifier correction.** Phase 1 is easier than implied: CExtractor already returns file and first-line, so no new PIKEFUN parser is needed.

### RXML support: tags, attributes and links to the Pike code behind them

`B-rxml` · area: Roxen-specific tooling · effort L · value high · differentiator · verifier: **partly**

**Gap.** The extension knows Roxen's Pike API but not RXML, the template language that uses it. Templates get no completion, and a tag cannot be followed to the module that defines it.

**Evidence.** package.json's language list has only `pike`. A Marketplace search for "roxen" returns only this extension. A search for "rxml" returns Ramses-Superapp.rxml-language-support and halo-studio-dsl, neither described as Roxen. The repo already ships roxen-index.json and a Roxen lab container.

**Proposal.** Register an RXML language on top of HTML. Build the tag list from the modules that register tags, including the user's own. Offer completion for tags, attributes and scopes such as &form.x;, hover docs, and definition from a tag to its Pike class. Warn about unknown tags only when all modules are known.

**Caveats.** The two RXML extensions were judged by name and search result, not installed. The older TheSmuks/pike-lsp claims RXML support; check what can be reused.

**Verifier checked.** The current extension has none. The Marketplace search for rxml returns the two named extensions, neither Roxen. The legacy TheSmuks/pike-lsp contains a full features/rxml/ tree.

**Verifier correction.** The owner already has a TypeScript implementation. Treat this as a port, M to L. See A-rxml.

### One command to run, reload and read logs from a local Roxen

`B-roxen-devserver` · area: Roxen-specific tooling · effort M · value medium · differentiator · verifier: **partly**

**Gap.** Trying a Roxen module means a manual install, a manual module reload and separate log files. The container in this repo can start Roxen but was made as a test oracle.

**Evidence.** tools/roxen-lab/README.md: `docker run --rm pike-lsp/roxen-lab:6.1 serve` starts the server, and the build takes 10-20 minutes. The extension has three commands: moveLinesUp, moveLinesDown and showErrorLog.

**Proposal.** Publish the image prebuilt. Add `Roxen: Start dev server`, which mounts the workspace modules, reloads the module when its file is saved, and turns backtraces in the log into clickable problems. The live attach console makes this a full loop: edit, reload, inspect.

**Caveats.** Pike's `--autoreload` option did not pick up changes in two small tests, so reload should use Roxen's own module reload. That path was not tested.

**Verifier checked.** tools/roxen-lab/README.md, 'Known defect: Roxen does not finish starting': `serve` fails compiling base_server/roxen.pike with 'Cannot inherit program in pass 2'. It fails the same way on 8.0.1116 and on 8.0.2029.

**Verifier correction.** The premise that the container starts Roxen is false, so publishing the image gives users a server that does not boot. Effort is L or more and starts with fixing that defect. The --autoreload remark is unverified; my own test was inconclusive.

### Help upstream finish the debugger interface for Pike 9

`B-upstream-debug-api` · area: Community infrastructure · effort L · value medium · differentiator · verifier: **confirmed**

**Gap.** Pike 9 can read and change the locals of a running frame, which is described as meant for debuggers. It has no way to stop at a line. The missing half was written in 2018-2019 and never merged.

**Evidence.** 9.0 CHANGES: Pike.LiveBacktraceFrame "can be used to eg examine (and change) local variables, and is intended for debugger use". Searching src/ and lib/ of master for `breakpoint` finds only gdb helpers. The branch bill/debugger-concept has breakpoint, stepping and debug_server code.

**Proposal.** Offer the Pike developers a small patch: one callback on line change, off by default, with a measured cost when off. The debug adapter then uses it on Pike 9 and keeps instrumentation for Pike 8. Ask hww3 and the maintainers before writing it.

**Caveats.** Acceptance is up to the Pike developers. Why the branch was not merged is unknown.

**Verifier checked.** CHANGES:797-802 says LiveBacktraceFrame is intended for debugger use; it is in builtin.cmod:3640 on master. No line hook found.

**Verifier correction.** Not only gdb helpers: src/operators.c on master has an empty `void o_breakpoint(void) { /* Does nothing */ }`, a possible starting point to ask maintainers about.

### A single, tested page that lists what works for Pike today

`B-awesome-and-forum` · area: Community infrastructure · effort S · value medium · table-stakes · verifier: **confirmed**

**Gap.** No curated list of Pike tools was found. The official community page names mailing lists, a Discord and an IRC channel on freenode, and no tools. The LSP and debug adapter implementer lists do not mention Pike.

**Evidence.** https://pike.lysator.liu.se/forums/ read in full. A GitHub search for awesome-pike returns two unrelated repositories. No Pike in the LSP server list or the DAP adapter list; Gleam and Elixir were found there as controls.

**Proposal.** Turn pike-dev's README into that page, with a status column filled by CI: installs, works on 8.0, works on 9.0. Submit the server to the LSP list and nvim-lspconfig. Ask the Pike site's maintainers to link to the page and update the IRC entry.

**Caveats.** Whether #pike still exists on freenode was not checked.

**Verifier checked.** The forums page names mailing lists, Discord and #pike on freenode, and no tools. The awesome-pike search returns two unrelated repositories. The LSP and DAP lists have no Pike.

**Verifier correction.** The pike-dev README already is a hub with a hand-written status column, but covers only the owner's projects.

### Defects noticed in passing

- docs/existing-tooling.md:19 and :140 say no tree-sitter grammar for Pike exists, while section 8 of the same file describes tree-sitter-pike. The file also calls TheSmuks/pike-lsp the only meaningful language server.
- pike-fmt 0.1.10, current on npm: its README says the installed command does not start by itself and needs a shell alias.
- PUnit exits with 0 when it finds no test class, including when the only test file does not compile (its README says so). CI can pass without running a test.
- pvm.sh lines 26-27 read only the /pub/pike/all folder, so `pvm ls-remote` and `pvm install` cannot see the 9.0 betas in /pub/pike/beta.
- docs/other-editors.md opens by telling users to clone the repo and use Bun, and registers the server by hand, although the server is on npm and bin/pike-language-server runs on plain Node.
- Stock Pike 8.0.1116: listing the Tools module prints compile errors from Tools.pmod/PV.pike (missing GTK), and `pike -x list` fails with "Could not resolve Tools.Standalone.list". Neither is a defect in this repo.

## C1. Runtime probes on stock Pike 8.0.1116

All eight probes were run on stock Pike 8.0.1116. An earlier run of this slice had left prototypes in the scratch directory. I re-ran the ones the findings rest on and extended them, and every number below is from this run (load average 5 to 10).

Main answers:
- **P1, security:** Opening a file in the editor DOES run attacker code. I showed it through the real built server with nothing but textDocument/didOpen. The second works even in `#if constant(...)` and under cpp() alone. VS Code Restricted Mode limits this by default. Other clients have no such gate.
- **P2, debugger:** Pike 8.0 has no built-in breakpoint facility. Source instrumentation gives breakpoints, locals, set, eval, step and fork-based step-back at about 2.5x on a hot loop.
- **P3 and P8, types (the best find):** The compiler hands over the exact type of an expression at a position, locals included, in about 0.1 ms on a small file. `(program)type` plus `_describe_program` then yields the members with their types. This is a real fix path for issues #233 and #235.
- **P4, coverage:** Nothing is built in. The prototype writes lcov.
- **P5, Hilfe backend:** Works without a terminal, about 0.12 ms per warm evaluation. Time limits need fork.
- **P6, strict types:** A strict-mode preview is realistic. An automated mixed-to-type codemod is not demonstrated.
- **P7, live attach:** Works if the process cooperates. Roxen already ships an authenticated Hilfe port. The stock async Hilfe has a replay bug that makes it unsafe as it is.

My ranking of what is worth doing: 1) the P1 fix, 2) the type-at-position probe, 3) lcov coverage, 4) strict preview, 5) debugger. Compile-time type assertions, macro expansion and inline evaluation are cheap extras. Roxen attach and observed types are bolder and narrower. The notebook kernel is mostly fun.

Prototypes (296 KB in total) are in /tmp/claude-1000/-home-smuks-work-pike-language-server/b809e4f4-49ff-4082-a253-186b92f59c1b/scratchpad/c1/. The repo was not touched.

### Compile-time code execution when a file is opened

`C1-open-file-runs-code` · area: security · effort S · value high · table-stakes · verifier: **confirmed**

Details are withheld from this public record until the trust gate (backlog item S1) is released, as `.github/SECURITY.md` asks. The full finding is kept with the maintainer.

### An optional sandbox for the Pike worker on Linux

`C1-worker-sandbox` · area: security · effort M · value medium · differentiator · verifier: **confirmed**

Details are withheld from this public record until the trust gate (backlog item S1) is released, as `.github/SECURITY.md` asks. The full finding is kept with the maintainer.

### A compile-handler restriction as defence in depth

`C1-handler-static-assert` · area: security · effort S · value low · table-stakes · verifier: **confirmed**

Details are withheld from this public record until the trust gate (backlog item S1) is released, as `.github/SECURITY.md` asks. The full finding is kept with the maintainer.

### Exact compiler type and member list for an expression at a position, locals included, in about 0.1 ms

`C1-type-at-position` · area: types · effort M · value high · differentiator · verifier: **confirmed**

**Gap.** Issue #233 has two layers. First, worker.pike's handle_typeof keeps the result only `if stringp`, while typeof gives a type value, so it always answers 'mixed'. Second, its wrapper adds `constant _typeof_result = typeof(expr)` at file scope, so even with the first fixed, locals and parameters answer 'Undefined identifier'. Stock Pike has a better channel: `_Static_assert(__probe(typeof(EXPR)), "")` inserted at the cursor passes the type value to a worker function during compilation. The probed expression is only typed, not run. `(program)type` then gives the class, and `_describe_program` lists names, types and the protected flag with no instance.

**Evidence.** `pike members_at.pike` in c1/p8, probing inside a foreach body: `m[s][0] { Conf = object(implements x()->Conf) } (132 us) port: int; secret[protected]: int; url: function(void | int : string)`; `mk() ... (136 us)` with no `RAN` output from mk's werror; `Stdio.File("/etc/passwd") object(is Stdio.File) (12314 us) open: function(string, string, void | int : int); ...`; `s string (93 us) no program`. `pike pos.pike` in c1/p3: `mk2()->kids[*]->url() -> string (161 us)`, `argv[0]/"," -> array(string)`, `a -> mixed` for `mixed a = mk2()`, and `side effect ran: 0` for a probed Stdio.write_file. Large file, `pike big.pike` (3000+ line Hilfe.pmod): correct type in 17 to 56 ms, but with a syntax error elsewhere the only answer is `syntax error, unexpected ';'`. Current code: server/pike/worker.pike handle_typeof, the FIXME(#233) line; `pike ty.pike` shows `a %O=0 Undefined identifier a.` for the file-scope form.

**Proposal.** Replace the `typeof` request with `typeAt {source, line, column, expression}` returning the type text plus members. Insert the probe on the statement's own line so numbering stays put. For `mixed x = EXPR`, probe EXPR instead of x to get the initialiser's type, labelled 'inferred from initialiser'. That serves hover, inlay hints and `->` completion for #233 and #235, including cases tree-sitter resolution cannot do (automap, `map()` results, indexing). While the user is typing `foo->`, the buffer does not parse, so send a repaired buffer: use the tree-sitter tree to blank or complete the broken statement and probe the receiver only.

**Caveats.** Only the probed expression is not run. The rest of the buffer is compiled and has the same exposure as C1-open-file-runs-code, so this belongs behind the same trust gate. The buffer repair step is a design, not tested. Values declared `mixed` with no useful initialiser stay mixed. First use of a heavy module adds about 12 ms.

**Verifier checked.** members_at.pike, pos.pike, big.pike and ty.pike re-run: same types and members, 'side effect ran: 0'. Times 115-204 us on a loaded machine. The large file took 21-68 ms, and gave only the syntax error when broken elsewhere. worker.pike:243 has the file-scope wrapper.

**Verifier correction.** The probed expression is only typed, but the file is still compiled, so it needs the trust gate. First use of Stdio took 20 ms here, not 12.

### A DAP debugger works on stock Pike by source instrumentation, including step back

`C1-debugger-instrumented` · area: debugger · effort L · value high · moonshot · verifier: **confirmed**

**Gap.** Pike 8.0.1116 has no breakpoint or step facility: `Debug` holds only Inspect, Subject, Tracer, Wrapper and memory helpers, `Debug.Debugger` is 'not present', and the driver options only offer trace and debug levels. The prototype parses each file with the repo's tree-sitter wasm, inserts a hook on the same line before every statement, and loads it through a replacement master, so files on disk do not change.

**Evidence.** `printf 'b prog.pike:12\nc\nlocals\nbt\np conf->port + 1\nset key="ZZZ"\nn\nlocals\nback\n...' | pike run.pike dbg app/prog.pike` in c1/p2. Output (trimmed): `** stopped at prog.pike:12 in lookup()   cache[key] = hit;` / `(dbg) locals` / `hit = "http://localhost:8080/a"  <string>` / `key = "a"  <string>` / `(dbg) bt` / `prog.pike:12 lookup` / `prog.pike:29 main` / `(dbg) p conf->port + 1` / `8081  <int>` / `(dbg) set key="ZZZ"` / `(dbg) n` / `** stopped at prog.pike:13 in lookup()   return hit;` / `key = "ZZZ"  <string>` / `(dbg) back` / `<< back at prog.pike:12 in lookup()`. Hot loop of 3M iterations, 15 interleaved runs: median 47.7 ms plain, 118.4 ms instrumented with no breakpoint inside, so about 2.5x. `pike robust.pike dbg corpus/files/*.pike`: 62 ok, 0 fail, 19 skipped because they do not compile as they are. Files: c1/p2/instrument.mjs (about 40 lines) and run.pike.

**Proposal.** Build a `pike-debug` DAP adapter from these pieces. Can do: line and conditional breakpoints, logpoints, step in/over/out, locals of the stopped frame, set variable, evaluate, call stack, data breakpoints by comparing locals between hooks, and break on exception by wrapping. Step back uses fork() at each stop. Cannot do: step into C functions or already compiled .o modules, attach to a process not started under it, or show locals of outer frames without keeping a shadow stack.

**Caveats.** The prototype never fires a breakpoint on a line with no statement (line 14, a closing brace, was silently ignored), so an adapter must move or refuse it. 'back' does not undo output, files or sockets, and fork keeps only the calling thread. Threads were not tested. The robust.pike check proves only that instrumented corpus files compile, not that they behave the same. Code in variable initialisers is not hooked. `Pike.LiveBacktraceFrame` exists on Pike's master branch (src/builtin.cmod) and may give a cleaner route there; untested.

**Verifier checked.** Re-ran the session: stop at :12, locals, bt, p gives 8081, set key, n, back to :12. robust.pike: 62 ok, 19 skipped. Slowdown under load: 60-81 ms plain, about 160 ms with a similar one-shot hook, so about 2.4x.

### Record runtime types during a run or test and show them as 'observed'

`C1-observed-types` · area: types · effort M · value medium · differentiator · verifier: **confirmed**

**Gap.** Code with `mixed` or `object` parameters, which Roxen modules have plenty of, has no static answer even from the compiler. The same hook can record what actually flows through.

**Evidence.** `pike run.pike types app/prog.pike` in c1/p2, where the source is `mixed lookup(mixed conf, mixed key)`. Output (trimmed): `"prog.pike:8:lookup.conf": ["object(.../app/prog()->Configuration)"]`, `"prog.pike:8:lookup.key": ["int","string"]`, `"prog.pike:9:lookup.hit": ["UNDEFINED","string"]`, `"prog.pike:13:lookup()": ["string"]`, `"prog.pike:27:main.argv": ["array(string)"]`. Hot loop median 121.8 ms against 47.7 ms plain, with recording stopped after 200 hits per line.

**Proposal.** Add a 'Record types' run or test command that writes a JSON profile keyed by file, function and variable, plus a content hash per function. Hover shows 'observed: int | string (12 calls, test run 3 min ago)' next to the declared type, never instead of it. Completion on an untyped receiver offers members of the observed classes, ranked below proven ones. Drop entries when the function's hash changes. Do C1-type-at-position first, because it answers many cases with no run at all. This one is for what stays mixed.

**Caveats.** Shown on one small program. Coverage is only as good as the run. Class names come out as program paths and need mapping back to source names; Program.defined gives file:line. Staleness handling is a design, not built.

**Verifier checked.** run.pike types re-run: lookup.key int|string, lookup() string, conf Configuration object. About 2.7x overhead against 2.55x reported.

**Verifier correction.** The final types JSON is per line and variable and is noisy; it needs merging per declaration.

### Line coverage with lcov output works on stock Pike; nothing is built in

`C1-coverage-lcov` · area: testing · effort M · value high · table-stakes · verifier: **confirmed**

**Gap.** This build has no coverage or profiling support. `get_profiling_info` is absent, so `Debug.Profiling` does not load, and `pike -p -e 0` prints nothing. Available primitives: `gauge`, `gethrvtime`, `Pike.count_memory`, and `pike -t2` call tracing.

**Evidence.** `pike -e 'write("%O\n", all_constants()->get_profiling_info);'` -> `0`. `Debug.Profiling` -> `Index 'Profiling' not present in module Debug`, and its source starts with `#require constant(get_profiling_info)`. Prototype: `LCOV=$PWD/lcov.info pike run.pike cov app2/test_calc.pike` in c1/p2 -> `ok test_div`, `ok test_grade`, then a file with `SF:.../calc.pike`, `DA:2,1`, `DA:3,0`, `DA:4,1`, `DA:7,1`, `DA:8,1`, `DA:9,0`, `DA:10,0`, `LF:7`, `LH:4`, `end_of_record`. Hot loop medians: 47.7 ms plain, 116.9 ms one-shot (hit or not hit). True hit counts: about 3300 ms, roughly 70x. `pike -t2 fib.pike` traces each call and return without source changes: fib(22) about 1.7 ms becomes about 53 ms.

**Proposal.** Ship a `pike-cov` runner with punit-tests that writes lcov.info. lcov is what common editor coverage gutters and CI services read, and the VS Code client can also feed it to the Testing API's coverage view. Use one-shot mode by default. It shares the instrumenter with the debugger and the type recorder, so build that as one module.

**Caveats.** I checked the lcov text by eye and did not load it into an editor or genhtml. The PUnit-style test was a hand-written script, not punit-tests itself. Line coverage only, not branch. The instrumenter runs on Node with tree-sitter; a pure Pike version would need a Pike parser.

**Verifier checked.** Re-ran: identical DA lines, LF:7, LH:4. get_profiling_info is 0. True hit counts took 4,672 ms against about 65-70 ms plain, about 70x.

### Hilfe works as an evaluation service without a terminal, but needs fork for time limits

`C1-hilfe-backend` · area: repl · effort M · value medium · differentiator · verifier: **confirmed**

**Gap.** `Tools.Hilfe.Evaluator` can be driven with add_buffer(), a write hook and `history`. Values, types and errors can be read back. No limit is built in: an exception thrown from a SIGALRM handler is swallowed, and Thread->interrupt() stops `int n; while(1) n++;` but not the empty `while(1);`.

**Evidence.** `pike hilfe.pike` in c1/p5: `"x * 21;" => 42 <int(42..42)> 119 us`; `"x +;" ... Compiler Error: 4: syntax error, unexpected ';'`; `types ([ "s": "string", "x": "int" ])`; `warm p50 117 us p99 157 us`. Loading decl.pike: `fact(20);` => 2432902008176640000 and `P("abcd")->len();` => 4, but `K;` => `Undefined identifier K` although decl.pike ends with `constant K = 7;`. The same constant fed as its own chunk works (`(1) Result: 7`, k.pike). Limits with a fork per evaluation: `"while(1);" killed or died after 301 ms, session restored, x=105`; `"exit(3);" killed or died after 2 ms, session restored`; normal evaluation 1 to 2 ms. `limits.pike signal while` and `interrupt while`: timed out (rc=124). `interrupt n`: `caught "Interrupted.\n" after 302 ms`.

**Proposal.** Run a separate eval process, never the diagnostics worker. In order of worth: 1) 'send selection to REPL', table stakes and nearly free; 2) inline `// =>` comments that evaluate on request and write the value and type back, a good fit for pike-cookbook and AutoDoc examples; 3) a notebook or Jupyter kernel, which is feasible but mostly fun for a language this size. Split file loads into one declaration per chunk with tree-sitter to avoid the lost constant.

**Caveats.** In the fork design each accepted evaluation leaves one waiting parent process, so a long session needs collapsing or a cap. Forking also drops other threads and shares open sockets. Evaluation is full code execution and needs the trust gate. Hilfe's error line numbers are offset by its wrapper (always line 4 above).

**Verifier checked.** hilfe.pike, k.pike and limits.pike re-run: 42, fact(20), len 4, K undefined; fork limits at about 300 ms; signal and interrupt on while(1) time out (rc 124); interrupt n is caught at 303 ms.

**Verifier correction.** Pike's -q instruction limit does work for a whole process (see B-playground), so a fork is not the only cap for one-shot runs.

### 'Strict mode preview' lens: show what #pragma strict_types would report

`C1-strict-preview` · area: diagnostics · effort S · value medium · differentiator · verifier: **partly**

**Gap.** The worker already accepts a `strict` flag, but I found no setting or caller that turns it on, so users cannot see what strict types would cost in a file.

**Evidence.** `pike strict.pike FILES` in c1/p6 compiles with and without the pragma and counts new messages. Five corpus files: 0 new in four and 2 new in basic-nonstrict.pike; this says little, since 75 of 81 corpus files already use the pragma. Stdlib: 147 .pmod files that compile, 49182 lines, 76 files gain messages, 2351 new, 47.8 per 1000 lines: `852 argument may be of another type`, `404 Wrong return type`, `349 indexing/ranging mixed`, `299 assign mixed to typed variable`, `237 assign wider type to narrower variable`. Roxen: 22 of 86 files compile outside a Roxen environment, 8808 lines, 461 new, with the same leading class (285); roxenloader.pike alone gives 323. Compile time for roxenloader.pike (4235 lines): 23 ms plain, 26 ms strict. In the stdlib, 90 files use the pragma and 471 do not. Plumbing: server/src/features/pikeWorker.ts:226 `strict: options?.strict ?? false`, and worker.pike handle_diagnose.

**Proposal.** Add a code lens on the first line, 'strict_types: 13 new messages (preview)', which toggles them as hints and offers a code action to insert the pragma when the count is 0. Group by class, because 'argument may be of another type' dominates and is mostly fixed by better declarations at a few sources. Fix the line shift first (see defectsNoticed).

**Caveats.** Counts merge follow-up lines ('Expected', 'Got') by a hand-written classifier. The Roxen sample is only the files that compile on their own, so it is biased.

**Verifier checked.** Re-ran strict.pike over every installed .pmod: 297 files compile, 136,310 lines, 185 gain messages, 6,011 new, 44.1 per 1,000 lines. 'argument may be of another type' leads. 75 corpus files use the pragma; 90 stdlib files do.

**Verifier correction.** The stated totals (147 files, 2,351 messages) cover about half the library; the finder's file list is not recorded. The rate and ranking hold. I did not re-run the Roxen part. No setting or caller turns strict on, as claimed.

### Automated mixed-to-inferred-type codemod: not demonstrated at useful scale

`C1-mixed-codemod` · area: refactoring · effort S · value low · differentiator · verifier: **confirmed**

**Gap.** The compiler can supply the replacement type and check the result, but on real code few places qualify, and many answers are too weak to be worth writing.

**Evidence.** `pike codemod.pike` in c1/p6 looks for lines of the form `mixed x = EXPR;`. Corpus: 9 candidates, 3 'narrowed', 3 where the compiler says mixed, 1 zero, 2 rejected (for example `mixed anything = 42` -> `int(42..42)` breaks a later assignment). 60 stdlib modules: 9 candidates, 5 'narrowed', of which two were `void | mixed`, two `int | string` and one `mapping` (requests.pmod:561 `mixed f = process_fetch_attr(request);  => mapping`).

**Proposal.** Do not build a bulk codemod. Offer a single code action, 'Replace mixed with inferred type', on one declaration, using C1-type-at-position and re-checking by compiling before it is offered. Skip answers that are mixed, void | mixed, bare object or a single-value int range.

**Caveats.** The search was a line pattern, so parameters and fields were not covered. The prototype accepts a change when errors do not appear; it does not check that strict messages stay flat, although its header comment says so.

**Verifier checked.** codemod.pike on the corpus: 9 candidates, 3 narrowed, 3 mixed, 1 zero, 2 rejected. Identical.

**Verifier correction.** I did not re-run the 60 stdlib modules.

### Attach the editor to a running Pike or Roxen process for live values and thread backtraces

`C1-live-attach` · area: runtime · effort L · value medium · moonshot · verifier: **confirmed**

**Gap.** A stock Pike process can be inspected live if it opens a Hilfe port itself. I found no way in for a process that did not opt in. Roxen already ships one: protocols/prot_hilfe.pike, with an admin login and a 'Hilfe' permission, default port 2345. No editor integration that I found uses it.

**Evidence.** c1/p7/server.pike opens a localhost port with GenericAsyncHilfe in 3 lines. Client output: `app->stats;` -> `([ "requests": 30 ])`; `app->confs->name;` -> `({ "site-a", "site-b" })`; `foreach(Thread.all_threads(), object t) write(describe_backtrace(t->backtrace()));` -> `server.pike:4: app->deep("w1",0.05)`, `server.pike:3: app->worker("w1")` and the same for w2; `_memory_usage()->num_objects;` -> 117. With the main thread in a busy loop, a separate Pike.Backend thread still answered: `app->n;` -> 91392972, then 121044940 (server2.pike own). Roxen: /tank/projects/roxen-6.1/server/protocols/prot_hilfe.pike has `constant default_port = 2345;` and a check on `require_auth` and `user->auth( "Hilfe" )`.

**Proposal.** Add an 'Attach to running Pike' view with threads and backtraces that link to source, a watch list of expressions, and memory counts. Two transports: a small drop-in module for any Pike program (localhost only, random token, its own backend thread, the fixed input handling below), and Roxen's existing Hilfe protocol with the user's admin login. No other small-language toolchain I know of offers this against a live web server.

**Caveats.** The prototype port is unauthenticated code execution and must not ship like that. Roxen's protocol was read, not run; it is a telnet dialogue, so a client must log in and strip formatting. Values can change while being printed.

**Verifier checked.** server2.pike own: app->n answered 153485260, then 178226124, during a busy main thread. prot_hilfe.pike:15 has default_port 2345 and :395 checks require_auth and the Hilfe permission.

**Verifier correction.** The Roxen half cannot be tested here today: the repo's Roxen lab does not finish starting.

### Upstream bug: Tools.Hilfe.GenericAsyncHilfe re-runs every earlier command on each new line

`C1-asynchilfe-replay` · area: upstream-pike · effort S · value low · table-stakes · verifier: **confirmed**

**Gap.** read_callback appends to `inbuffer` and then evaluates every line in it, but never trims it. Any command with a side effect is repeated. This makes the stock class unsafe as an attach backend. It also logs an error on every disconnect.

**Evidence.** `pike server2.pike stock` with a client sending `app->n += 10;` three times: `(1) Result: 10`, then `(2) Result: 20 > (3) Result: 30`, then `(4) Result: 40 > (5) Result: 50 > (6) Result: 60`. With a small override (`fixed`): 10, 20, 30. Source: /usr/local/pike/8.0.1116/lib/modules/Tools.pmod/Hilfe.pmod:3022-3029 `inbuffer+=s; foreach(inbuffer/"\n",string s) { add_input_line(s); ...`. The same code is on master, lines 3018-3027 of https://raw.githubusercontent.com/pikelang/Pike/master/lib/modules/Tools.pmod/Hilfe.pmod. On disconnect: `Cannot access variables in destructed object. Hilfe.pmod:3037`.

**Proposal.** Report it upstream to pikelang/Pike with the override in c1/p7/server2.pike as the patch (keep the last partial line, evaluate the complete ones). Carry the override in our own attach module until it is fixed.

**Caveats.** Not reported yet; I did not search the upstream tracker for an existing report.

**Verifier checked.** stock: 10, then 20 and 30, then 40, 50, 60. fixed: 10, 20, 30. The Hilfe.pmod:3022 code is present locally and the same on master (3018-3022). An issue search in pikelang/Pike for AsyncHilfe gives 0.

### 'Expand macro' at the cursor using Pike's own preprocessor

`C1-expand-macro` · area: hover · effort S · value medium · differentiator · verifier: **confirmed**

**Gap.** Pike and Roxen code use heavy macros. cpp() in the worker can show the exact expansion, including nested macros and the right #if branch.

**Evidence.** `pike macro.pike` in c1/p8 puts a marker word either side of the call, runs cpp() on the buffer and cuts between the markers. Output: `line 9 MAX(1, MAX(2, 3)) => (( 1 ) > ( (( 2 ) > ( 3 ) ? ( 2 ) : ( 3 )) ) ? ( 1 ) : ( (( 2 ) > ( 3 ) ? ( 2 ) : ( 3 )) ))`; `line 11 LOG("z=%d", z) => werror("%s:%d " + sprintf( "z=%d", z ), "m.pike",  11 ) (42 us)`; `line 7 GETSET(int, width) => private int _width ; int get_width () { return _width ; } void set_width ( int v) { _width = v; } (33 us)`. The first call took 63 ms, most likely because it loaded Crypto for `#if constant(Crypto.AES)`.

**Proposal.** Add a worker method `expandMacro` that feeds a hover section and a 'Show expansion' command. GETSET-style macros also define symbols, so the same output could later tell the index about functions that only exist after expansion.

**Caveats.** It needs the trust gate (backlog item S1). The prototype replaces every match on the line. A call spread over several lines was not tested. Whether hover already shows a macro's definition was not checked.

**Verifier checked.** macro.pike re-run: same three expansions; 53 and 43 us, first call 104 ms.

**Verifier correction.** Hover already shows the macro's definition (my probe showed `#define HDR 5`), so this adds the expansion only.

### Compile-time type assertions: type tests for Pike with no runtime

`C1-type-assertions` · area: testing · effort S · value medium · differentiator · verifier: **confirmed**

**Gap.** I found no tool that pins the inferred type of an API, as twoslash and tsd do for TypeScript. `_Static_assert(sprintf("%O", typeof(EXPR)) == "TYPE", ...)` does it on stock Pike, and the failure lands on the right line.

**Evidence.** `pike typetest.pike` in c1/p8 compiles two assertions on `f("a")`, one expecting array(string) and one array(int). Output is exactly one line: `t.pike:4 Assertion failed: want array(int)`. The correct assertion on line 3 passed silently.

**Proposal.** Support a `// ^? type` comment in the editor that shows the compiler's type under the expression above it, reusing C1-type-at-position, and let pike-cookbook and AutoDoc examples check those comments in CI. It also gives this repo a compact way to write type tests whose expected values come from Pike.

**Caveats.** Compares the printed form of the type, which could change between Pike versions. The comment syntax is a proposal; only the assertion itself was run.

**Verifier checked.** typetest.pike printed exactly `t.pike:4 Assertion failed: want array(int)`.

### Defects noticed in passing

- server/src/features/navigationDocumentFeatures.ts:460 calls `ctx.worker.typeof_(docUri, varName)`, but the first parameter of typeof_ is the source text (server/src/features/pikeWorker.ts, `async typeof_(source: string, expression: string, ...)`), and line 451 passes `doc.uri`. The other callers (hoverHandler.ts:169, navigationCompletion.ts:89, navigationGoTo.ts:136) pass source. So this path compiles a URI string and could never answer, even after #233 is fixed. Read from the code, not run.
- server/pike/worker.pike handle_typeof puts `constant _typeof_result = typeof(expr)` at file scope, so locals and parameters are 'Undefined identifier' even if the stringp check of #233 is fixed. Evidence: c1/p3/ty.pike prints `a ... Undefined identifier a.`
- server/pike/worker.pike handle_typeof claims safety from a character whitelist and a list of dangerous names on `expr`, but the unchecked `source` compiled next to it can already run code (C1-open-file-runs-code). In the same loop, `if (danger == "sizeof") continue;` is dead code, because sizeof is not in the `dangerous` list.
- server/pike/worker.pike handle_diagnose prepends `#pragma strict_types\n` when strict is set, which moves every following line down by one, and I saw no correction in that function. It is latent, since `strict` defaults to false and I found no caller that sets it. Read from the code, not run.
- Upstream Pike: Tools.Hilfe.GenericAsyncHilfe replays all earlier input on each read (Hilfe.pmod:3022-3029 in 8.0.1116, same on master) and throws 'Cannot access variables in destructed object' at Hilfe.pmod:3037 on every disconnect seen in the test.
- Hilfe loses a declaration when a file is fed as one buffer: loading a function, a class and `constant K = 7;` together left K undefined (c1/p5/hilfe.pike), while the constant alone works (c1/p5/k.pike).

## C2. Static and platform probes

All nine probes were run against server/dist/server.mjs, built 2026-12-24 19:55 and newer than every file in server/src. Pike was 8.0.1116.

The most important result is a correctness defect in the released product, not a missing tool. I renamed every declaration in the corpus through the server and ran the programs again. 29 of the 234 renames that a runnable program exercises changed the program: 16 no longer compile, 10 fail at run time, and 3 print something different. The simplest case is one file: rename a class that another class inherits, and `inherit Base;` keeps the old name. Find References has the related gap. On a sample of 400 Roxen definitions, 336 of 1,992 uses (17%) that Go to Definition maps to a definition are missing from that definition's references.

What to do, in order:
1. Fix rename and references, and adopt the rename-then-run oracle as a public conformance suite. It is the boldest idea here and it already found real bugs.
2. Ship `pike-lsp check` with SARIF output. The prototype is 28 lines plus a 50-line client, and checks 87 files in 1.1 to 1.4 s.
3. Ship one-shot queries and an MCP server over the same index. A cold answer takes about 0.4 s.
4. Ship the API compatibility check for pmp. Pike's own `<=` on types does most of the work.
5. Ship a rule pack for ast-grep. The set-up already exists in tree-sitter-pike.
6. A SCIP index is proven and passes the official lint, but few people will use it.
7. Mutation testing works and is fast, but it is a nice-to-have.
8. A health report is useful only as a list of candidates until references are fixed.
9. A web extension without the compiler is medium to large work. A Pike WebAssembly build is a moonshot that I did not attempt.

Prototypes are in /tmp/claude-1000/-home-smuks-work-pike-language-server/b809e4f4-49ff-4082-a253-186b92f59c1b/scratchpad/c2/ in folders q1 to q9 and lib. An earlier attempt at this slice left other files at the top level of that folder. I used only its inverse.mjs and pike-scip.mjs, and ran both again myself.

Cleanup is not complete. A removal command containing `cache/*` and `dl` was refused by the safety check, so `dl` (38 MB, the scip CLI) is still there. The earlier attempt's `bin`, `ts` and `ajv` folders are also still there; `ajv` is needed by q2/pike-scip.mjs and inverse.mjs. The folder is about 97 MB in total. The repository is unchanged (`git status --short` prints nothing).

### Rename silently breaks working programs: 29 of 234 exercised renames in the corpus

`C2-rename-breaks-programs` · area: Q9 / LSP correctness · effort M · value high · table-stakes · verifier: **confirmed**

**Gap.** Renaming a declaration can leave uses behind, so a program that ran before no longer compiles or behaves differently. Two causes are confirmed. (1) A class name inside an `inherit X;` clause is never edited, even in the same file. (2) A qualified use such as `Shapes.count(...)` or `.Shapes.count(...)` in another file is never edited. A third, opposite error is also confirmed: renaming a module's own `capitalize` also rewrites the call to the standard library's `String.capitalize`. None of the open issues describes the inherit-clause or qualified-use case for rename; #272 covers references on a class only, and #244 a different over-rename.

**Evidence.** Minimal case, S=/tmp/claude-1000/-home-smuks-work-pike-language-server/b809e4f4-49ff-4082-a253-186b92f59c1b/scratchpad/c2, file $S/q9/min/a.pike:
  1 class Base { int f() { return 1; } }
  2 class Kid { inherit Base; }
  3 int main() { object k = Kid(); Base b = Base(); ...}
`pike a.pike` prints `1 1`. `cd $S && node q9/one.mjs q9/min a.pike 1 7` (rename Base) returns edits 1:7, 3:32, 3:41 and nothing on line 2.

Corpus: `node q9/one.mjs corpus/files class-create.pike 7 7` returns only `edit class-create.pike 7:7`, although line 20 is `inherit Base;`. After the edit Pike says `class-create.pike:20:Undefined identifier Base.`

Qualified use: `node q7/rename_proof.mjs Shapes.pmod 8 6` edits Shapes.pmod:8 and imp.pike:2 only. Then `pike -M. plain.pike` (which calls Shapes.count) says `Index 'count' not present in module Shapes.` The same happens for dot.pike (`.Shapes.count`).

Over-rename: `node q9/one.mjs corpus/files cross_pmod_dir.pmod/module.pmod 7 8` edits 7:8 and also 8:17, which is `return String.capitalize(s);`. Pike then says `Index 'zqRenamed' not present in module String.`

Cause of the inherit case: server/src/features/referenceCollector.ts:61-66 skips every name inside inherit_decl and import_decl. server/src/features/rename.ts:239-245 notes that the class's occurrences do not include the inherit clause, and refuses rename from the clause, but rename from the class still goes ahead.

Full run: `cd $S/q9 && node rename-oracle.mjs corpus/files` prints {"programsRunCleanBefore":45,"renamed":329,"refused":1,"sound":205,"broken":29,"notExercised":95,"pikeRuns":737,"seconds":45.6}. By result in bugs.json: 16 exit 1, 10 exit 10, 3 exit 0 with different output.

**Proposal.** Make class names in inherit clauses, and qualified Module.name uses, real references that point at the declaration they resolve to. Bind each candidate through the same resolver Go to Definition uses, which already gives the right answer. Until then, rename should refuse, with a message, when the class appears in an inherit clause that it will not edit. Pin each case with a regression test that runs Pike after the rename.

**Caveats.** 29 is the number of renames that changed behaviour, not 29 separate bugs; I confirmed the causes named above and did not triage the rest. The message printed in the `why` column of the tool is just the first stderr line and is sometimes a warning that was there before. Three cases differ only in output.

**Verifier checked.** a.pike: edits 1:7, 3:32, 3:41, none on `inherit Base`. Shapes.count: edits only Shapes.pmod and imp.pike. capitalize: also edits String.capitalize. Three full runs printed broken 38; 9 of those are `add breaks import-nested.pike`, which prints the clock. Without them: 29, split 16 exit 1, 10 exit 10, 3 output only.

**Verifier correction.** 29 is right. A tool run may print 38 because of the clock-printing program.

### Rename-then-run oracle: a public conformance suite where Pike itself judges the language server

`C2-rename-oracle` · area: Q9 / conformance · effort M · value high · differentiator · verifier: **confirmed**

**Gap.** The audit tools check positions and same-file completeness (invariant 7 in tools/lsp-audit/symbol-integrity-sweep.ts) but nothing checks that an edit made by the server keeps a program's meaning. That is why the rename defects above survived.

**Evidence.** $S/q9/rename-oracle.mjs, about 35 lines (S=/tmp/claude-1000/-home-smuks-work-pike-language-server/b809e4f4-49ff-4082-a253-186b92f59c1b/scratchpad/c2). It copies a workspace, runs each program twice to drop unstable ones, asks the server to rename each declaration to a fresh name, applies the edits, reruns every program that mentions the name, and compares exit status and output. Real output lines: `class-single-inherit.pike:7 Animal  breaks class-single-inherit.pike: class-single-inherit.pike:26:Undefined identifier Animal.` and `cross-lib-base.pike:8 Formatter  breaks cross-lib-consumer.pike: cross-lib-consumer.pike:19:Undefined identifier Formatter.` Total: 329 renames, 737 Pike runs, 45.6 s.

A second oracle needs no compiler: every use whose definition is D must appear in references(D). `node $S/inverse.mjs /tank/projects/roxen-6.1/server <index> 400` checked 1,992 uses and found 336 missing.

**Proposal.** Move both checks into tools/lsp-audit as sweeps. Start with a list of known failures that may only get shorter. Then add the other edits that must keep meaning: format, organize imports, extract variable, and every quick fix. Publish the numbers in the README. Later, feed it randomly generated programs.

**Caveats.** It sees only what a program run exercises: 95 of 329 renames touched no runnable program. Programs that print their own symbol names would give false alarms. I did not search for whether another language server runs this publicly, so the claim that nobody offers it is unverified.

**Verifier checked.** Ran it four times: 329 renames, 737 Pike runs, 35-41 s.

**Verifier correction.** The stability filter is weak: two runs within one second hide clock output, giving 9 false alarms in my runs. Space the baseline runs apart or exclude import-nested.pike before using it as a gate.

### Find References misses 17% of the uses that Go to Definition can resolve on Roxen

`C2-references-recall` · area: Q8 / LSP correctness · effort M · value high · table-stakes · verifier: **confirmed**

**Gap.** Definition and references disagree. From a use, Go to Definition finds the declaration. From that declaration, Find References does not list the use. The missing groups are member access through an arrow, qualified Module.member, and names that reach a file through Roxen's loader. On the corpus the only missing group is `A::member()` on an inherited class. Call hierarchy, unused-code reports and rename use the same data.

**Evidence.** S=/tmp/claude-1000/-home-smuks-work-pike-language-server/b809e4f4-49ff-4082-a253-186b92f59c1b/scratchpad/c2.

Two-file repro: $S/q7b/plain.pike calls `Shapes.count(...)`. `node q3/pike-query.mjs q7b definition plain.pike:1:37` answers Shapes.pmod:8:5. With all files open, `node q7/refs_all_open.mjs` prints references `[ 'Shapes.pmod:8:5', 'imp.pike:2:28' ]`; plain.pike and dot.pike are missing. incomingCalls lists only main@imp.pike.

Real code: `pike-query <roxen> definition modules/configuration/roxen_test.pike:210:15` answers base_server/roxen.pike:363. `pike-query <roxen> references base_server/roxen.pike:363:6` returns only the declaration itself, although roxen_test.pike uses it on lines 210, 592 and 617.

Scale: `node $S/pike-scip.mjs <root> <index>` then `node $S/inverse.mjs <root> <index> [max]`. Corpus: 223 definitions, 354 uses, 10 missing, 5 definitions affected, all `A::member` forms in the same file (class-multi-inherit.pike:18:22). Roxen 6.1, 400 sampled definitions: 1,992 uses, 336 missing, 76 definitions affected. By shape: 149 cross-file x->member, 124 cross-file bare name, 50 cross-file Module.member, 9 same-file bare name, 4 same-file x->member.

**Proposal.** Add the inverse check to the audit with a target of zero for Module.member first, since that is the everyday Pike idiom. Bind each candidate name through the definition resolver instead of walking only files with a recorded inherit or import edge.

**Caveats.** The check treats Go to Definition as correct. Where definition is wrong, a missing reference is not a bug, and I did not triage the 336. Some same-file hits, such as this_object() and `this`, are arguably not references. That a missing dependency edge is the cause of the qualified case is my inference, not verified. Related open issues: #250, #252, #272.

**Verifier checked.** plain.pike definition finds Shapes.pmod:8:5; references omit plain.pike and dot.pike. Corpus: 354 uses, 10 missing. Roxen: 1,992 uses, 312 missing, 76 definitions. roxen.pike:363 references return only the declaration.

**Verifier correction.** My Roxen run gives 312 (15.7%), not 336 (17%); cross-file bare names were 100, not 124. The other groups match exactly.

### No headless check mode: a `check` command with SARIF output works today in under 1.5 s

`C2-pike-check-ci` · area: Q1 / CI · effort S · value high · table-stakes · verifier: **confirmed**

**Gap.** The shipped binary only starts the server. There is no way to check a folder in CI or in a pre-commit hook, no exit status that means `errors found`, and no machine-readable report.

**Evidence.** bin/pike-language-server:43-46 lists the whole interface: --stdio, --version, --help. `node server/dist/server.mjs --help </dev/null` prints nothing and exits 0.

Prototype: `node q1/pike-check.mjs corpus/files --sarif corpus.sarif` (28 lines plus the 50-line lib/client.mjs, under /tmp/claude-1000/-home-smuks-work-pike-language-server/b809e4f4-49ff-4082-a253-186b92f59c1b/scratchpad/c2/). Output: `87 files, 280 diagnostics (57 errors, 188 warnings, 35 notes) in 47 files, 0 unanswered, 1.11s` (repeats 1.35, 1.16, 1.18). Exit 1. A clean folder gives 0 diagnostics and exit 0 in 0.35 s. Example line: `err-type-call.pike:23:13: error: Bad argument 1 to double_it.` Plain Pike agrees on the lines I compared: `pike -M. err-undef-fn.pike` reports lines 10, 13, 16 and 19.

The SARIF file passes the 2.1.0 schema from json.schemastore.org, and a control copy with level `fatal` fails it.

**Proposal.** Add `pike-language-server check [paths] --format=text|sarif|json --max-severity`, exit 0 clean, 1 errors, 2 tool failure. Run it in-process rather than over stdio. Ship a small GitHub Action and a pre-commit entry beside it. Fix the diagnostic codes first (see the separate finding), or every line becomes its own rule.

**Caveats.** I did not upload the SARIF file to GitHub, so the annotations themselves are unverified. Checking compiles the code, and compiling Pike can run code (research note what-stock-pike-8-0-can-do-for-language-tooling), so a CI job must not check untrusted pull requests with secrets present. Files that name Roxen's runtime get no compiler pass (diagnosticManager.ts). My rule names are derived from message text and some still contain a function name.

**Verifier checked.** Four runs: 87 files, 280 diagnostics, 1.04-1.08 s (1.9 s under heavy load). Clean folder gives 0. `node server.mjs --help` prints nothing, rc 0. The bin has no check command.

**Verifier correction.** S fits the prototype; with exit codes, severity, SARIF rules and tests it is closer to M.

### The code on every compiler diagnostic is the line number, not a rule

`C2-diagnostic-code-is-line-number` · area: Q1 / diagnostics · effort S · value high · table-stakes · verifier: **confirmed**

**Gap.** Diagnostics from Pike carry a code built from `P2` plus the line. The same warning has a different code on each line, and unrelated errors on one line share a code. Nobody can filter, suppress, document or group by it, and the code changes when a line is inserted above.

**Evidence.** server/src/features/diagnosticUtils.ts:155 and :221: code: pd.code ?? `P2${String(pd.line).padStart(4, "0")}`.

Output of the check prototype: `basic-collections.pike:10:3: warning: Unused local variable strs. [pike/P20010]` and `basic-collections.pike:11:3: warning: Unused local variable mixed_arr. [pike/P20011]`. On one line, `err-undef-fn.pike:10:3` gives P20010 to both `Undefined identifier undefined_function.` and `Calling a void expression.`

**Proposal.** Map known compiler messages to stable named codes such as `pike/undefined-identifier` and `pike/unused-local`, with one generic code for the rest. Add codeDescription links to a page per code. That page is also the base for suppression comments and for SARIF rules.

**Caveats.** The fallback applies when Pike's side supplies no code. In the corpus run every compiler diagnostic I looked at used it.

**Verifier checked.** diagnosticUtils.ts:155 and 221. Prototype output shows [pike/P20050] and [pike/P20056] for the same warning.

### One-shot queries and an MCP server give agents compiler-aware navigation in about 0.4 s cold

`C2-pike-query-mcp` · area: Q3 / agents and CLI · effort S · value high · differentiator · verifier: **confirmed**

**Gap.** The index can only be reached from an editor. The owner's agent tools answer different questions: pike-ai-kb's MCP server offers evaluate, check-syntax, describe-symbol, list-modules, list-methods, validate-example and signature, and pike-introspect describes installed modules. Neither lists a tool that takes a file, line and column in the user's own project and returns a definition, references or callers.

**Evidence.** READMEs of TheSmuks/pike-ai-kb and TheSmuks/pike-introspect read through `gh repo view` on 2026-12-24.

Prototype q3/pike-query.mjs (20 lines) in /tmp/claude-1000/-home-smuks-work-pike-language-server/b809e4f4-49ff-4082-a253-186b92f59c1b/scratchpad/c2/. `pike-query corpus/files references cross-lib-base.pike:30:10` prints [{cross-lib-base.pike,30,8},{cross-lib-consumer.pike,37,16}], with init 259 ms and query 109 ms. Hover on calc->add prints `int add(int a, int b)`. Seven cold definition runs with an empty cache took 392, 395, 395, 427, 449, 463 and 495 ms including shutdown. On Roxen (442 files), cold references took 727, 763 and 1,668 ms after an init of 247 to 388 ms.

MCP sketch q3/pike-mcp.mjs (18 lines) answered initialize, tools/list and two tools/call requests over stdio: `cross-lib-base.pike:30:8 cross-lib-consumer.pike:37:16`.

**Proposal.** Add `pike-language-server query <what> file:line:col --json` and `pike-language-server mcp`, both on the same in-process server. Offer definition, references, callers, symbols, workspace symbol search, hover and diagnostics. Accept a symbol name as well as a position, because agents rarely have a column. Link it from pike-ai-kb so the two are complementary.

**Caveats.** The answers inherit the reference gaps in C2-references-recall, and an agent will trust an incomplete list more than a person would. The sketch has no error handling, does not notice changed files, and was tested with a scripted client, not a real agent. Machine load varied during the timings.

**Verifier checked.** references query returned the two locations; cold definition 0.39-0.41 s over four runs. pike-mcp.mjs answered initialize, tools/list and two calls. The pike-ai-kb tools take no project position.

**Verifier correction.** Fix references first, or say in the answer that the list may be incomplete.

### pike-semver works because Pike can compare types: changed signatures are classified by the language itself

`C2-api-semver` · area: Q7 / packages · effort M · value high · differentiator · verifier: **confirmed**

**Gap.** Nothing tells a pmp author that a release breaks its callers. The outline from the language server cannot do it alone: documentSymbol gives only a name and a kind, with no signature, and lists private and protected members without marking them.

**Evidence.** Pike side: q7/api.pike (about 40 lines) in /tmp/claude-1000/-home-smuks-work-pike-language-server/b809e4f4-49ff-4082-a253-186b92f59c1b/scratchpad/c2/. `pike api.pike diff v1/Shapes.pmod v2/Shapes.pmod` prints, in 0.049 s and with exit 1:
  Box#grow BREAKING changed function(int : int) -> function(int, int : int)
  VERSION patch value "1.0" -> "2.0"
  area review changed function(float, float : float) -> function(float, float, void | float : float)
  count BREAKING removed function(array : int)
  label BREAKING changed function(string, void | int : string) -> function(int, void | int : string)
  volume minor added
The verdict on a change is Pike's own `new_type <= old_type`. Private and protected members are absent from the dump. The standard library's Array.pmod compared with itself reports 0 breaking in 0.063 s.

Language server side: `pike-query q7/v1 symbols Shapes.pmod` returns entries like {"name":"secret","kind":12,"line":9} with no signature or visibility; server/src/features/documentSymbol.ts passes `undefined` as detail at each DocumentSymbol.create call.

**Proposal.** Ship `pike api dump` and `pike api diff`, and have pmp run the diff against the last tag before publishing and suggest the version number. Then show it in the editor as `this change breaks N callers`, once references are complete. Separately, fill documentSymbol.detail with the signature; it is cheap and improves the outline in every editor.

**Caveats.** Pike's comparison is lenient about optional parameters: f(int) and g(int, int|void) are each `<=` the other, so adding and removing an optional parameter look the same. The tool marks these `review` instead of guessing. It loads the module, so initialisers run: trusted code only. A class is read through an heir with an empty create(). `pike -x extract_autodoc` was run on the module but its output was not compared. The caller count is not usable yet: it returned 0 for a function with a real qualified caller.

**Verifier checked.** api.pike diff re-run: the same six lines, exit 1. The documentSymbol probe returned entries without detail.

**Verifier correction.** Filling documentSymbol.detail is an independent S fix worth doing alone.

### A Pike rule pack on ast-grep: rules and rewrites run over the whole standard library in about 1 s

`C2-ast-grep-rules` · area: Q5 / linting and codemods · effort M · value high · differentiator · verifier: **confirmed**

**Gap.** tree-sitter-pike already ships an sgconfig.yml and one example rule, so the engine is connected. What is missing is the rule pack, packaging that does not require building a parser library, and instructions that still work: since ast-grep 0.50 custom parsers are ignored unless the command says `--custom-languages allow`, and the usage comment in tree-sitter-pike's sgconfig.yml and rules/example.yml does not say so. The most obvious pattern also fails silently: `sprintf($F, $A)` matches nothing.

**Evidence.** Docs read in full: https://raw.githubusercontent.com/ast-grep/ast-grep.github.io/main/website/advanced/custom-language.md (section `Changed in 0.50.0`).

Parser: `gcc -shared -fPIC -O1 -I src -o pike.so src/scanner.c src/parser.c` took 1.5 s and gave 672,792 bytes, from tree-sitter-pike f26afbad.

Run in /tmp/claude-1000/-home-smuks-work-pike-language-server/b809e4f4-49ff-4082-a253-186b92f59c1b/scratchpad/c2/q5: `bunx --package @ast-grep/cli@0.51.4 ast-grep scan -c sgconfig.yml --custom-languages allow demo.pike --report-style short` prints
  demo.pike:7:3: error[shell-injection]: A command built by string concatenation reaches a shell...
  demo.pike:3:3: warning[foreach-indices]: ...
The rewrite of `foreach (indices(m), string key)` to `foreach (m; string key;)` was applied and the program printed the same output before and after.

Over /usr/local/pike/8.0.1116/lib/modules: 1.13 s, 68 foreach-indices, 9 shell-injection, 1,030 sprintf calls. Real hits include Tools.pmod/Monger.pmod/MongerDeveloper.pike:342 `Process.system("tar xvf " + fn)`. The corpus files contain sprintf hits, for example class-create.pike:45:12.

The silent failure: `--debug-query=pattern` shows the bare pattern parses as macro_invocation. Wrapping it as `context: 'void f() { sprintf($$$A); }'` with `selector: postfix_expr` works.

**Proposal.** Publish `pike-rules`: 15 to 20 rules in three groups (Pike idioms, security, Roxen), each with a test file. Attach prebuilt parser libraries to tree-sitter-pike releases. Let `pike-lsp check` run the same rules so findings appear in the editor and in SARIF. Add rules for Roxen SQL built by concatenation and unescaped output.

**Caveats.** The rewrite was applied to a demo file, not a corpus file: three corpus files I scanned had no foreach-indices hit. The foreach rewrite is not safe everywhere. indices() takes a copy, so it matters when the loop deletes keys, and hits such as `indices(this_program)` and `indices(Tools.Shoot)` are not mappings. It should be offered, not applied in bulk, unless types are checked. pike-ast also has a small pattern matcher, but it is a separate engine.

**Verifier checked.** Scan re-run: demo hits reproduced; stdlib in 1.09 s with 66 foreach-indices, 9 shell-injection and 1,030 sprintf hits. Without --custom-languages it fails and ignores the parser. The ast-grep page says 'Changed in 0.50.0'.

**Verifier correction.** 66 rather than 68 foreach hits.

### A valid SCIP index can be produced from the server alone, with stable names for every symbol

`C2-scip-index` · area: Q2 / code navigation · effort M · value medium · differentiator · verifier: **confirmed**

**Gap.** SCIP's language list has no Pike entry and Sourcegraph's indexer table lists no Pike indexer, so precise navigation on Sourcegraph-style viewers is not available. The server offers no export and no moniker support.

**Evidence.** Read in full: scip.proto, docs/DESIGN.md and https://sourcegraph.com/docs/code-search/code-navigation/writing_an_indexer.md, which now serves the page `Set up precise Code Navigation`.

Prototype q2/pike-scip.mjs in /tmp/claude-1000/-home-smuks-work-pike-language-server/b809e4f4-49ff-4082-a253-186b92f59c1b/scratchpad/c2/: 87 files in 1.7 s, 2,026 name tokens, 1,858 occurrences, 453 definitions, a 113 KB file. `scip lint corpus.scip` (official CLI v0.10.0) exits 0 with no message. 514 global symbols, 514 distinct. Same-named members stay apart: `class-create/Base#create().`, `class-create/Middle#create().`, `class-create/Leaf#create().`. Two builds gave the same sha1. JSON proof for one file: q2/cross-lib-consumer.pike.json.

Standard library uses get their own package, `pike stdlib 8.0.1116`. 168 of 2,026 tokens had no definition: 137 of them are C builtins such as write (issue #228), then 18 methods, 12 variables, 1 function.

**Proposal.** Add `pike-language-server index --scip`. Name packages from the pmp manifest when there is one, otherwise from the git remote. Give builtins fixed names such as `predef/write().`. Publish one index of the standard library per Pike release so links cross repositories. The same data can feed a static code atlas site.

**Caveats.** Occurrences were built from Go to Definition on each token, not from Find References, because references are incomplete. It is not loaded into a Sourcegraph instance. `scip snapshot` produced no output in my run and I did not look into it. A second indexer over all 442 Roxen files took 185 s of wall time on a loaded machine, so a real one must run in-process. Few Pike users have a viewer that reads SCIP, so the audience is small.

**Verifier checked.** Re-ran q2/pike-scip.mjs: 1.55 s, file of about 121 KB; `scip lint` exit 0. The SCIP and Sourcegraph pages have no Pike.

**Verifier correction.** Low to medium value: few Pike users have a viewer for it.

### vscode.dev support without the compiler is feasible: medium for single files, large with cross-file navigation

`C2-web-extension` · area: Q4 / browser · effort L · value medium · differentiator · verifier: **confirmed**

**Gap.** The extension does not run on vscode.dev or github.dev. Its manifest has no browser entry and is limited to workspace hosts.

**Evidence.** extension.package.json:36 is `"extensionKind": ["workspace"]`, and a grep for `"browser"` in it finds nothing.

Node-only use, measured with esbuild metadata by q4/reach.mjs in /tmp/claude-1000/-home-smuks-work-pike-language-server/b809e4f4-49ff-4082-a253-186b92f59c1b/scratchpad/c2/: 206 modules in the server, 31 import a Node builtin directly (node:path in 19 modules, node:url 19, node:fs/promises 14, node:fs 11, node:child_process 3, node:crypto 3, node:os 2, no worker_threads). 69 of 163 feature modules reach no builtin at all, among them documentSymbol, semanticTokens, foldingRange, selectionRange, inlayHints and typeHierarchy. symbolTable is blocked only by parser.ts and util/uri.ts.

Parts that need replacing: real process spawns in pikeWorkerSpawn.ts:11 and pikeDetection.ts:10; file calls (existsSync 16, stat 14, readFile 9, readdir 9). 63 import lines use vscode-languageserver/node. The client uses node:path and node:fs (client/extension.ts:7-8) and vscode-languageclient/node (line 23). The parser already accepts WebAssembly bytes directly (server/src/parser.ts:47-57), and the standard library index is bundled JSON.

**Proposal.** Step 1, medium: a browser worker entry with highlighting, outline, folding, hover on the standard library and same-file navigation. It needs small replacements for path and uri helpers and one injected file reader. Step 2, large: cross-file navigation by routing file reads through the client, since the browser has no synchronous disk. The injected reader also removes file calls scattered over 25 or so modules, which helps testing.

**Caveats.** Nothing was run in a browser. The M and L sizes are my judgement from the import counts. The counts are text matches and include a few comments or local functions with the same name.

**Verifier checked.** extensionKind is ["workspace"] and there is no browser entry. reach.mjs re-run: 206 modules, 31 import a builtin directly, 69 of 163 feature modules reach none.

**Verifier correction.** Nothing has run in a browser. Low value at 31 installs.

### Pike compiled to WebAssembly: no build exists that I could find, and the main obstacles have switches

`C2-pike-wasm` · area: Q4 / playground · effort XL · value medium · moonshot · verifier: **confirmed**

**Gap.** There is no Pike playground that runs in the browser, and no way to get compiler diagnostics there. No WebAssembly build turned up.

**Evidence.** GitHub code search in pikelang/Pike: `emscripten` 0 hits, `webassembly` 0, `EMSCRIPTEN` 0, `wasm` 1 (a MIME type table); control `without-machine-code` 3 hits. A web search returned no Pike build. `which emcc` finds nothing on this machine.

Read in https://raw.githubusercontent.com/pikelang/Pike/8.0/src/configure.in (8,844 lines): `--without-dynamic-modules` at line 1264, `--without-threads` at 1380, computed goto off by default at 1508-1511, `--without-machine-code` at 1513-1515. An unknown processor already turns machine code off (lines 5851-5853). 58 lines mention run-time test programs or cross-compiling, which is where such a port usually hurts.

**Proposal.** Time-box one try: a build with no threads, no dynamic modules, no machine code and only the modules that compile_string and Stdio need. Aim for `compile_string` returning errors in Node before touching a browser. If it works, a playground, live code in the cookbook and diagnostics on vscode.dev all follow. Until then, a playground on a server is far cheaper.

**Caveats.** Not attempted. The obstacles are read from the configure script, not tested. Pike also builds parts of itself by running the Pike it has just built, which is a likely further problem that I did not check. GitHub code search covers only the default branch.

**Verifier checked.** Code search: emscripten 0, wasm 1 (MIME table). configure.in 8.0 has 8,844 lines; switches at 1264, 1380, 1508 and 1514.

**Verifier correction.** I did not recount the 58 cross-compile lines.

### Mutation testing is fast enough for every save: 36 ms per mutant, and far less inside one process

`C2-mutation-testing` · area: Q6 / testing · effort M · value medium · differentiator · verifier: **confirmed**

**Gap.** PUnit tells you that tests pass, not whether they would notice a bug. I found no mutation testing among the owner's listed tools.

**Evidence.** q6/mutate.mjs in /tmp/claude-1000/-home-smuks-work-pike-language-server/b809e4f4-49ff-4082-a253-186b92f59c1b/scratchpad/c2/ makes mutants from tree-sitter node swaps for a 30-line module with a plain-assert test. Output: {"mutants":26,"SURVIVED":9,"killed":17,"score":"65%","msMedian":36.4,"msMax":42.7,"msTotal":928}. None was invalid and none timed out. Survivors point at real holes in the test: `Cart.pike:16 SURVIVED >= -> > | if (amount >= 100) ...` (nothing tests exactly 100) and `Cart.pike:30 SURVIVED return value -> 0 | return -1;`.

`pike batch.pike`: compile plus test inside one process takes 0.174 ms per mutant over 200 runs.

**Proposal.** Add `punit mutate <module>`: use tree-sitter for the swaps and the language server's callers to pick which tests to run, fork once per mutant so an endless loop can be killed, and report survivors as SARIF. In the editor, show surviving mutants as hints on the line, for the file in view only.

**Caveats.** One small module and a very quick test, so real projects will be limited by the length of their tests. Some survivors cannot be killed: `score > 0` to `score >= 0` changes nothing because 0 returns earlier. The in-process time leaves out the fork that a safe version needs. The test was a plain script, not PUnit. For Roxen modules, which need a running server, I think a mutation score is not realistic.

**Verifier checked.** mutate.mjs: 26 mutants, 9 survived, 65%, median 30 ms. batch.pike 0.177-0.187 ms per mutant.

### Health report: the dependency graph is solid, dead code is only a list of candidates

`C2-codebase-health` · area: Q8 / whole-program analysis · effort M · value medium · differentiator · verifier: **confirmed**

**Gap.** No command answers `what is unused`, `what depends on this file` or `where are the cycles`, although the index holds most of it.

**Evidence.** q8/health.mjs in /tmp/claude-1000/-home-smuks-work-pike-language-server/b809e4f4-49ff-4082-a253-186b92f59c1b/scratchpad/c2/.

Corpus: 87 files in 1.1 s, 287 functions, 97 skipped as entry points, 85 with no reference, 33 import and inherit edges, 0 unresolved.

Roxen, all 442 files open:
  modules/tags: 739 functions, 247 with no reference, 32 whose name appears nowhere else in the tree, 383 edges, 0 unresolved, no cycle, 24.1 s.
  base_server: 1,652 functions, 586 with no reference, 75 whose name appears nowhere else, 94 edges, 32.1 s.

Cycle control: two files that inherit each other are reported as [["b.pike","a.pike"]].

Why the raw count is wrong: 205 of the 247 in modules/tags have names Roxen calls by convention (do_return alone accounts for most, then tag_*, container_*, simpletag_*, start, status, query_*). Of the 32 whose name appears nowhere else, only 8 are left after removing those. A proven false alarm is `base_server/roxen.pike:363 is_shutting_down`, which roxen_test.pike calls as `roxen.is_shutting_down()`.

**Proposal.** Ship the graph first: a `pike.showDependencies` view and `pike-lsp graph --format=dot|json`. Offer unused code only at the strictest level: no reference, name appears nowhere else, and not a known hook. Keep a list of Roxen hook names, and mark public functions of a module as `unused here`, since other packages may call them.

**Caveats.** 247 and 586 are upper bounds, because references miss 17% of sampled uses on Roxen. I checked two of the `nowhere else` names by grep (free_space, quick_host_to_ip) and found only declarations. The search covered .pike and .pmod files only, so names used from templates or RXML pages would look unused. The corpus's cross-circular pair contains no import or inherit, so it is not a cycle by this measure. Include edges are not counted.

**Verifier checked.** Corpus: 287 functions, 97 skipped, 85 unreferenced, 33 edges, 0 unresolved. Roxen modules/tags: 739, 247, 32, 383 edges, 0 unresolved, no cycle. The cycle control was reported.

**Verifier correction.** modules/tags took 44 s under load against 24 s reported. I did not re-run base_server.

### Defects noticed in passing

- Rename leaves the class name in `inherit X;` unchanged, so the program stops compiling, even within one file. Repro in /tmp/claude-1000/-home-smuks-work-pike-language-server/b809e4f4-49ff-4082-a253-186b92f59c1b/scratchpad/c2/q9/min/a.pike; cause at server/src/features/referenceCollector.ts:61-66; the comment at server/src/features/rename.ts:239-245 guards only the opposite direction. No open issue title or body I read covers it.
- Rename and Find References miss qualified uses in other files (`Shapes.count(...)`, `.Shapes.count(...)`), while Go to Definition resolves them. Repro: q7/refs_all_open.mjs and q7/rename_proof.mjs on q7b, same folder. After the rename Pike says `Index 'count' not present in module Shapes.`
- Rename of a module's own `capitalize` also rewrites the standard library call `String.capitalize(s)`: `node q9/one.mjs corpus/files cross_pmod_dir.pmod/module.pmod 7 8` returns edit 8:17. References lists the same wrong location.
- Find References misses `A::value()` for the inherited class A: corpus/files/class-multi-inherit.pike:18:22 and :19:33, reported by inverse.mjs (10 of 354 uses in the corpus, all of this form or nearby).
- The code on compiler diagnostics is `P2` plus the line number (server/src/features/diagnosticUtils.ts:155 and :221), so it names no rule.
- Find References and Rename disagree with each other: for `info` at corpus/files/class-create.pike:44, references lists lines 44 and 57 but rename edits only line 44, and the program then behaves differently. The same happens for `speak` in cross-inherit-simple-a.pike:19.
- documentSymbol never fills `detail` (server/src/features/documentSymbol.ts passes undefined at each create call), so outlines show no signatures and do not mark private or protected members.
- server/dist/server.mjs ignores --help: it prints nothing and exits 0 when stdin is closed. Only bin/pike-language-server handles --help.
- tree-sitter-pike's usage comments in sgconfig.yml and rules/example.yml omit `--custom-languages allow`, which ast-grep has required since 0.50, so the documented command ignores the Pike parser.
- docs/existing-tooling.md is stale, as the task already said; I did not use it.

## Verifier: same idea found by more than one slice

- C1-open-file-runs-code = A-code-execution-on-open (A-workspace-trust-limited is the VS Code half of the fix; C1-worker-sandbox and C1-handler-static-assert are further layers)
- A-diagnostic-codes-are-lines = C2-diagnostic-code-is-line-number
- C2-pike-check-ci = B-check-cli (also the last step of A-pull-diagnostics)
- C1-type-at-position = A-typed-probe (use the C1 technique; it also fixes #233)
- A-debugger = B-instrumenting-debugger = C1-debugger-instrumented
- B-coverage = C1-coverage-lcov
- B-instrument-core = the shared engine under C1-debugger-instrumented, C1-coverage-lcov, C1-observed-types, B-inline-values and B-trace-record
- A-runtime-shapes = B-type-recorder = C1-observed-types (B-inline-values is the value version)
- A-test-explorer = B-test-explorer
- A-strict-types-lint = C1-strict-preview
- B-ast-grep-rules = C2-ast-grep-rules
- B-ctags-scip = C2-scip-index
- B-api-diff = C2-api-semver
- B-live-attach = C1-live-attach (C1-asynchilfe-replay is a prerequisite; B-heap-diff would be a command in it)
- A-open-vsx = B-open-vsx
- A-rxml = B-rxml
- A-zed-second-server then B-zed-submit (same project, in this order)
- A-highlighting-registries = B-registries-treesitter + B-linguist-grammar
- A-editor-registries overlaps B-registries-treesitter (Helix) and B-awesome-and-forum (LSP list, lspconfig)
- A-c-symbol-source = B-cmod-tools phase 1 (both solve #228); A-mmod-cmod = B-cmod-tools phase 2
- B-wasm-pike = C2-pike-wasm
- B-agent-lsp overlaps C2-pike-query-mcp (plugin entry versus MCP and query command)
- B-notebooks overlaps C1-hilfe-backend
- A-verified-edits is the runtime form of C2-rename-oracle
- A-multi-version-check overlaps B-pvm-nine and B-setup-pike

## Verifier: what all four slices missed

- Roxen files get no compiler diagnostics at all, by design, not only their neighbours. server/src/features/diagnosticManager.ts:298 skips the compiler for every Roxen file. A Roxen developer would ask for this first. Bold version: compile through a handler that supplies Roxen's names from the shipped roxen-index.json, and drop only messages about unknown Roxen globals. Blocker to know: tools/roxen-lab/README.md says Roxen does not finish starting on Pike 8.0, and oracle.pike notes that stubbing names was tried and rejected because constant folding calls the stubs.
- Get column numbers out of the Pike compiler. compile_error(file, line, message) carries no column, which is the root of #230 and of every zero-width squiggle seen in my probes. The 9.0 CHANGES file mentions no such change. A small upstream patch would help every Pike editor. For 8.0, the C1 probe could narrow the position by testing sub-expressions.
- Semantic highlighting is off by default for Pike in VS Code: extension.package.json:102 sets editor.semanticHighlighting.enabled to false for [pike]. The server's token work, including mutable and builtin colours, is invisible to a new user unless they find the setting. CHANGELOG.md:630-658 shows this was deliberate, so it needs a decision, not a silent flip.
- Hover joins neighbouring functions. In `//! @deprecated / int oldfn() {...} / int main() {...}` with no blank line, hover on oldfn shows `int oldfn()` and `int main()` together. In another file a call to `old` showed `int add(int a, int b)` plus `"deprecated"void old()` and was marked Deprecated because of a doc comment on the next function. AutoDoc groups adjacent declarations, but hover should show only the one asked for.
- Issue tracker and docs disagree with reality. #257 (npm publish fails) is still open, while npm has 0.10.0, 0.10.1 and 0.10.2 with provenance. docs/known-limitations.md still lists #234, #235, #237, #238 and #268, all closed. #235's behaviour is still present in my probe, so it was closed with the gap remaining. A check that compares the file with issue states would catch this.
- The published pike-fmt command is broken: `npx pike-fmt` 0.1.10 fails with `import: command not found` because dist/cli.js has no `#!/usr/bin/env node` line. B-precommit mentions it in passing, but it is a one-line fix that affects every user and has no issue.
- Prior art and people nobody cited: mkrawczuk/pike-debug-adapter-playground (2019) has debug protocol types in Pike and a partial adapter. hww3, author of the Pike debugger branch, forked the owner's legacy pike-lsp and pushed to it on 2026-03-01. pikelang/tutorial was updated on 2026-10-13. Contact hww3 before building the debugger.
- A guided tour for newcomers. No finder proposed a teaching path beyond a playground or walkthrough. pikelang/tutorial is maintained Markdown. With C1's Hilfe evaluator and the `// ^?` type comments it could become an interactive tour in the editor, with every example checked by Pike in CI. A Gleam-style tour is what a newcomer would look for.
- No performance check in CI. tools/perf/session-probe.mjs exists, but grep for perf, bench or probe in .github/workflows finds nothing, so a latency or memory regression shows only when someone runs it by hand. A gopls or rust-analyzer maintainer would track CPU ms per release.

## Verifier: ranked top picks

1. C1-open-file-runs-code - Security, S to M: opening a file ran code with an empty diagnostics list. Add the trust option and declaration, correct the docs, and turn on private vulnerability reporting (A-supply-chain) the same day.
2. C2-rename-breaks-programs - The only finding where the server silently damages working code. Refuse first (S), then bind inherit clauses and qualified names (M).
3. C2-rename-oracle - 35 lines that found those bugs; as a gate it prevents the whole class, and Pike judging the server's edits is unusual. Fix the clock false alarms first.
4. A-completion-second-engine - Biggest everyday win: the right answer already exists in ExpressionTyper and completion does not use it.
5. C1-type-at-position - Strongest bold idea for its cost: exact compiler types for local expressions in about 0.1-0.2 ms. It closes #233 and feeds hover, inlay hints, extract-variable and type tests.
6. A-quickfix-dead with A-only-filter, A-codelens-no-ui and A-extract-breaks-code - Shipped features that do nothing or write broken code. Three are S, extract is M; together they repair trust in the advertised features.
7. C2-references-recall - 16% of sampled uses on Roxen are missing. Rename, call hierarchy, agents, SCIP and dead-code reports all depend on it.
8. A-roxen-silences-neighbours - S: one Roxen file turns off compiler errors for every folder below it, with no message.
9. C2-diagnostic-code-is-line-number then C2-pike-check-ci - Stable codes are S and unlock suppression, docs and SARIF; the check command then gives CI use in about a second.
10. B-instrument-core delivering B-coverage, then C1-debugger-instrumented - One engine, already proven on stock Pike, gives Pike its first coverage tool and its first debugger that needs no special build.
11. A-open-vsx, A-editor-registries and the pike-fmt shebang (B-precommit) - Cheap reach: 31 installs against 1,539 for a 2019 extension, and no editor registry lists the server.
12. C2-pike-query-mcp plus an lspServers entry in the existing pike-agent-skills plugin (B-agent-lsp) - The plugin entry is minutes of work, and queries answer in 0.4 s cold. Do the reference fix first, because agents trust incomplete lists.

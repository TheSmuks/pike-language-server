# Production Backlog

Started 2026-12-24. Source: [audit iteration 10](../audits/iteration-10.md),
121 findings, each checked by an adversarial verifier.

**Goal.** Every advertised feature works with real Pike and real clients, the
gaps a production language server would not have are closed, and the bold tools
that stock Pike 8.0 makes cheap are built.

This plan is the place to resume from. It says what is in, what is out and why,
and how each item is measured. An item is done when its number is reached and
the number was read by the named instrument, not when the code is merged.

## How to work an item

1. **Prove it with `pike`** before fixing (AGENTS.md, "Fixing a bug"). Expected
   strings in tests come from `pike`, never from memory.
2. **Build the instrument first** when it does not exist. An instrument is a
   test or sweep that prints the item's number. It lands with a list of known
   failures that may only get shorter.
3. **Write the failing test, fix, then revert the fix and watch it go red.**
   Say in the pull request that this was done.
4. **One pull request per backlog item, one concern per commit.** A stack or a
   set of related fixes is combined into one branch and lands as one pull
   request with one CI run; the pull requests it replaces are closed with a
   pointer. `CHANGELOG.md` gets a line for anything a user can see. The pull
   request body carries the closing references.
5. **Tick the item in Progress** with the date and the measured number, in the
   same pull request.
6. **One review per landing, blockers only, at most one fix round. The pull
   request merges on the reviewer's verdict at the head that lands, not on green
   checks:** after a fix round the same reviewer confirms the fixes on the final
   head. A blocker is: a user loses data or a correct program (a rename changes
   a program, a mistake `pike` reports is not shown), a crash or a hang, a
   security regression, or a release that would break. Everything else a
   reviewer or an agent notices goes into [Noticed, not
   done](#noticed-not-done), not into an issue and not into another round. Known
   wrong output is a bug, never a limit: a line on that list that describes one
   gets an issue with its reproduction when the list is triaged, unless an open
   issue covers it. If blockers remain after the fix round, the offending part
   is cut out and the rest lands.
7. **Issues are for user-visible defects with a reproduction that nothing open
   covers.** A landing closes more issues than it opens.
8. **Land before starting.** No new item while a finished one waits to be
   merged. Progress is two numbers that go down: open pull requests and open
   issues.
9. Work is delegated to Opus agents in worktrees, two at a time at most,
   reviews included. Agents commit and push after each step. Remove the
   worktree when its branch is merged.

The server targets stock standalone Pike. Do not design around pmp layouts.

## Known state

- Local Pike is 8.0.1116. Roxen 6.1 sources are at `/tank/projects/roxen-6.1`
  (read-only; an HDD, so no rescans in loops).
- Probe prototypes are on the maintainer's machine at
  `~/work/pike-audit-prototypes/` (`c1/` runtime probes, `c2/` static probes,
  `B/inst/` instrumentation, `fmt/` formatter harness, `audit-full.json` with
  every finding and verdict, `issues.json`). Each item below names the one it
  starts from. Delete a prototype folder when the item that uses it is merged.
- Baseline numbers below were measured on 2026-12-24 against 0.10.2.

## Order of work from 2026-12-26

On 2026-12-25 the owner asked to prioritize issues. All open issues were read
and ranked by harm to a user; this order replaces the order of the waves for
what is left. Within a class, the issue that more users meet comes first.

1. **Class 1**: a program or data lost, a crash, a hang, a security fault.
   Before any new feature.
2. **Class 2**: a wrong answer. Before the features, in batches by the code
   they share; one that shares its code with a feature lands with it.
3. **Class 3**: something missing or slow. With the feature that touches the
   same code, or after the features.
4. **Class 4**: internal (tests, docs, tooling). Rides along where a batch
   touches the file.

40 issues are open. Two were closed as fixed by #400, seen in the logs of a
VS Code test window with 14 restarts: #298 (0 "Server crashed") and #375 (0
"Client is not running"). #320 is fixed with this list.

### Class 1: a program lost, a crash, a hang (9 issues, 5 lines without one)

| Rank | Issue | What a user loses | Who meets it | Batch |
|---|---|---|---|---|
| 1 | #407 | A rename leaves a use out without a message; the program no longer compiles. | Anyone whose project folder is a symbolic link. 5 of 5 renames. | 1 |
| 2 | #394 | An accepted rename changes what the program does, in seven shapes; three of the first four give no error. | Nested classes, `extern`, macros, getters: ordinary Pike. | 1 |
| 3 | #372 | Find References and rename miss the uses in a file that named a path before it existed. | Clients that report no file events (Neovim on Linux without `dynamicRegistration`). With a "created" event it was right on 2026-12-25; try again first. | 1 |
| 4 | #377 | A rename leaves a member that other code finds by a string; the program does something else without an error. | Code that passes member names on as strings. | 1 |
| 5 | not filed | A rename of a method of the class behind `constant Alias = Second; inherit Alias;` is accepted and the program no longer compiles (Noticed, R1 to R3). | Rare. | 1 |
| 6 | #386 | A rename to a name such as `größe` is accepted in a file without `#charset`; Pike then rejects the file. | Rare, and Pike says so at once. | 1 |
| 7 | not filed | An unclosed `/*` before thousands of lines that hold `/*` blocks the server for more than 20 s (13 s at 8,000 lines). | Anyone who opens a comment at the top of a long file with block comments. | 2 |
| 8 | #349 | Unfinished text crashes the Pike compiler and the worker with it; after three crashes the file looks clean for 30 s. | Anyone, while typing: 14 of 2,194 fuzzer seeds. The cause is in Pike. Ours: do not compile a text again that has just crashed the worker, and show that the answer is missing. | 2 |
| 9 | not filed | `class A { inherit B; } class B { inherit A; }` with an unknown member overflows the stack: no diagnostics, and code actions answer with an internal error. | While typing an `inherit`. | 2 |
| 10 | not filed | A file with thousands of compiler messages overflows the worker's answer of 1 MB: every message is lost and the worker restarts (Noticed, G6). | Rare: one file of Pike's library with the pragma inserted. | 2 |
| 11 | #373 | A Pike process that ignores SIGTERM is never killed and outlives the server. | Rare: Pike ends on SIGTERM unless the compiled code handles it. One line. | 2 |
| 12 | #325 | `format.operatorSpacing` damages programs (`return 1` becomes `return1`). | Off by default. Fixed in pike-fmt; waits for the owner's release of pike-fmt 0.2.0. | owner |
| 13 | #309 | "Extract to variable" changes a program whose extracted call replaces its own receiver or target. | Rare, and offered on purpose (#277). | 5, first commit |
| 14 | from #403 | C3 (names that exist only at run time), C4 (a module folder linked in from outside the workspace), C5 (only the first ten doubtful places are named), once the file rename is on `main`. | Users of the file rename. | 1 |

Three search patterns with quadratic backtracking were found on 2026-12-25,
among them `HIDDEN_JOINT` in #403 and `OPEN_INDEX` in #406. That is why G18, a
gate over `server/src` that fails on such a pattern, is in batch 2 and not
with the features. Whether the comment of rank 7 is a fourth is not known.

### Class 2: a wrong answer (12 issues)

| Rank | Issue | The wrong answer | Who meets it | Batch |
|---|---|---|---|---|
| 1 | #265 | Completion of a plain name leaves out the names of an inherited file (`inherit "b";`), and offers the members of the wrong class after two imports. | Every program with an `inherit`. | 3 |
| 2 | #319 | The reference lens says "0 references" for a function that is used only from files that were never opened. | Every VS Code user in the default indexing mode. | 3 |
| 3 | #293 | Hover shows the neighbouring function with the one asked for, and marks it Deprecated because of the next function's comment. | Documented code without blank lines between functions. | 3 |
| 4 | #324 | Names bind to an import or a class in an `#if` branch that is not compiled. | Roxen and Pike's library, which are full of `#if`. Large: a mark on declarations and a new cache format. | 4 |
| 5 | #359 | A file saved as ISO-8859-1 gets warnings that Pike does not give. | Roxen, whose sources are Latin-1; 10 false warnings in Pike's `Array.pmod`. | 6 |
| 6 | #350 | A type error below a Roxen-provided name is not reported. The note on the line says so. | Roxen helper files. | 6 |
| 7 | #316 | Find References on a function that Roxen registers under another name leaves out those uses: 464 on 8 declarations. | Roxen. | 7, with G14 |
| 8 | #328 | Compiler messages stay on screen after `diagnosticMode` is switched to `off`, also after the error is corrected. | Whoever switches the mode in a running session. | 6 |
| 9 | #310 | Go to Definition opens a `private` member through `->`, which Pike does not reach. | 4 places in Roxen 6.1. | 4 |
| 10 | #308 | "Extract to variable" adds a warning under `#pragma strict_types`: 342 of 1,255 offered edits on the corpus. | Strict-types code. | 5, with G12 |
| 11 | #347 | An importer is reported with errors for names the imported file has, 2 of 8 rounds under load. A test today; not known whether a user can meet it. | Find out first. | 6 |
| 12 | #271 | `inherit Dir;` gives the names of `module.pmod`, which Pike rejects. | Only programs that do not compile. | 4 |

### Class 3: missing or slow (14 issues)

| Rank | Issue | What is missing | Batch |
|---|---|---|---|
| 1 | #307 | Every move of the selection costs 140 to 440 ms in a 5,700-line file: two code actions build the symbol table again. Small. | 3 |
| 2 | #313 | Members of a receiver without a declared type. #406 answers three of its four shapes; Go to Definition on array arithmetic is left. | 3 |
| 3 | #315 | Member completion takes about 780 ms in a 10,000-line file with unbalanced braces. | 3 |
| 4 | #384 | Hover and completion that ask the compiler cost twice the CPU. Several probes in one compile would share it. | 7, with B6 |
| 5 | #246 | The first workspace symbol or outgoing calls request indexes the whole workspace: 9.4 s on Roxen on 2026-12-25. Other requests are answered meanwhile, 433 ms at the worst of 34, so it is slow and not a hang. | 8, with B3 |
| 6 | #342 | Completion waits 5 s when `Sql.pgsql_util.proxy` hangs the worker, and again on each request. Not reproduced on 2026-12-25 in 2 of 2 tries at line 217 (65 ms, 73 items); it depends on the worker. | 2 |
| 7 | #229 | A module that exists in two module directories resolves to the first one only. Roxen's `local/etc/modules`. | 4 |
| 8 | #253 | A `#define` inside a function body is not found outside that block: 26 clicks in Roxen. | 4 |
| 9 | #264 | Members through an inherited constant have no answer: 31 of 1,499 clicks. | 4 |
| 10 | #269 | A macro in an import or inherit path is not expanded. Large. | 4 |
| 11 | #378 | Rename offers doubtful places for confirmation instead of refusing: 150 of 226 refused renames in the Roxen sample. A feature. | 7 |
| 12 | #339 | Inferred types of `mixed` variables as inlay hints. A feature; needs several probes in one compile, as #384 does. | 7, with B6 |
| 13 | #261 | A keystroke reparses the whole file, 130 ms at 14,000 lines. Needs a fix in tree-sitter-pike's grammar first. | tree-sitter-pike |
| 14 | #290 | `.mmod` is registered as a Pike extension. Waits for the owner; recommended: drop it. | owner |

### Class 4: internal (5 issues)

| Issue | What | Batch |
|---|---|---|
| #385 | Two performance tests fail when the machine is busy. | 10, with G17 |
| #380 | The test suite leaves about 190 Pike workers running until it ends. | 10, with G17 |
| #346 | Two tests write into `corpus/files` while the rename sweep copies it. | 10, with G17 |
| #241 | Navigation and completion requests skip the `beforeRequest` hook; no editor user meets it. | 8, with B3 |
| #320 | `tests/integration/README.md` described stubs. Fixed with this list. | done |

### The batches, in order

One branch, one pull request and one review per batch, commits of one concern
each, two authors at a time. A batch starts with the test that shows each
defect on `main`, and closes its issues in the pull request's body.

| Batch | Holds | Starts when |
|---|---|---|
| in flight | #403 (G8, file rename) and #406 (G11, flow typing), each in its fix round. | |
| 1 | **Rename keeps programs** (class 1): #407, #394, #372, #377, #386, the alias line, and C3 to C5 of #403. Each shape is fixed or refused with its reason, and is a fixture of the rename sweeps. | #403 is merged or closed: same code. |
| 2 | **Nothing hangs, nothing dies without a word** (class 1): G18, the unclosed comment, #349 on our side, the inherit circle, the 1 MB answer, #373, #342. | #406 is merged or closed. |
| 3 | **Completion and hover answer as Pike does** (class 2): #265, #319, #293, with #307, #313 and #315. | Batch 1 or 2 is merged. |
| 4 | **Names bind as Pike binds them** (class 2): #324, #310, #271, with #229, #253, #264 and #269. | Batch 1 is merged: it shares the binding with rename. |
| 5 | **Refactorings**: #309 first, then G12 with #308. | After 3. |
| 6 | **Diagnostics are Pike's** (class 2): #359, #350, #328, #347, and from "Noticed, not done": an open file that keeps an error after the module it names was fixed on disk, and a line that names `Roxen` and loses its other errors. | After 2: same worker and diagnostic code. |
| 7 | **Editor features**: G14 with #316, B6 with #384 and #339, #378. | After 4 and 5. |
| 8 | **Command line for agents and scripts**: B3, B7, B4, B5, with #246 and #241. | After 6. |
| 9 | **Tests in the editor**: G10, B1, B8. | |
| 10 | G17 with #385, #380 and #346. | |
| 11 | B2, the debugger, alone. | |

With the owner: the release of pike-fmt 0.2.0 (#325), `.mmod` (#290), and
whether the crashes of #349 are reported to Pike.

## Wave 0: broken or unsafe

These are advertised today and do not work, or they damage code. They come
first, in this order.

| Id | Item | Goal: today → target | Instrument | Issue |
|---|---|---|---|---|
| S1 | **Trust gate.** A server option starts no Pike worker; the VS Code extension declares limited Workspace Trust support with the path settings restricted; README and `SECURITY.md` say that compiler diagnostics execute workspace code. | Marker files created by opening the two proof files with trust off: 2 → 0. Worker processes started with trust off: 1 → 0. | New `tests/lsp/trustGate.test.ts`, proof files from `c1/p1/` | private |
| R1 | **Rename and reference instruments.** Add the rename-then-run sweep and the definition-to-references inverse sweep to `tools/lsp-audit`, each with a known-failures list. Space the baseline runs so clock output is not counted. | Sweeps in the repo: 0 → 2. False alarms from clock output: 9 → 0. | The sweeps themselves, from `c2/q9/` and `c2/inverse.mjs` | #282, #283 |
| R2 | **Rename keeps programs working.** Class names in `inherit` clauses and qualified `Module.name` uses are real references; a module's own name no longer matches a stdlib call; rename and references agree. | Corpus renames that change a program: 29 of 234 → 0. | R1 rename sweep | #282 |
| R3 | **References find what definition finds.** | Corpus uses missing: 10 of 354 → 0. Roxen sample: 312 of 1,992 → at most 40, each one classified. | R1 inverse sweep | #283, #272, #252 |
| C1 | **Quick fixes on real messages.** Patterns match what Pike prints; add did-you-mean for identifiers and module members, too few and too many arguments, `static` to `protected`. | Message families with a working fix: 1 → 6. Test messages written by hand: 5 files → 0. | New test that compiles with `pike` and requests code actions | #276 |
| C2 | **Hierarchical code action kinds.** | `only: ["refactor"]`, `["refactor.extract"]` and `["source"]` return the matching actions: 0 of 3 → 3 of 3. Actions returned for a kind they do not belong to: 2 → 0. | Test in `tests/lsp/codeAction.test.ts` | #278 |
| C3 | **Extract to variable is correct.** Tree-based; declines loop conditions and short-circuit operands; uses the inferred type when G4 exists. | The four failing cases: 4 → 0. Offered edits that fail to compile with `pike` on the corpus sweep: measure → 0. | Test that applies each edit and compiles with `pike` | #277 |
| C4 | **The reference lens opens the peek view**, and other clients get a title-only lens unless they opt in. | Click opens references: no → yes, in a VS Code integration test. | `scripts/test-vscode.sh` | #279 |
| T1 | **Completion uses the same type engine as definition.** | Receivers where definition resolves `->name` and completion lacks it, on the corpus: measure → 0. The five probe receivers: 0 of 5 → 5 of 5. `mixed f = Stdio.File()` offers File members. | New parity sweep in `tools/lsp-audit` | #280 |
| D1 | **No file loses compiler diagnostics silently.** A plain Pike file beside a Roxen module is compiled; real Roxen files show "compiler checks off" in the status bar. | Plain file with a type error beside a Roxen module shows it: no → yes. Folders silenced by a marker in a parent folder: all → 0. | Test in `tests/lsp/` | #281 |
| H1 | **Docs and tracker match reality.** Fix the nine places; generate the capability table; fail CI when a pull request closes an issue of `known-limitations.md` and keeps its line; `server.mjs --help`; Pike 9 version message. | Stale statements: 9 → 0. Closed issues listed as limitations: 5 → 0. | New check in `scripts/`, run by `limitations-pull-request.yml` and `limitations-live.yml` | #295, #294, #289 |

### pike-fmt (its own repository)

| Id | Item | Goal: today → target | Instrument | Issue |
|---|---|---|---|---|
| F1 | **Formatting never changes a token.** A runtime guard returns the input when tokens would differ; default mode leaves strings alone. | String tokens changed on Roxen, default mode: 15 → 0. Files with any token change, both modes, 553 files: 5 and 332 → 0 and 0. | Property test on Pike's `lib/` in pike-fmt; `Parser.Pike.split` test here; harness in `fmt/` | pike-fmt#33, #38 |
| F2 | **Bytes survive.** One-to-one byte decoding; line endings kept. | Roxen files whose non-whitespace bytes change under `-w`: 241 → 0. CRLF files converted: all → 0. | Test on a Latin-1 and a CRLF fixture | pike-fmt#34, #36 |
| F3 | **The installed command starts.** | `pike-fmt --version` from a packed and installed tarball: fails → exit 0. | `tests/cli-packaging.test.ts` | pike-fmt#35 |
| F4 | **Alignment is kept.** Default mode changes only leading indentation and trailing whitespace; continuation lines keep their offset; `// pike-fmt: off` and `on`. | Roxen files rewritten by default mode: 421 of 463 → measure and report; `#define` lines changed: 652 → 0. | Harness in `fmt/` | pike-fmt#37 |
| F5 | **`--operator-spacing` is safe or gone.** Works on gaps between tokens only. | Roxen files with token changes: 312 → 0. Not idempotent: 37 → 0. If not reached, the option is removed here and in the server. | Same property test, operator mode | pike-fmt#30 |
| F6 | **Speed re-measured on a quiet machine.** | 14,296-line file in-process: 1.3–1.5 s under load → at most 500 ms, or the cause named. | Harness timing, three runs | — |
| F7 | **Release and adoption.** pike-fmt 0.2.0 on npm; the server depends on it and runs the token test in both modes. | Server depends on: 0.1.10 → 0.2.0. | `package.json`, server test | needs owner |

## Wave 1: what a production server has

| Id | Item | Goal: today → target | Instrument | Issue |
|---|---|---|---|---|
| G1 | **Stable diagnostic codes** named after the message family, with `codeDescription` links to one page per code. | The same message on two lines has one code: no → yes. Distinct codes on the corpus equal the number of message families. | Test over the diagnostic goldens | #284 |
| G2 | **Diagnostics quality.** Unused names keep the precise range and the Unnecessary tag; "private but not used" lands on the name; deprecated shows in outline, completion and diagnostics; follow-up compiler lines fold into one message with related information; rules can be switched off and suppressed with a comment; hover shows only the declaration asked for. | Zero-width unused warnings on the corpus: measure → 0. One mistake shown as several errors: measure → 0. | Tests in `tests/lsp/` | #286, #293 |
| G3 | **`pike-language-server check`**: the editor's diagnostics for a tree, as text, JSON or SARIF, exit 0, 1 or 2. Pre-commit entry and CI example. Refuses to run without `--trust`. | Command exists: no → yes. Corpus in at most 3 s. SARIF validates against the 2.1.0 schema. Same findings as the editor on the corpus: 100%. | New test; from `c2/q1/` | — |
| G4 | **Type at position.** The worker's `typeof` becomes `typeAt`, behind the trust gate, cached by content hash. Feeds hover, a completion fallback for untyped receivers and inferred-type hints. | Probe expressions typed: 0 of 9 → at least 7 of 9. #233 closed. | Test with expected types printed by `pike`; from `c1/p3/`, `c1/p8/` | #233 |
| G5 | **Editor commands and onboarding.** Restart server, clear cache and restart, show status, run file, send selection to Hilfe, copy report; status and cache clearing as `executeCommand`; `$pike` problem matcher and task type; three-step walkthrough; "Set path" and "How to install" buttons. | Commands: 3 → 9. A `pike` task error is clickable: no → yes. | VS Code integration test | — |
| G6 | **Strict types preview.** Setting `off`, `hint`, `warning`, with correct line numbers, and an action that inserts the pragma when the count is zero. | Line shift with strict on: 1 → 0. Setting exists. | Test comparing lines with and without the flag | #292 |
| G7 | **Protocol hygiene.** `workspaceFolders[0]` when `rootUri` is missing; a ClientFeatures record for snippets, markup kind and tags; `positionEncoding` announced; `documentSymbol.detail` filled; pushed diagnostics carry the version; headers watched on disk; one settings schema for start-up options, change notifications and configuration requests, with unknown keys logged. | Each of the seven: no → yes, one test each. | Tests in `tests/lsp/` | #291, #287, #288, #285 |
| G8 | **Renaming a file updates the lines that name it** (`inherit`, `import`, `#include`), for plain renames in one folder first. | Programs broken by a file rename on the corpus: measure → 0. | R1 sweep extended to files | — |
| G9 | **Pull diagnostics and "Check workspace".** | `textDocument/diagnostic` answered: no → yes. A broken subclass in an unopened file is reported after "Check workspace": no → yes. | Tests in `tests/lsp/` | — |
| G10 | **PUnit in the Test Explorer.** Discovery from the syntax tree, run and failure at the failing line. PUnit exits non-zero when nothing ran. | Tests of the sample project listed and run from the editor: 0 → all. | VS Code integration test | punit-tests#11 |
| G11 | **Flow typing in three bounded steps**: the last assignment that dominates the cursor, narrowing after `stringp` and friends, mapping keys the function already uses. | Parity sweep (T1) extended with these three shapes: measure → 0 missing. | T1 sweep | #313 |
| G12 | **Refactorings, each compiled before it is offered**: generate `create()`, implement inherited prototypes, fill a switch, inline variable, extract function, replace `mixed` with the inferred type. | Refactorings: 2 → 8. Offered edits that add a compiler error, on the corpus: 0. | C3's compile check, generalised | — |
| G13 | **Multi-root workspaces.** | Second folder on the module path and searched: no → yes. | Test with two roots | #291 |
| G14 | **Roxen string links.** `query("x")` to `defvar("x")`, and an RXML tag name to its `TagX` class: definition, references, completion. | Both links resolve on the Roxen 6.1 tree: 0 → sample of 50 each, 100%. | Sweep on Roxen | — |
| G15 | **Quality gates.** Seeded edit fuzzer against a fresh server; CPU and memory check from `tools/perf/session-probe.mjs` in CI; a job on Pike 8.0.1956; start the Windows binary in CI; checksums and build attestations on release files. | Each: absent → present and green. | The workflows | — |
| G16 | **Go to Definition on C-implemented symbols** opens a read-only page with the signature, the docs and the upstream source line. | Sample of 50 C symbols answered: 0 → 50. | Sweep | #228 |
| G17 | **Seeded scheduling in the edit fuzzer.** The clock, the timers and the replies of the Pike worker sit behind one seam; in the fuzzer the seed picks which of them comes first, and the fuzzer no longer waits for a quiet period. | A failure that depends on the order of events replays from its seed: stale Find References (seed 801130) measure → 10 of 10. Timer and clock calls in `server/src` outside the seam: 24 and 28 → 0. | `audit:edit-fuzz`, and a gate that counts the calls outside the seam | — |
| G18 | **No pattern or walk over a file's text is superlinear.** A check over `server/src` that fails on a regular expression with super-linear backtracking and names the fix, proved on the two that got through (`HIDDEN_JOINT` in `stringLiterals.ts` at 11b0b4e, `OPEN_INDEX` in `completion-keys.ts` at 882847f). Look first for an existing analyser: eslint-plugin-regexp's `no-super-linear-backtracking` and `no-super-linear-move`, `recheck`. | Patterns flagged in `server/src`: unknown → 0. | The new check; `tests/perf/requestGrowth.test.ts` for walks | — |

## Wave 2: bold

Each of these has a working prototype on stock Pike 8.0.1116.

| Id | Item | Goal | Starts from |
|---|---|---|---|
| B1 | **Instrumentation core and line coverage.** A rewriter that puts a probe before each statement on the same line, loaded through a master that overrides `master_read_file`; `--coverage=lcov.info` for PUnit; coverage in the VS Code test view. | Corpus files that still compile instrumented: 62 of 62. lcov accepted by `genhtml`. Slowdown on a hot loop reported. | `c1/p2/`, `c1/p4/`, `B/inst/` |
| B2 | **A debugger for stock Pike** (DAP): line and conditional breakpoints, step in, over and out, locals, set variable, evaluate, call stack, break on exception. | A VS Code session stops at a breakpoint in the sample project, shows locals and steps. Slowdown at most 3×. | `c1/p2/`; prior art `mkrawczuk/pike-debug-adapter-playground` |
| B3 | **The index for agents and scripts**: `pike-language-server query` (definition, references, callers, symbols, hover, diagnostics, by position or name, JSON) and `pike-language-server mcp`; an `lspServers` entry in pike-agent-skills. | Cold answer at most 1 s. Each tool answers on the corpus. | `c2/q3/` |
| B4 | **API compatibility check**: `api dump` and `api diff`, classifying a change as breaking with Pike's own type comparison. | The removed-function and changed-signature fixtures are both classified as breaking; optional-parameter changes are marked for review. | `c2/q7/`, `c2/api/` |
| B5 | **A Pike rule pack for ast-grep**: 15 to 20 tested rules (idioms, security, Roxen), run by `check`. | Rules with a test file each: 0 → 15. | `c2/q5/` |
| B6 | **Compiler views in the editor**: "expand macro" at the cursor with Pike's own preprocessor; `// ^?` comments that show the compiler's type and can be checked in CI. | Both work on the sample file; expected output printed by `pike`. | `c1/p8/` |
| B7 | **Search the library by type**, using Pike's own type rules, as an editor command and a `query` subcommand. | `array(string), string -> string` returns `Array`/`String` functions ranked exact-first. | `B/` |
| B8 | **Observed types.** Record runtime types during a test run with B1's probes and show them in hover as "observed", never as fact. | Hover on a `mixed` parameter of the sample project shows the observed classes with the run they came from. | `c1/p3/` |

## Not in this backlog

Left out on purpose. Each can be pulled in later.

- **Pike compiled to WebAssembly, notebooks, whole-run trace recording, compiler differential fuzzing.** Large, and mostly fun at the present audience size.
- **Compiling all public Pike code nightly.** Most of the benefit goes upstream, and it needs a sandbox first.
- **A documentation site for Pike and its packages.** Needs a hosting decision.
- **SCIP export, web extension, mutation testing, codebase health report.** They work as prototypes; value is low at 31 installs, and the health report needs R3 first.
- **Pike 9 grammar and a migration tool, `setup-pike`, prebuilt Pike binaries, a mise plugin.** Worth doing when 9.0 is close to stable; distributions ship 8.0 today.
- **RXML support.** A port of the older extension's code, medium to large. Ask Roxen users whether they still write RXML first.
- **Live attach to a running process.** The repository's Roxen lab does not finish starting, so the Roxen half cannot be tested here.
- **Compiling Roxen files through a handler that supplies Roxen's names.** It was tried once and rejected because constant folding calls the stubs; it needs a design first.
- **Column numbers from the Pike compiler.** An upstream change.
- **Linked editing, monikers, inline values, notebook sync.** No user-visible need in Pike today.

## Needs the owner

Asked once, when the rest is done. A recommendation is given for each.

- **Releases.** pike-fmt 0.2.0 on npm, then the server on npm and the Marketplace. Recommended: yes, as soon as Wave 0 is merged.
- **Open VSX.** The namespace and token need the owner's account. Recommended: yes; the publish step is ready to add.
- **Pull requests to other projects**: nvim-lspconfig, mason, Helix, nvim-treesitter, Linguist, the Zed registry (after zed-pike#9, and its contributor agreement), and the `Tools.Hilfe.GenericAsyncHilfe` replay bug to pikelang/Pike. Recommended: lspconfig and mason first.
- **`.mmod`** (#290). Recommended: drop it; upstream Pike has no such files.
- **Semantic highlighting is off by default for Pike** in VS Code, by an earlier decision. Recommended: keep until the token colours are reviewed.
- **Contact hww3** before the debugger ships; he wrote the debugger branch in Pike and forked the older extension.
- **Choices made in G7 (#392)**, each easy to turn around. Recommended: keep all six.
  - Three VS Code settings that did nothing were removed (`worker.heartbeatIntervalMs`, `worker.watchdogTimeoutMs`, `hibernation.idleThresholdMs`), instead of building what they describe.
  - A number out of range is moved into the range, and the mistake is reported once.
  - The debounce minimum in the VS Code settings is 1 ms instead of 100, which the server already accepted.
  - `trust` is read at the start only, from the top of `initializationOptions`; a wrong value means `syntaxOnly`, and a `trust` among the user's settings can restrict but never widen.
  - Positions are UTF-16 only, also for a client that offers UTF-8.
  - A changed path setting builds a new index at once instead of asking for a restart.
- Before the next server release, a release dry run (`gh workflow run release.yml --ref main`): #393 changed how every package is built (the indexes are files beside the bundle, ADR 0059), and `release.yml` itself did not change. Recommended: do it.
- The remote branch `improvements/quick-wins` has one commit from 2026-05-18 that `main` does not have ("quick-wins: 10 parser/cache/CI improvements"). Recommended: delete it, after a look at whether anything in it is still wanted.

## Progress

- [x] 2026-12-24 Audit iteration 10 recorded; 30 defects filed in five repositories; #257 closed as fixed; private vulnerability reporting switched on.
- [x] 2026-12-24 S1 trust gate ([ADR 0046](../decisions/0046-trust-gate-for-the-compiler.md)). With trust off, `tests/lsp/trustGate.test.ts`: marker files 2 → 0, Pike processes started 3 → 0 (two `--show-paths`, one worker). The same in a VS Code 1.151.1 window in Restricted Mode; after "Trust": 2 markers, 3 processes.
- [x] 2026-12-24 **R1.** Sweeps in the repository: 0 → 2 (`tools/lsp-audit/rename-run-sweep.ts`, `reference-inverse-sweep.ts`), both whole in the test gate: about 10 s and 2 s. False alarms from clock output: 9 → 0. First lists: 88 renames that change a program, 4 refused, 23 where rename and references differ, 25 uses that references miss.
- [x] 2026-12-24 **R2** ([ADR 0049](../decisions/0049-one-search-for-the-uses-of-a-name.md)). Corpus renames that change a program: 88 of 957 → 0, among them the audit's 29. Places where rename and references differ: 23 → 0. Refused: 4 → 101, of which 96 are names that Pike calls (`main`, `create`). On a sample of 400 Roxen declarations 313 can be renamed and 87 are refused, 64 of them because a receiver has no type.
- [x] 2026-12-25 **R2, after a review** that wrote 61 programs of its own and asked at all 2,166 names, in three states: every file open, one open without a cache, one open on the cache of an earlier session. Renames that change a program there: 78 (26 with a fresh cache, 52 more in a later session) → 0. The programs are fixtures now, and both sweeps ask in the three states, from uses too, and run what they can and compile the rest.
  - Fixtures, before → after the fixes, open / first / later: renames that change a program 36 / 36 / 90 of about 900 names → 0 / 0 / 0; refusals without a reason of the server's 104 → 0; places where rename, references or a state disagree 73 → 0; uses that definition resolves and references miss 5 / 5 / 26 to 31 → 0 / 0 / 0. All 261 renames are judged by running a program.
  - Corpus, 2,054 names: 2 / 2 / 3 → 0 / 0 / 0; without a reason 111 → 0. Of 836 renames 457 are judged by running, 282 by compiling, which sees less, and 97 not at all, because Pike rejects those files as they are.
  - After the blocker review of #391 (`header-in-class`, `inherit-label-from-below` and `member-of-another-parent` are fixtures now): fixtures 297 renames of 1,034 names, corpus 832 of 2,054 (456 judged by running, 280 by compiling, 96 not at all), 0 / 0 / 0 broken; references miss 0 of 461 and 0 of 818. A member that the declared class lacks is refused: 7 more refusals in the corpus, all for one file with deliberate type errors, and 3 more in 396 declarations of Roxen. The edit fuzzer's seed 24, ten at a time: 4 of 30 failed, 0 of 60 now; references list their places in one order.
  - Refusals the review called unnecessary: 7 → 0. On 367 declarations of Roxen outlines the renames that go through fell from 176 to 141: 18 are of members that a class finds by name (`indices(this)`), the rest names in strings.
  - References with all of Roxen open: 69 ms of CPU per query with the fixes → 19 to 21; before R2 14 to 18. `prepareRename`: 100 → 41 ms.
- [x] 2026-12-24 **R3.** Corpus uses that references miss: 25 of 819 → 0; the audit's 10 are the 4 `A::value()`, now found, and 6 `this`, which do not spell the name. The audit's Roxen sample: 312 of 1,992 → 7. Six are `this` or `this_object()`; the seventh was a wrong answer of Go to Definition, which now answers nothing. The repository's sweep over all of Roxen: 4 of 133,425 missing, all a `private` member reached with `->` ([#310](https://github.com/TheSmuks/pike-language-server/issues/310)). The audit's whole index, made by the old build, has 1,093 of 46,686 left: 468 `this`; 464 uses of names that Roxen registers under another spelling (`werror` for `roxen_perror`, [#316](https://github.com/TheSmuks/pike-language-server/issues/316)); 156 that Go to Definition no longer answers; one `this_object()` it now binds to a nearer class; and the same 4. CPU against the build before R2, over the same declarations: 12 % less in the default mode; with all files open see R2 after its review. An editing session costs the same.
- [x] 2026-12-25 **R3, after the same review.** Names at which highlight or the list on a declaration's own name differ from references, corpus and fixtures: 204 → 0 in each state (66 and 138 in the known lists, now empty). Uses that definition resolves and references miss: 0 / 0 / 0 (open / first / later), of 818 in the corpus and 398 in the fixtures. The answers of definition that R3 dropped on Roxen: 421 of 9,824 after `->`; typing a variable from its last assignment, its `@decl` and `object_program()` brings 17 back and adds 267 that were never there. Of a sample of 60 of the rest 50 were wrong, so there is no fallback.
- [x] 2026-12-25 **R2, a new name in use** ([#301](https://github.com/TheSmuks/pike-language-server/issues/301)). Renames to other names of the same programs that change what those do (`audit:rename-used`): fixtures, every pair, 1,175 of 2,922 → 0, and 0 of 464 with one file open, both without a cache and on the one of an earlier session (corpus: 0 of 250 each); corpus 571 of a sample of 3,000 → 0 of all 19,120. A name asked of an object of unknown type is refused since the last of these runs; with that, 0 of the 2,922 and 0 of the 3,000. Refused although Pike sees no change: 239 of 2,922 and 57 of 3,000. 1,223 of the corpus pairs are in files that Pike rejects as they are, so nothing judges them. On Roxen with every file open a rename to a name in use takes 54 ms of CPU, to an unused one 46.
- [x] 2026-12-24 C2 hierarchical code action kinds (#278). `tests/lsp/codeAction.test.ts`: `["refactor"]`, `["refactor.extract"]` and `["source"]` return the matching actions 1 of 3 → 3 of 3 through the server (the goal said 0 of 3, but `["refactor.extract"]` already worked); producers that answered for a kind they do not belong to 2 → 0.
- [x] 2026-12-24 C1 quick fixes on real messages (#276, [ADR 0048](../decisions/0048-quick-fixes-are-compiled-first.md)). `tests/lsp/quickFixes.test.ts`, every diagnostic raised by `pike` and every fix applied and compiled: message families with a working fix 1 → 7. `tests/tooling/compilerMessages.test.ts` now rejects invented messages: test files that had one 8 → 0 (the goal said 5; the check found three more).
- [x] 2026-12-24 C3 extract to variable is correct (#277). `tests/lsp/extractVariable.test.ts`: the four failing cases 4 → 0 (three now compile and behave the same, the `while` condition is declined). `tests/lsp/extractVariableSweep.test.ts`, every expression of `corpus/files` (3,767), each edit compiled and run by `pike`: edits that add a compiler error 137 of 1,595 → 0 of 1,255; programs whose output changes 10 of 1,220 → 0 of 1,058. Once over a sample of Pike's own library: 0 of 8,099. Not counted in the goal: 342 of the 1,255 add a warning under `#pragma strict_types` (#308).
- [x] 2026-12-24 T1 completion on the type engine of definition ([ADR 0047](../decisions/0047-completion-uses-the-definition-type-engine.md), #280). `completion-parity-sweep.ts`: accesses whose member definition finds and completion lacks, corpus 28 of 110 → 0; Roxen 6.1, 2,000 accesses with seed 280, 575 of 1,014 → 32 (in 30 the receiver has no known type, or a class that does not declare the name, and definition answers by the bare name, #312; one member is protected; one is code the sweep itself cuts apart). `tests/lsp/completionReceiverTypes.test.ts`: the five probe receivers 0 of 5 → 5 of 5; `mixed f = Stdio.File()` offers File members: no → yes.
- [x] 2026-12-25 C4 the reference lens opens the peek view (#279). A click on the lens in a VS Code 1.151.1 window: references peek opened no → yes, and it lists as many entries as the lens counts (2). The integration suite runs the lens's command and sees the peek's editor open and close. Over stdio (`tests/lsp/codeLensCommand.test.ts`): lenses that name a command the client did not announce 2 of 2 → 0 of 2. Neovim 0.10.4: "No executable codelens" without the option, the references in the quickfix list with it.
- [x] 2026-12-25 H1 docs and tracker match reality (#295, #294, #289). Stale statements of #295, each re-read against the code: 9 → 0 (two had been corrected by S1 and C1, one by C4, six here). Closed issues listed as limitations, read by the new `scripts/check-known-limitations.ts --live`: 5 at the audit, 4 before this change → 0. Of the four, one limitation was gone (`inherit "/master"`) and three remain, now filed as #323, #324 and #325. `--help` with stdin open: `server.mjs` printed nothing → usage, exit 0; the same in the npm package, the tarball and the standalone binary. Pike 9.0.16 called older than 8.0: yes → no (compared as a string; no Pike 9 was run). The capability table is generated: 7 → 27 rows. Neovim 0.10.4 ran the documented setup; the blocks for Neovim 0.11, Helix, Emacs, Kate and Sublime Text follow their manuals and were not run.
- [x] 2026-12-24 F1-F6 pike-fmt (pike-fmt#39-#47). Files with a token change: default 5 -> 0, operator mode 332 -> 0; string tokens changed 15 -> 0; not idempotent 37 -> 0; Roxen files corrupted by -w 241 -> 0; #define lines changed 652 -> 0; installed command starts; 14,296-line file 620-888 ms -> 156-285 ms. Default mode still rewrites 388 of 463 Roxen files, 162 of them only because tabs become spaces. F7 (release 0.2.0, server adoption) waits for the owner.
- [x] 2026-12-25 D1 no file loses compiler diagnostics silently (#281, [ADR 0050](../decisions/0050-roxen-neighbours-are-compiled.md)). `tests/lsp/roxenNeighbours.test.ts` compares the server with `pike`: seven files that are not Roxen code (beside and below a module, Roxen in a comment or a string, `inherit "module"` of the project's own program) show all that `pike` says, 0 of 7 → 7 of 7; a file with one Roxen name shows its other errors, 0 of 1 → 1 of 1; with mode `off` nothing is skipped. Files not compiled without a word: all → 0, in VS Code (status bar) and in any other client (`window/logMessage`, `window/showMessage`). The 149 files of Roxen 6.1 without a marker, opened as an installation: 0 messages → 0. Outside one: 519 messages from `pike` in 93 files, shown as 304 messages and 108 notes. Left: after its first error Pike checks less, and the note says so.
- [x] 2026-12-25 G4 type at position ([ADR 0051](../decisions/0051-type-at-a-position-by-compiling.md), #233). `tests/lsp/typeAt.test.ts`, expected types printed by `pike`: probe expressions typed 0 of 9 → 9 of 9. Hover shows the type of a vague variable's initialiser and of expressions that had no hover. Completion asks the compiler when the source gives no type: accesses in Pike's library with neither a definition nor a member to offer 437 → 418 of 1,500, close to what a compiler can tell. Parity with definition stays: corpus 0 misses, Roxen 32 of 1,014 → 32. CPU of the server and its Pike processes over 32 library files with 694 requests: 6,905 → 8,795 ms. Worker requests now wait in the queue, so an interactive one overtakes compiles. Inferred-type hints are #339: they need several probes in one compile.
- [x] 2026-12-25 Tooling fixes found on the way (#330, #331, #334, #335, #376): `bun test` runs only `tests/`; the Helix check and the health check end and say why; the CI guide describes the workflows that exist; CI runs on a pull request into any branch.
- [x] 2026-12-25 **Process changed** (see the Decision Log): 27 open pull requests and 76 open issues at the change. Landings from here on are one pull request per group.
- [x] 2026-12-25 Landing E: a client that sends only `workspaceFolders` has a workspace (G7, first of seven; `tests/lsp/workspaceRoot.test.ts`, seven sets of initialize parameters), and a checkout without `modules/Introspect.pmod` stops the test run with the command to run instead of five unexplained failures. Replaces #387 and #383.
- [x] 2026-12-25 G7 protocol hygiene, the other six of seven, each no → yes with a test over stdio that failed first ([ADR 0056](../decisions/0056-answers-fit-the-client.md), [0057](../decisions/0057-positions-are-utf-16.md), [0058](../decisions/0058-one-list-of-settings.md); #287, #288, #285, #251, #248, #247):
  - Client features: over 27 capabilities switched off one at a time (`tests/lsp/clientFeatures.test.ts`), answers that held something not announced 29 → 0. In Neovim 0.10.4, completions with a raw `${`: 247 of 406 → 0.
  - `positionEncoding`: absent → `utf-16` for four kinds of client.
  - `documentSymbol.detail`: absent → type, signature or value. The flat list for older clients has no such field in LSP.
  - Diagnostics: the version of the text is sent when the client asks for it. An answer about an older text shown on the newer one, `tests/lsp/diagnosticVersion.test.ts`: yes → no.
  - Headers on disk: 7 of 11 cases of `tests/lsp/filesChangedOnDisk.test.ts` failed → 0. Gap: Neovim on Linux watches files only when told to.
  - Settings that work, of 29 (`tests/lsp/settings.test.ts`): pushed 3 → 29, asked for 0 → 29, at the start 28 → 29. Three settings in the VS Code manifest that nothing used: 3 → 0. A wrong name or value is said once: no → yes.
  - Left for G13: a second workspace folder (#291), done below.
- [x] 2026-12-25 G15 quality gates. Seven gates absent → present, and each was seen failing on a planted or real defect:
  - Downloads in CI without a bounded retry, read by `scripts/check-fetch-retries.ts`: 28 → 0 (#332).
  - Edit fuzzer (`tools/edit-fuzz/`, #366): none → 24 fixed seeds in the test gate (23 s in CI, 0 false failures in 10 runs) and a long mode. Six long runs of 21 minutes, three on `corpus/files` (9,060 seeds) and three on 59 Roxen 6.1 files (1,636 seeds): 9 distinct defects; a short run on a busy machine found a tenth. Eight are fixed (#353, #354, #355, #360, #368, #371, #379, #382). Two come from Pike's compiler and stay listed with their issues (#348, #349). In the last run of each, with the fixes known then, no answer was wrong or late and the server never stopped.
  - CPU and memory check (`tools/perf/compare-builds.mjs`, #356): none → five alternating pairs of base and PR build. Ten runs of one unchanged build: ratios of CPU 0.990-1.024, retained heap 0.997-1.004, peak RSS 0.987-1.013, false failures 0. Limits 1.10, 1.05 and 1.08. A deliberate slowdown gave 2.27 and a deliberate leak 1.44, both red.
  - Pike versions the whole suite runs on in CI: 1 → 2, with 8.0.1956 (#333). Tests that failed there: 4 → 0.
  - Release binaries started in CI on their own system: 0 → 5 of 5, Windows among them (#343).
  - Release files with a checksum and a build attestation: none → all, shown in a dry run (#345). The first real release still has to show the attached `SHA256SUMS` and the publishing steps.
  - Tooling: `bun test` reads only `tests/` (#330), the Helix check and the health check end and report (#334, #335), and the CI guide describes the workflows that exist (#331). The test that failed in about 4 of 10 CI runs (#337) was a real defect of the server: found and fixed in #362, merged with #338.
- [x] 2026-12-25 G1 stable diagnostic codes (#284, [ADR 0052](../decisions/0052-diagnostic-codes-name-the-rule.md)). `tests/tooling/diagnosticCodes.test.ts` and `bun run audit:diagnostics`: the same message on two lines has one code, no → yes. Codes made of a line number on the corpus: 270 of 270 → 0 of 257. The audit, which switches every rule on, finds 267 diagnostics with 18 codes on the corpus and 1,434 with 16 codes in Pike's `lib/`: none made of a line number, none generic. Pages: 0 → 97, those of the 87 compiler codes with a program for which `pike` prints the message.
- [x] 2026-12-25 G2 diagnostics quality (#286, #230, [ADR 0053](../decisions/0053-one-mistake-is-one-diagnostic.md), [ADR 0054](../decisions/0054-settings-and-comments-switch-codes-off.md)). Replaces the stack #357, #361, #365, #367, #370, #374. Measured on `main` before (579e7af) and on the branch, same files, built servers over stdio:
  - Unused names with a zero-width range on the corpus: 171 of 171 → 0 of 171. Without the Unnecessary tag: 171 → 0.
  - Diagnostics published for the same lines of Pike, where each one less was a second entry for one mistake: corpus 239 → 229, Pike's `lib/` 98 → 71, 102 small programs with mistakes 429 → 234. A syntax error can still have several, because nothing proves that they are one mistake.
  - Lines Pike prints that no diagnostic shows: corpus 0 of 288 → 0, `lib/` 0 of 111 → 0, small programs 12 of 531 → 0 (0 of 573 with the three programs added in the review, for `#warning` lines in the words of the compiler, of which 6 were lost). The first version of the stack lost 6 and swallowed 45 of the 372 these programs printed then. With one code switched off, lines of another code that go with it: 0 of 1,287 by the setting, 0 of 911 by a comment. `bun run audit:diagnostics` and `tests/lsp/oneMistake.test.ts` print these.
  - Compiler messages with a zero-width range, unused names left out: corpus 51 of 68 → 0 of 58, `lib/` 80 of 98 → 0 of 71, small programs 291 of 422 → 0 of 227.
  - With Pike 8.0.1956, the newest stable release: 8 failing tests → 0. Compiler messages with a zero-width range: corpus 7 → 0, small programs 10 → 0, its `lib/` 0. Lines that no diagnostic shows: 0 of 288, 0 of 573 and 0 of 105; with one code switched off 0 of 1,249. It names no token in a syntax error, so ADR 0053 has a second rule for the place and the join.
  - Codes that a setting can switch off or give another severity: 0 → all 97. Codes that a comment can suppress: 0 → 93 (`tests/lsp/diagnosticRules.test.ts` applies both quick fixes to the example of every page and compiles the result with `pike`).
  - Deprecated declarations marked in outline, workspace symbols and completion: `lib/` 0 → 95, uses marked 0 → 38 (measured in #370, not again).
  - Finding the place of a message no longer blocks the server on lines with many messages: one index for each compile, and at most 250,000 nodes read, after which a message keeps Pike's place. Block time on `main`, before the fix round, and now: 100 strict types on a line 62, 1,326 and 63 ms; 500 on a line 1,064, 38,000 and 222 ms; 100 assignments 8, 4,039 and 18 ms; 100 deprecated uses 6, 1,517 and 21 ms. `tests/perf/analysisComplexity.test.ts` counts the nodes.
  - "Diagnostics are being updated…" stayed in place of the compiler's messages after two saves in a row: 5 of 5 sessions on `main` → 0 of 5, and after a save together with a changed setting, 5 of 5 before the fix round → 0 of 5. A document has one diagnosis at a time (`tests/lsp/diagnosticsOfTheLatestText.test.ts`).
  - Memory of a session on the corpus, `main` → branch: peak RSS 148 → 145 MB, heap after a collection 29.6 → 24.4 MB ([ADR 0059](../decisions/0059-indexes-beside-the-bundle.md)). It was 1.084 of `main` in CI before that.
  - The hover part of the item is not in here: hover still shows the neighbouring function (#293, tried).
- [x] 2026-12-25 Eight small defects, seven issues closed (#381, #341, #340, #352, #369, #321, #348), each reproduced on `main` with Pike 8.0.1116 and 8.0.1956 and pinned by a test that failed first. The server no longer exits when the worker dies with a request in the pipe. An unused local under `#pragma strict_types` has Pike's severity on all 64 corpus files that compile (164 variables, none too many, none missing). Of eight texts with a mistake, those that log an error of the server: 8 → 2, both about modules that the master loads (see "Noticed, not done"). #323 is done for hover; Go to Definition on operators is G16.
- [x] 2026-12-25 G6 strict types preview (#292, [ADR 0061](../decisions/0061-strict-types-preview.md)). The instrument is `bun run audit:diagnostics --strict-types-preview warning` (`tools/lsp-audit/strict-types-against-pike.ts`), with a `pike` process as the oracle that compiles the file with the pragma as its first line.
  - Line shift with strict on: 1 → 0, on the corpus and on 21 programs with `#charset`, `#pike`, `#!`, CRLF, headers and inherited files. With the pragma in front of the source, as before, 228 messages of the corpus stood in another place.
  - What only the pragma brings on the corpus: 208 of 208 lines shown, 0 invented, in 35 of 87 files, with Pike 8.0.1116 and 8.0.1956. Lines of the plain compile lost with the preview on: 0 of 288. Files whose other diagnostics change: 0 of 87.
  - Setting: 0 → 1 (`off`, `hint`, `warning`), applied without a restart. "Insert #pragma strict_types" is offered on the corpus exactly for the files that compile the same with it.
  - Cost with the preview off, against `main`: CPU 0.994, heap after a collection 1.004, peak RSS 0.986. With it on, the CPU Pike takes for compiling: 1.07 on the corpus, 1.86 without its pragmas, 2.02 on 48 library files; the server's own CPU 1.02.
  - On samples of Pike's library, 4,114 of 4,188 and 1,919 of 1,982 lines are the same as in a process of its own. In the lines looked at, Pike writes the same type in another way, depending on what it loaded before.
- [x] 2026-12-25 **G3** ([ADR 0060](../decisions/0060-check-is-the-server-without-an-editor.md), [guide](../check.md)). Packages with the command: 0 → 3 of the 3 that have a command line, and the server in the VSIX has it too; `scripts/check-distributions.sh` runs it once in each.
  - Corpus, 87 files, 267 diagnostics: 986 ms wall (median of 7, 946 to 1,053, load 4), 1,440 ms of CPU with Pike's. The native binary: 1,009 ms. Pike's own library, 561 files: 17.4 s, 339 MB.
  - The same diagnostics as an editor's session: 87 of 87 files, and in a tree with names that another file deprecates and severities of the user (`tests/lsp/checkParity.test.ts`). Also with the strict types preview of G6 on: the corpus, and 21 programs with `#charset`, `#pike`, `#!`, CRLF and headers. Five runs give the same bytes.
  - SARIF: 0 errors against the 2.1.0 schema of OASIS, for the corpus and for a tree with every kind of entry (`tests/lsp/checkFormats.test.ts`).
  - After the review, which found nine programs that `pike` refuses and `check` called clean, and a pipe that it read for ever: those that are the command's own are fixed (byte order mark, bytes outside the charset, the cap, two with Roxen names, `#require`, the pipe), each with a test that failed first; the others are in the list below and in the guide. `check` and `pike` agree on all 648 files of Pike's library and the corpus: 598 compile, 23 have errors, 27 have an unmet `#require`. What was not checked is one list in all three outputs. Wall time on the corpus, interleaved with the build before: 986 → 995 ms.
  - Status 2, never 0, for: Pike killed, `exit(0)` or a time limit while it compiles, the pause after three crashes, no Pike, Roxen code, SIGTERM, a reader that leaves. Without `--trust`: 0 Pike processes, 0 marker files (`tests/lsp/checkCommand.test.ts`).
- [x] 2026-12-25 **G13** a workspace of several folders (#291, [ADR 0062](../decisions/0062-the-workspace-is-a-list-of-folders.md)). The instrument is `tests/lsp/twoFolders.test.ts`: two folders in both orders, asked from each, with `pike -M ws -M ws2 -I … -P …` as the judge. On `main` (3c624ac) 13 of 49 cases pass → 49 of 49.
  - Names from the other folder, by `inherit`, `import`, `#include` and `Module.name`: definition, hover, completion and diagnostics fail in 2 of 4 combinations of order and program → 0. These are the ones where the name is in the folder that is second in the list.
  - Find References, rename, call hierarchy, reference lens and `workspace/symbol` miss the other folder in 4 of 4 → 0.
  - `workspace/didChangeWorkspaceFolders` (`tests/lsp/folderChanges.test.ts`, 12 cases): not announced → taken without a restart.
  - A client with one folder, only `rootUri`, or neither: one test per form in `tests/lsp/workspaceFolders.test.ts`, and the existing tests pass unchanged. One change on purpose: a relative path in `modulePaths` and the like starts at the folder. On `main` the compiler never found it.
  - Sweeps with a two-folder fixture that also runs: 0 renames that change a program. In a VS Code 1.151.1 window with two folders, definition across them: no → yes.
  - With one folder, against `main`: CPU 0.906 (five pairs, 0.91 to 1.03 each, on a busy machine: no slowdown, not a gain), heap after a collection 1.004, peak RSS 1.007.
  - After the review ([#399](https://github.com/TheSmuks/pike-language-server/pull/399)), for folders with files of the same name, a folder in another one and a folder that is a link: 18 of the 23 cases in `tests/lsp/sameNamesInFolders.test.ts` failed → 0, and two new fixtures for the sweeps had 12 renames that change a program → 0 (some are refused). A folder without a path no longer ends the start. With one folder, all 8,918 answers of a session on the corpus and on Roxen 6.1 are those of `main` (50fa52a); CPU 0.910, heap after a collection 1.004, peak RSS 1.000.
- [x] 2026-12-25 **G5** ([ADR 0063](../decisions/0063-commands-ask-the-server-and-start-pike-without-a-shell.md)).
  - Commands in the palette: 3 → 9. Each new one is run in a real VS Code, which then looks at what it left: a new process, an empty directory, a file the program wrote (`tests/integration/suite/commands.ts`). The integration suite: 14 → 30 tests, 30 s.
  - Error of a `pike` task clickable: no → yes. The matcher finds file, line and severity in 6 of 6 messages of Pike 8.0.1116 and of 8.0.1956, and takes none of the 5 other lines (`tests/tooling/problemMatcher.test.ts`).
  - `workspace/executeCommand`: 0 → 2, status and clear cache, against a real server (`tests/lsp/serverCommands.test.ts`). Run in Neovim 0.10.4 as the page about other editors says.
  - Restart when the server hangs (SIGSTOP): never → 4 s. The extension also took its own restarts for crashes; that is gone.
  - Selections over 1 kB, sent to Hilfe in one write: stopped in all → pass in all 32 combinations tried of length, chunk and start, on both versions.
  - Cost against `main`: CPU 1.016, heap after a collection 1.008, peak RSS 0.993.
- [x] 2026-12-25 **G9** ([ADR 0065](../decisions/0065-pull-for-open-files-push-for-the-rest.md)). `textDocument/diagnostic` answered: no → yes. A broken subclass in a file that is not open, reported after "Check workspace": no → yes, also when it is in another folder of the workspace, and gone when the base is right again (`tests/lsp/checkWorkspace.test.ts`).
  - Pulled and pushed diagnostics of the corpus: the same in 87 of 87 files. `bun run audit:diagnostics -- --pull`: 288 lines from `pike`, 0 lost.
  - The Problems list of a VS Code 1.151.1 with pull on: each problem once. With a server that pushes a file that is asked for, the test sees two. Neovim 0.10.4 lists the problems of a closed file with the example in the guide.
  - "Check workspace" against `check --trust`: the same diagnostics and the same list of what was not checked in 87 of 87 files of the corpus and 442 of 442 of Roxen 6.1.
  - Roxen 6.1: 12.8 s, 17.6 s of CPU and 380 MB at the peak in the process that checks, 23 MB for its Pike. The server's heap after a collection 59.7 → 61.3 MB, its RSS 335 → 336 MB. Hover meanwhile p95 10.1 ms, completion 16.8 ms; `main` without a check 8.8 to 10.5 and 14.2 to 16.7 ms (`tools/perf/check-workspace.mjs`). Corpus: 1.1 s.
  - After a fix (review of #401): of 23 ways in which a mistake comes from another file, 12 kept an outdated line after the fix → 0 (`tests/helpers/dependencyCases.ts`, each confirmed by `pike`). Two of the 12 go through a text file, which no client watches, and clear with the next change to a Pike file. Every save checks all listed files again. On Roxen that is 287 files, 10.0 s and 13.5 s of CPU at low priority, with hover p95 9.9 ms and completion 15.2 ms; in Pike's own library 246 files and 13.3 s; in the corpus 47 files and 1.2 s. After it the list still equals `check --trust` in 87 of 87 and 442 of 442 files.
  - Without trust: 0 Pike processes, 0 marker files, for a pull and for a check, which says that it saw the syntax only.
  - Cost against `main`: CPU 0.918, heap after a collection 1.008, peak RSS 1.000. `worker-wait.ts` the same to 2 ms, but for one maximum of 4 ms.
- [x] 2026-12-25 **G16** Go to Definition on what Pike implements in C (#228, #323, [ADR 0064](../decisions/0064-a-page-for-what-is-implemented-in-c.md)). The instrument is `bun tools/lsp-audit/c-symbols-sweep.ts --sources <clone at the release's tag>`: Pike chooses the symbols, those with no Pike source.
  - Sample of 50 answered: 0 → 50, with Pike 8.0.1116 and 8.0.1956. The page's signature is that of hover: 50 of 50. Hover on them had no answer, or another one than the symbol's, for some; it now has the same text as the page. The link opens a file that declares the name: 50 of 50 in the clones of both tags, 47 with the line, 3 with the file alone, and the page says so.
  - A larger sample of 700, on both versions: 691 answered, two of them with the Pike file that passes the C symbol on. The other nine are four names with a space in front (`" maptag"` of `Parser.HTML`), three operators of a module, `Image.X` and an undocumented variable.
  - The references of the corpus (`wrong-target-sweep.ts`, 1,075 clicks): no answer 169 → 21. The 148 that changed are all from nothing to a page, and none leads to another place than on `main`. In an editing session over the corpus (`session-probe.mjs --answers`), 88 definitions got a page and no other answer of any kind changed.
  - Names are looked up as Pike does: in a class that inherits `_Stdio.Fd`, a bare `write` is the file's, not the global one, in 4 of 4 shapes that `pike` confirms.
  - The table of #228: `null` on `_Stdio` and `Fd` → a page. Operators (#323): 0 → 24 of 24, bare and after `predef::`, on every column.
  - `trust: "syntaxOnly"`: answers from the index, 0 Pike processes. `audit:references` and `audit:rename`: the numbers of `main`.
  - Cost against `main`: CPU 1.053, heap after a collection 1.008, peak RSS 1.007 (CI, limits 1.10, 1.05 and 1.08). Three runs on a busy machine gave CPU 0.995, 1.055 and 0.839; an unchanged build stays within 0.990-1.024 in CI, so about 5 % is likely real.
- [x] 2026-12-25 **G11** flow typing in three bounded steps ([ADR 0067](../decisions/0067-flow-typing-in-three-bounded-steps.md)). It answers the first three points of #313; the issue stays open for the fourth, arithmetic on arrays, where only Go to Definition has no answer. The instrument is `bun tools/lsp-audit/flow-typing-sweep.ts`, new, beside the parity sweep of T1.
  - Accesses that the code before them says something about, with a missing or wrong answer: corpus 8 of 72 → 0; Roxen 6.1, a sample of 2,000, 1,364 of 1,691 → 2. The two are named in the ADR.
  - `tests/lsp/flowTyping.test.ts` and `mappingKeys.test.ts`, judged by both Pike versions: 61 of 153 cases pass on `main` → 153.
  - Wrong answers: in 7,500 accesses of Roxen the builds differ in 789 places. 156 types were read against the source, 633 lists with 4,987 keys were checked by a script of its own, and 157 places of Pike's library against the compiler. Six defects were found and fixed, 0 are left.
  - Completion that offers nothing, 2,000 accesses each: Roxen 775 → 317, Pike's library 555 → 271. Accesses with a miss: Roxen 9 → 9, library 56 → 50.
  - `audit:rename`, `audit:rename-used` and `audit:references`: the numbers of `main`. They do not read flow, and rename refuses where it refused.
  - 2026-12-25 **After a review that found two hangs `main` does not have** ([#406](https://github.com/TheSmuks/pike-language-server/pull/406)). One long word on a line: `OPEN_INDEX` tried each start of the word against the whole rest of the line. A long chain of `else if`, calls or operands: the parent of each bracket was looked for from the root of the file. Its cases, before → after (`main`), in ms: quote behind 40 KB of hex 3,891 → 5 (19); a chain of 20,000 names 2,805 → 10 (9); last arm of 800 `else if` 4,956 → 91 (17); 600 chained calls 2,981 → 31 (9). A second request waited as long, and now waits less than the first takes.
  - `tests/perf/requestGrowth.test.ts` pins the property: 18 shapes of code, each for completion, hover and definition. Twice the code may cost less than three times the CPU, measured over two doublings, and a second request is answered during the first. On 882847f 19 of its 55 cases fail, for both hangs among others, and found two more: long white space before `->`, 170 s in the standalone binary, and nested brackets, on `main` too.
  - The same review: 8 of 1,105 library members had lost their hover after a type check → 0. Ten had a worse signature than on `main` → 6, all methods in C for which `main` shows the global function of that name.
  - Cost against `main`: CPU 1.020, heap after a collection 1.012, peak RSS 1.000. `library-requests.mjs`, the fastest of six alternating runs of each request: p95 of completion 6.3 → 5.8 ms, of hover 10.7 → 11.0 ms. On Roxen: the parity sweep over 1,000 accesses, both builds side by side, p95 of completion 475 → 473 ms; `session-probe.mjs`, twelve alternating pairs, p95 of completion 281 → 265 ms, of hover 194 → 196 ms.
- [x] 2026-12-25 **G8** renaming a file updates the lines that name it ([ADR 0066](../decisions/0066-renaming-a-file-updates-the-lines-that-name-it.md), [guide](../other-editors.md#renaming-a-file)). The instrument is `bun run audit:file-rename`: every file renamed in its place, and `pike` run before and after.
  - Renames that break a program without a word: corpus 13 of 87 → 0, `tests/fixtures/rename` with the two-folder fixtures of #399 68 of 118 → 0, `tests/fixtures/file-rename` 18 of 29 → 0. Programs broken: 15, 90 and 27 → 0.
  - After the review of #403: 162 more programs, each one way to name a file or one new name in use (`audit:file-rename-programs`), 0 broken without a word on Pike 8.0.1116 and 8.0.1956. The first version broke 83 of the first 147. 50 are edited, 59 flagged, 45 declined, 8 untouched. The other 15 have the name in a string that is compiled: the round of fixes had lost the message for ten of them.
  - What cannot be decided no longer cancels the sure edits: a message names the places. Flagged and declined: corpus 0 and 2 of 87, the two fixture trees 6 and 7 of 118, 6 and 1 of 29. The two of the corpus are `module.pmod` files, which have the name of their folder.
  - On Roxen 6.1, 463 files to a new name: with a message 24 % → 58 %, with edits 53 → 111 renames. In 21 of 45 messages read by hand the first place names the file. So on Roxen about half of the messages are needless.
  - To names that the workspace has already (`--used`, samples): 1,713 renames, 243 on the corpus, 1,188 and 282 on the two fixture trees; 367 with edits, 55 of the others flagged, 585 declined, 0 broken. The first runs found a file renamed to `this.pike`, and the label below.
  - To names that Pike cannot read in a path (`de"fs.h`, `größe.h`): edits that broke the program → declined, with 6 tests that failed first.
  - Time to the answer: corpus 40 ms (median), 96 ms at most; Roxen 6.1 655 ms, 95 % within 1,018 ms, 5.8 s at most, soon after the start of a server without a cache. After 15 s the server declines, also in the middle of one long line. A file with 300 KB of white space after a string: no answer in 48 s, and none to any other request → 127 ms, the other request after 52 ms.
  - Rename and references: the numbers of `main`. In VS Code: 35 → 38 integration tests. `trust: "syntaxOnly"`: 0 Pike processes. Cost against `main`: CPU 0.988, heap after a collection 1.008, peak RSS 1.014.
  - Found on the way and fixed: a module that appears or goes stayed "Undefined identifier", or defined, in open files until a restart; and a bare `write` beside a `write.pike` was taken for the file; and `dog::` was taken for the program of `inherit "dog.pike"`, which Pike gives no such label.
  - The last replay of `--used` found one more kind that broke without a word, in neither set of programs: a new name that is the label of another inherit (`inherit A : cat; inherit "dog"; cat::f()`). 36 programs about labels cover it, of which 11 broke.
- [x] 2026-12-26 **Batch 2, nothing hangs, and G18** ([ADR 0069](../decisions/0069-a-text-that-costs-too-much-is-refused.md)). The instrument is `tests/perf/worstTexts.test.ts`: 25 worst texts, nine kinds of request about each, and a hover in another file behind each request. It counts the server's CPU, and 2.5 s is the limit.
  - Requests about a worst text behind which another file waits longer, or for ever: 107 of 225 → 0. The slowest wait is now 2.4 s, for a table of 200,000 numbers, and most are under 0.1 s.
  - Where the parser's time went: the lexer read each open comment and `#include <` to the end of the file, the grammar kept two readings of each comma between arguments, and tree-sitter's stack of 64 KB overflowed at 2,500 levels. The first two are fixed in [tree-sitter-pike#30](https://github.com/TheSmuks/tree-sitter-pike/pull/30), which needs a release and a new `tree-sitter-pike.wasm` here. Until then the limits of the ADR hold them.
  - States in which Pike or the parser failed and the file looked clean: 6 of 6 → 0 (a crash, the pause after three, a compile that gave up, a failed request, more than 1 MB of messages, a parser that died). `tests/lsp/compilerFails.test.ts` and `parserFails.test.ts`, 15 of 17 red on `main`. Two classes that inherit each other were fixed by 36fdc50 already: no error in seven shapes.
  - A statement with 2,000 chained calls, keystroke and completion: 2.1 s → 1.1 s; with 4,000: 9.9 s → 2.0 s, and the file is refused. With about 1,000 to 1,700 calls completion still parses a second time (1.3 s for 1,600, as before): tree-sitter-pike#30 is the cure.
  - A file of 700 imports of one module, Find References: 7.3 s → 0.8 s.
  - G18, `scripts/check-regexp-cost.ts` with `recheck`: patterns flagged in `server/src` 49 of 588 → 0 of 593. It also fails on a loop over `node.child(index)`, 16 → 0. `requestGrowth.test.ts` accepts a growth of 7 instead of 9 over two doublings: the largest measured is 5.5, and n^1.5 is 8.
  - #373 is done. #349 is done on our side and stays open for Pike's part. #342: completion no longer waits, and the hang stays, 12 of 12 fresh workers (see "Noticed, not done").
  - Cost against `main`: CPU 1.018, heap after a collection 1.008, peak RSS 0.993. `audit:rename` and `audit:references`: 0 broken, 0 missing.

## Surprises & Discoveries

- 2026-12-24 The verifier refuted none of 121 findings, but corrected ten and re-labelled many. Its corrections are in the audit record under each finding.
- 2026-12-24 #235 was closed while its behaviour remains; the remaining part is #280.
- 2026-12-24 The README already documents that Roxen helper files follow a Roxen file, so D1 is about saying so and limiting the reach, not about removing the rule.
- 2026-12-24 The rename sweep covers every declaration, not only those in the outline: 957 instead of 329. The audit's 29 broken renames are all in its list, key for key. The other 59 are 12 constructors and 44 `main` functions, which Pike calls by name, and 3 constructor parameters whose rename also rewrites `this.name`.
- 2026-12-24 Six of the audit's 10 missing corpus uses are `this`, `this_object()` or `this.name`: the prototype counted them, but they do not spell the class. The other four are the `A` in `A::value()`. The sweep here compares names, and sees the names in `inherit` clauses, which the prototype did not ask about: 25 uses.
- 2026-12-24 The audit's 29 broken renames by cause: 15 left the class name in an `inherit` clause; 10 left a call through a variable (`Leaf leaf; leaf->info()`), because only the first class of a file was considered; 3 renamed a function without its overrides, which Pike runs without a word and with other output; 1 rewrote `String.capitalize`. No qualified use is among them: the corpus has none that a rename exercises. `tests/lsp/renameKeepsPrograms.test.ts` has them.
- 2026-12-24 Some of what references missed was Go to Definition guessing. On `x->name` with an `x` of unknown type it opened a `name` the file happens to inherit: 299 of 12,153 member accesses in Roxen. In the first 70 read by hand about a quarter were right, by luck.
- 2026-12-25 The same guess had two more sources: a module file called like the member (`args->scale` opened `scale.pike`), and one called like the receiver (#312, #317). With all three gone, T1's sweep over 2,000 Roxen accesses finds 984 answers instead of 1,014, and completion lacks 3 of them instead of 32.
- 2026-12-24 182 of the last 194 missing Roxen uses were three names that Roxen's loader registers with `add_constant("name", …)`, where the declaration is the string itself.
- 2026-12-25 The corpus has no `add_constant()`, so the rename sweep did not see that 6 of 319 Roxen renames edited uses in other files and left the string they are looked up by. `report_debug` was 329 places in 40 files. The names Roxen's loader registers are now refused.
- 2026-12-25 The sweeps of R1 asked in one state, every file open. What a user has is one open file, and after the first day a cache. The index then holds the other files as stubs, and nothing that swept it asked for their names: two thirds of the broken renames showed only there.
- 2026-12-25 The corpus is one file per program, mostly. Headers, names in strings, classes nested in classes and `indices(this)` break renames in every real program, and it has none of them.
- 2026-12-25 The startup scan of `indexing.mode: full` replaced the unsaved text of a file opened while it ran by the text on disk. It showed as queries that rebuilt a table each.
- 2026-12-25 A path that leads nowhere stays unresolved for the session, also when the file is created ([#372](https://github.com/TheSmuks/pike-language-server/issues/372)).
- 2026-12-24 S1: a session that knows fewer module paths leaves an index cache that makes a later session miss references. `syntaxOnly` therefore writes none; the same after a changed `modulePaths` setting is a separate, older defect.
- 2026-12-24 C1: Pike finds an installed module without an import, so `Undefined identifier X.` never names one. The import fix is for members (`write_file`), and a misspelt module (`Sttdio`) gets "Did you mean".
- 2026-12-24 C1: Pike warns `Unused local variable` only for a variable that is never assigned. The old tests used `int unused = 42;`, which draws no warning.
- 2026-12-24 C1: compiling `static_assert(f(), "")` in a function calls `f`. Anything that compiles text the user did not write has to avoid files with one.
- 2026-12-24 C3: the corpus alone was not enough. Seven more kinds of wrong edit showed up only on Pike's own library, among them `Name|string x = …;`, which Pike reads as an expression inside a function, and `getenv`, whose first declaration has another type than the variant being called.
- 2026-12-24 C3: Pike evaluates a statement from left to right, so extracting also moves a call ahead of what stands to its left. The action declines when that could change a value.
- 2026-12-24 A CI download without retry failed a pull request with HTTP 503; add retries (G15).
- 2026-12-25 H1: three of the closed issues had been closed by a pull request that did not fix them. The check catches a closed issue, not a wrong closing; try the limitation before removing its line.
- 2026-12-25 H1: a check that reads the live state of issues fails branches that did nothing. So a pull request is checked against its own closing keywords only, and the live question is asked daily and on `main`.
- 2026-12-25 H1: tree-sitter-pike's parser has ABI 15. Neovim 0.10 rejects it ("ABI version mismatch", seen), and Helix 25.01.1 is built on tree-sitter 0.22.6, which reads up to 14 (read in its source, not run). The Helix guide said its highlighting steps were verified on that version.
- 2026-12-25 H1: `indexing.mode` `full` indexes at most 500 files (`fullScanFileLimit`), which no setting changes. Its description promised the entire workspace.
- 2026-12-25 D1: an undefined name draws more errors on its own line, and almost none on others: over the 149 Roxen files without a marker, 124 messages on the 88 lines, and 3 elsewhere. So the line can be taken out and the rest kept. What an undefined name does cost is the checks after it: Pike stops looking for type errors at the first error.
- 2026-12-25 G15: the flaky completion test was right. The server restarted its Pike process after 100 requests and threw away the answers still under way (#362, merged with #338).
- 2026-12-25 G15: unfinished text can crash the Pike compiler, or damage its heap (`class a h`, #349). The worker restarts, so a user sees diagnostics come late. An upstream report to Pike is the owner's call.
- 2026-12-25 G15: a server request may carry the same id as a request of the client. `tools/lsp-audit/lsp-stdio.mjs` took one for the other, which looked like a server that does not answer.
- 2026-12-25 G2: Pike's AutoDoc extractor joins `//!` documentation to its declaration also when a `// pike-lsp:` comment stands between them, so a suppression above a documented declaration is safe.
- 2026-12-25 G2: `w++` and `if (w)` on a deprecated variable draw no warning from Pike, and `@deprecated` in the documentation alone draws none at all. The server marks these uses itself, as hints.
- 2026-12-25 G6: one compile cannot answer for both modes. Under `#pike 7.8` the pragma turns warnings into errors, and after an error Pike drops the warnings that follow, so what it says without the pragma is not a part of what it says with it (ADR 0061).
- 2026-12-25 G6: the worker's answer has a limit of 1 MB, and one library file has 11,000 messages more under the pragma. The first version lost the real messages of that file with the preview.
- 2026-12-25 G9: VS Code and Neovim keep what they pull and what they are pushed in two lists, and show both. A server that starts to answer pulls and goes on pushing shows every problem twice.
- 2026-12-25 G9: the engine of `check` cannot run inside the server: the trust gate, the index cache switch and the unpacked Pike files belong to a process. A second process also gives its memory back.
- 2026-12-25 G8: Pike's master lists a module folder once. A module file created later is "undefined" for the process that listed it.
- 2026-12-25 G8: `inherit "x"` and `.X` in a header start at the header, not at the file that includes it, in both Pike versions. A file called `this.pike` on the module path breaks every program that says `this`.

## Decision Log

- 2026-12-24 **Defects are issues; features live here.** Issues exist for broken behaviour only, in the repository that owns it.
- 2026-12-24 **The compile-time execution finding is not a public issue**, as `SECURITY.md` asks. Its details are withheld from the audit record until S1 is released.
- 2026-12-24 **Type at position uses the compile-time probe from slice C1**, not the provoked type error from slice A. It returns the type value and the member list, and the verifier measured it as the stronger of the two.
- 2026-12-24 **pike-fmt's default mode stops collapsing interior whitespace** (F4). A formatter that rewrites 421 of 463 files of the largest Pike codebase and destroys its alignment will not be adopted there.
- 2026-12-24 pike-fmt default mode no longer joins `else` to `}` and no longer shortens runs of blank lines; it changes only leading indentation and trailing whitespace.
- 2026-12-25 Go to Definition gets no fallback to the only reachable class that declares a member. The rule set beforehand was 9 of 10 right; a hand-read sample gave 7 of 35 (ADR 0049).
- 2026-12-25 **Fewer, larger landings.** After a day, 27 pull requests and 76 issues were open: each item came back as a stack of three to six pull requests, drew a review with 16 to 24 findings and a fix round, and each agent filed four to six issues. The owner called it a loop. From now on: one pull request per item, one blocker-only review, one fix round at most, observations in "Noticed, not done", two agents at most. "How to work an item" says the same.
- 2026-12-25 The owner asked whether Lean or something like it can prove the server. Nothing proves existing TypeScript; Dafny and Quint were looked at and not taken; G17 is what was taken, and the wiring fix got a generated test. Evidence: research note `proving-or-model-checking-a-typescript-language-server-what`.
- 2026-12-25 Until #402, a fix round merged on the author's report and green checks (#393, #396, #399, #401). From #403 on the reviewer confirms the fix round at the final head; the fix rounds of #399 and #401 are confirmed afterwards on `main`.
- 2026-12-25 The owner asked for faster landings. From here the remaining items land in batches by dependency, one branch, one pull request and one review per batch, commits still one concern each so that a part with a blocker can be cut. This sets aside AGENTS.md rule 5 (one pull request per item) for this backlog only.
- 2026-12-25 A blocker is something that makes a user worse off than `main`: a program lost that `main` keeps, a crash, a hang, a security regression, a broken release. Wrong output that `main` has too is tracked with its reproduction and does not stop a landing.

## Noticed, not done

What reviews and agents saw and did not fix, one line each, with where the
evidence is. Nothing here blocks a landing. The list is triaged once, when the
waves are done: each line is fixed, filed as an issue, or dropped with a reason.

From R1 to R3 and #301 (rename and references):

- **Worth an issue.** Hover shows Roxen's bundled documentation by the member's bare name where the receiver's type is unknown: 189 of the 404 `->` accesses for which Go to Definition now answers nothing, for example `clear_memory_caches` at `base_server/configuration.pike:1532:17` and `roxen` at `base_server/cache.pike:718:26`.
- Find References takes 50 to 55 ms of CPU at p95 on Roxen, against 21 ms before; typing the receivers costs about 0.3 ms each (ADR 0049).
- 150 of the 226 refused renames in the Roxen sample are refused for a receiver of unknown type; #378 proposes a confirmation instead.
- 68 of the 664 refusals of a name in use in the corpus sample were needless: `this` names as locals, a member named like a class that its class inherits, names of macros that are never expanded (`bun run audit:rename-used`).
- The first rename to a common name in the default `openFiles` mode indexes every file that spells the new name; that time is not measured.
- Go to Definition on the type in `void f(Box Box)` changed with the fix in `localVisibility.ts` and has no test of its own; rename has one.
- **Filed as #394.** Seven shapes where an accepted rename still changes the program, on `main` after #391 (d0fb62f): a nested class whose name also exists outside, `extern` filled in by a sibling parent, a macro that reads different variables where it expands, a getter that calls the inherited getter, `#include` through a macro, a new name that an `import` inside a block provides, and a new name the program looks for in a string. Found by the review of #391 with 47 programs of its own; four more of its shapes (a member of another parent in one file, an inherit label used from below, a header in a function body, a label renamed to a class name) are refused or renamed correctly now.
- Renaming a method of the class behind `constant Alias = Second; inherit Alias;` is accepted and the program no longer compiles; #264 names only Go to Definition for that shape.
- Find References on `this->code` for a private member does not list the place it was asked at (`class Glass { private int code = 5; mixed raw() { return this->code; } }`).
- Go to Definition on the label in `inherit low::Part` leads to `Part`, not to the label.
- The first question of a fresh session took up to 5.9 s on a loaded machine; the median request took 5 ms.
- `tests/lsp/completion.test.ts` failed once in CI (#391, Pike 8.0.1956) with "Connection is closed" in the test after "cancelled request returns empty via $/cancelRequest", whose own server logs after its connection is closed. It passed on the rerun.

From G7 (#392):

- Idle hibernation never runs: `handleInitialized` does not get the hibernation manager (ADR 0033). Read in the code.
- The worker's heartbeat and watchdog are never started: nothing calls `startHeartbeat` (ADR 0032). Read in the code.
- Two tests are sensitive to load: idle eviction in `tests/lsp/sharedServer.test.ts` failed once at load 35 and passes alone; "compiles once while the name is typed" in `completionCompilerFallback` is timed too. `continuous typing: monotonic diagnostic count` in `tests/lsp/diagnostics-verification.test.ts` did the same at load 36. See also #385.
- The rename sweep test clashes with another test run in the same checkout (ENOENT when parts ran side by side); see #346.
- `pike/log`, `pike/errorCount` and `pike/resourceState` go to every client, not only to the VS Code extension.
- `scripts/check-adr-prefixes.sh` checks `decisions/`, not `docs/decisions/`, where the ADRs are.
- `indexing.maxFileSizeBytes` applies to the start-up scan only; on-demand searches ignore it on purpose.
- **Fixed in #393.** A document closed and reopened with the same version number could get the older compile's answer (`tests/lsp/diagnosticsOfTheLatestText.test.ts`).
- `restoreEmptyLiveEntries` seems to skip stale entries that have a table. Unverified.
- VS Code restarts the server on every settings change, although most settings now apply live.
- `diagnosticManager.ts` is at 484 lines after #393; the gate's limit is 500.
- The flat outline has no `detail` (LSP has no such field there); Neovim on Linux reports no file changes until `dynamicRegistration = true` is set (`docs/other-editors.md` says how); #285's other two proposals (watching included files with other extensions, no hover on a stale position) were not done.
- The message of commit 895b31a says no editor uses the 11 names; 3 of them were in use.
- The Pike 8.0.1956 CI job builds Pike from source in every run, and its module download failed once with truncated tarballs five times in a row (#390's first run).

From G1/G2 (`feat/land-diagnostics`):

- With an error in an included header and in an inherited file, "Compilation failed. (broken.h)" names the header, not the inherited file (`nameFailedFile` in `diagnosticUtils.ts`). Program: `#include "broken.h"` and `inherit "broken_lib.pike";`.
- With Pike 8.0.1956, an illegal character after an earlier syntax error in the file stays two entries, "Illegal character" and "syntax error". Nothing in its output proves that they are one. 8.0.1116 names the token, and there they are one.
- With Pike 8.0.1956, a second "syntax error" on one line stands on the same token as the first.
- With Pike 8.0.1116, a syntax error from the text of a macro is marked on an equal token of the line, if there is one, instead of on the macro: `#define PART ( 1 ; )` and `int a = PART;`.
- Pike 8.0.1116 aborts with "Type mark stack underflow" (`pike_types.c:707`) on some damaged programs. Seen in a batch of random edits; not reduced.
- Four rare messages have the generic code `pike-error`: "Invalid char _ in constant.", "Expected constant, got local variable.", "Identifier _ is not a constant", "Expected integer range." Found by changing the corpus files at random (`diagnosticCodes.ts`).
- "Type mismatch in argument 1 to _." on a call over several lines has a zero-width range.
- A mistake in the expansion of a macro shows as two diagnostics, the undefined name and the void call. ADR 0053 joins only what is proved.
- An unterminated comment or string also shows tree-sitter's parse error, on another line than the compiler's message.
- A suppression comment below an unterminated string is not recognised; at the top of the file, where the quick fix writes it, it works.
- Hover on a name still shows the neighbouring function (#293).
- `tests/lsp/roxenNeighbours.test.ts` fails with `TMPDIR` inside the checkout: `pike` prints a path below its working directory as a relative one, and `pikeSays` looks for the absolute one. The server is not affected.
- From the review of #393, evidence in `~/work/pike-audit-prototypes/review-393.json`:
  - A mistake in a sibling module (`.O` with `O.pmod`) is missing in the file that uses it when the folder is the workspace root. Otherwise it is gone after the first edit.
  - `constant c = nope;` inside a function crashes Pike every time, and the error it printed first is lost. The same class as #349.
  - `while (1) { break foo; }` makes Pike loop for ever. Only the notice about the time limit is shown.
  - `class A { inherit B; } class B { inherit A; }` with an unknown member overflows the stack: no diagnostics, and code actions answer with an internal error.
  - A mistake in a header or parent with the same file name as the program is shown at that line of the open file, and the other file is not named. With one code switched off this was the only case in which lines were lost for good.
  - A module that changes on disk from good to broken is not noticed by the open file that uses it.
  - After quick changes on disk, the old errors of a parent can stay.
  - A missing Roxen name in an inherited file is a plain "Undefined identifier Roxen." under "Compilation failed". `main` showed the note about Roxen.
  - ~~An unclosed `/*` before 20,000 lines that each contain `/*` blocks for more than 20 s, on `main` too.~~ Fixed in batch 2.
  - 3,000 unused private variables block for 3.8 s (`main`: more than 20 s).
  - `#line` directives give two "Parse error" entries, although Pike accepts them.
  - With a code set to `hint`, what is beyond 1,000 hints is cut without a notice.
  - A module whose initialiser throws shows nothing in the file that uses it.
  - The edit fuzzer found one failure that is not on its list and that `main` has too (seeds from 700000).
- 100 assignments or deprecated uses on one line take 18 and 21 ms to place, against 8 and 6 ms on `main`, which put them all at the start of the line.

After the diagnostics landing (#393), on main at d55cc9b:

- The edit fuzzer, ten minutes from seed 800000 against the built server (2,225 runs): one failure that is not on its list, a stale answer of Find References. Seed 801130, `cross-stdlib.pike`, asked at 16:23: after edits that passed through `inherit Stdio.Fileint;`, the edited server lists a second place in `Stdio.pmod/module.pmod` (line 2272) that a fresh server does not. No hang and no lost diagnostic in the run. The review of #393 saw a failure of the same kind from seed 700000, on the build before #393 too.
- Blocker C of the review of #393 in its stronger form (pike's error replaced by "Diagnostics are being updated…" after a severity change, a save and a close at once) did not reproduce with the written steps, neither on the reviewed build (0 of 5) nor on main (0 of 15). The milder form, where the notice never clears after an edit, a severity change and a save, went wrong in 6 of 6 runs on the reviewed build and in 0 of 16 on main.

From the eight small fixes (`fix/small-fixes`):

- Pike's backtrace still reaches the log as an error of the server for a mistake in a module that the program imports: `mixed m = Boom;` with `Boom.pmod` holding `void create() { error("boom"); }`, and `object o = Broken.Bad();` with an error in `Broken.pmod/Bad.pike` (one line, no backtrace). The master loads a module without our compile handler, so `compile_exception` (#348) is not asked. Giving the master the handler for everything would also change the diagnostics.
- Completion after `import Workshop;` offers `module`, the name of the file `module.pmod` itself, which Pike does not know. On `main` too.
- A comment between the type and the name in a destructuring (`[string /* first */ name, int size] = pair;`) hides the variable: no hover and no definition (`collectArrayDestructure` in `declarationBlockCollectors.ts`).
- Hover on an operator behind `->` (``a->`+(1)``) answers nothing, also when the class of `a` declares it: the operator is not a member that an access resolves to.
- `#pragma strict_types` in an included header, or in an `#if` arm that is not compiled, does not count, or counts, against what Pike does (`strictTypesPragmaLine` in `unusedSymbols.ts`). Only the severity of an unused variable is wrong then.
- Bun does not emit the `error` of a pipe whose reader died, so a test of that kind has to run under Node (`tests/lsp/pikeWorkerDiesWithRequest.test.ts`).

From G6 (`feat/strict-types-preview`):

- ~~A file that really has the pragma and thousands of messages overflows the worker's answer of 1 MB: all of the compiler's messages are lost and the worker restarts (`Tools.pmod/Standalone.pmod/autodoc_to_html.pike` of Pike's library with the pragma inserted; the preview has a limit, the plain compile has none).~~ Fixed in batch 2.
- Pike sometimes calls the file it compiles `-` in a message at the end of a class. The server takes that for another file, so the message stands on the first line as `-:207: Missing identifier get_n.` (`Standards.pmod/X509.pmod`).
- 1,298 of 2,883 preview messages on every eighth library file have the generic code `pike-warning`: "Missing identifier _.", "Type of identifier _ is not strictly compatible." and "Ranging mixed." have no code of their own.
- In a Roxen file, a line with a name that only Roxen provides has the note "This line is not checked", and the compiler's other messages there are taken out. The preview's are not (`diagnoseWithPike` in `diagnosticManager.ts`). Read in the code, not seen.
- "Remove unused variable" is not offered on a preview message, although the variable is as unused with the pragma as without.

From G3 (`feat/check-command`):

- After three crashes of Pike in a row the server answers "no diagnostics" for 30 s without asking it, and keeps that answer for the text. In the editor such a file looks clean. `check` reads `notAsked` and reports it; the editor could show the same.
- The native binary unpacks its Pike runtime into `$TMPDIR/pike-lsp-runtime-*` at each start, and the server never removes it. `check` does.
- `bin/pike-language-server` ends with status 0 when its server is killed by a signal. For `check` it is 2; for the server it was left as it is.
- Bun 1.3.14 loses a broken pipe: `process.stdout.write` of 300 KB to a reader that leaves calls back without an error. `check` writes with `writeSync`.
- In the editor, a program loses the warnings of a file it inherits while that file is open too: "base.pike:2: Unused local variable bare." is on `main.pike` when only that is open, and gone when `base.pike` is open with it. `check` opens one file at a time and has it.
- "Bad number of arguments to _Static_assert()." has the generic code `pike-error` and stands at the start of the file.
- **Worth an issue.** The server's own modules resolve in user code: `int main() { return !Introspect.Discover; }` and `import Common;` pass, while `pike` says "Undefined identifier Introspect." The worker starts with `-M` on its own folder. A user's own `Common.pmod` could be shadowed.
- **Worth an issue.** What one file loads stays for the next: with `Globals.pmod` calling `add_constant("leaked", 1)` in `create()`, `b.pike` (`return leaked;`) is clean after a file that uses `Globals`, and wrong alone. Modules in a circle depend on the order too (2 of 266 pairs in generated trees).
- **Worth an issue.** `void g(int unusedp) { return nope; }` with `undefined-identifier` off and `unused-parameter` as an error reports nothing; with a line break before `return` it reports the parameter (`withoutCompilerFindings` runs before the severities).
- **Worth an issue.** A line that names `Roxen` or `RXML` loses all its errors in the editor, also in a project without Roxen code: `int n = "text"; RXML.bar(); return undefined_name;` shows one note (`withoutRoxenNames` in `compilerChecks.ts`). `check` reports the file as not checked.
- ~~**Worth an issue.** An unclosed `/*` before 8,000 lines with `/*` keeps the parser busy for 13 s, past the limit of `check`, which then ends with status 2.~~ Fixed in batch 2.
- **Worth an issue.** A program that uses a good submodule of a broken directory module is clean when it is checked or opened alone.
- **Worth an issue.** The root is also an include and program path, so `inherit "lib/util"` from `src/` passes where `pike src/c.pike` fails.
- **Worth an issue.** The server's parser reports syntax errors in some files that `pike` accepts, and for some identifiers outside ASCII, so valid code can fail a check.
- **Worth an issue.** `check` gives status 2 for `#charset utf-7` and `utf-32`, which Pike compiles: the server cannot decode them for its own analysis. The same for a file whose name is not valid UTF-8.
- **Worth an issue.** A file name with a line break splits its line in the text output of `check`.

From the small fixes (#395), read in review:

- When evaluating a constant throws, the diagnostic says "Error evaluating constant." without the reason that `pike` prints below it ("Attempt to index the empty array with 1.", "Cannot cast string to mapping."), and a failed `inherit "nonexistent.pike"` shows "Illegal program pointer." instead of pike's 'Cast "nonexistent.pike" to program failed'. `main` before #395 did the same. Programs: `constant c = ({})[1];`, `constant c = (mapping)"x";`, `inherit "nonexistent.pike";`.
- Completion reads every imported folder from disk on each request (`collectImportedModules` in `completion.ts`); nothing is kept between requests.
- The listener that keeps the server alive when the worker's stdin fails (`trySpawnWorker`) drops the error without a log line; the request is rejected by the exit or its timeout.

From G13 (`feat/multi-root`):

- Go to Definition on the name of a module folder without a `module.pmod` (`Net` in `Net.Server.x`) leads to the first file in it, while Find References on it lists nothing. The same with one folder on `main`; six known entries in `tools/lsp-audit/known-failures/reference-inverse-fixtures.json`.
- `workspace/symbol` answers from the list of names in the cache when there is one, also when an earlier session left files out of it: on `main`, in a second session, `beta_title` gives `[]` (`searchWorkspaceSymbolsLazy` skips `prepareGlobalQuery` when `index.symbolIndex` exists).
- Completion offers no inherited name after `inherit "beta_base";`, neither bare nor after `beta_base::`, and does after `inherit beta_base;`. On `main` too. After a bare `::` it works.
- An unsaved edit in a module that a program reaches only as `Module.name`, without `inherit` or `import`, is not seen by the compiler. On `main` with one folder too.
- After a change of the settings builds a new index, the list of files on disk is read again for each global query, because `filesOnDisk.isWatched` is not carried over. It costs time only.
- A name in the `module.pmod` of a module folder that two workspace folders both have is found in the file's own folder only; Pike 8.0.1116 and 8.0.1956 find both. A rename that would miss such a use is refused.
- `PikeWorker.resolve` asks about a name without saying for which file, so with two folders the order of the paths is that of the last file that was compiled. It is the last resort of hover, definition and completion, after the index. Two folders with a module of the same name could get the other's answer there. Read in the code, not seen: the review found no request that reaches it. The fix is in `worker.pike`.
- With a folder that is a link open alone, a rename leaves uses out: 3 of 3 in the review, on `main` too. With several folders the link is followed. Doing so for one folder would give that session another cache directory.
- A module that was deleted (`didChangeWatchedFiles`, type 3) is still there for the diagnostics of an open file that uses it. On `main` with one folder too.
- The name of a `module.pmod` that only the other folder's part of a joined module has is refused as "The workspace declares no …", which is not the reason (ADR 0062 lists the limit).
- "Run File in Terminal" gives Pike the paths of the settings, not the workspace's folders. A program in `sub/` that uses `Uu.pmod` of the folder above, or a module of a second folder, is clean in the editor and does not run (`Undefined identifier Uu.`). With one folder on `main` too. The task "run the current file" starts in the first folder, also for a file of another one.
- The VS Code integration suite leaves its edit in `corpus/files/.integration-fixtures/runtime-e2e.pike` saved. Seen after the merge with #400; not checked on `main`.
- The refusal of a rename where a name means another file for the other folder's programs reads the text of every file: it can refuse a rename that is right, and takes about 3 s with Roxen 6.1 as one of the folders.
- "The server is shutting down" and "not initialized" (`requestGate`) are checked for hover and formatting only: the navigation handlers take `beforeRequest` and never call it.

From the wiring loop fix (`fix/inheritance-wiring-loop`):

- In Pike's `lib/7.6`, `inherit Parser.XML.Simple;` in `Parser.pmod/XML.pmod/module.pmod` names the class of the newer version (`pike -V7.6` says `Parser._parser.XML.Simple`). The server takes it for the class the line is in, so that class shows no inherited members.
- The copies of inherited classes double with each file of a chain, because a copy has the `inherit` clauses of everything the class inherits, and each is followed again: 355 ids for 6 modules with ten members each, 5,635 for 10, 22,531 for 12, as on `main`. The largest table in Pike's library uses 489.
- What a copied class inherits is looked up from the file that has the copy, and only among paths the resolver was asked for before. So a table can depend on the order in which files were opened.
- The `bounded-loops` gate now sees a list that its own file grows while it is walked. It does not see one that grows under another name or in another file, nor recursion without an end: `findDeclInScope` and `findMethodInClassScope` rely on `inheritedScopes` having no circle, which only `wireInheritance` ensures. A circle among the classes of one file is refused by `inheritsFrom` in `scopeBuilder.ts` since 36fdc50.
- The rename sweeps count a `pike` process that their own time limit kills as a program that changed ("exit null: other output"). `tests/tooling/rename-reference-sweeps.test.ts` failed so once in a full run at load 30 to 40, and passed alone.

From G5 (`feat/editor-commands`):

- **Worth an issue in Pike.** `Stdio.FILE.read(1024, 1)` waits for more input while its buffer holds fewer than 1024 bytes, although the second argument says not to. Hilfe therefore stops in the middle of pasted text over 1 kB until the next key.
- A paste into Hilfe by hand has that problem too; only what the command sends gets the padding.
- The matcher `$pike` does not find errors in scripts without an extension in their name: `12:30:45 started` has the same form.
- With `diagnosticMode: "off"`, or in a Roxen file, the errors of an open file that a task compiles are only in the terminal: `$pike` leaves open files to the server.
- `hilfeInput` turns a tab inside a `#"..."` string over several lines into spaces.
- `deactivate()` stops the client without telling the restart policy, which logs a crash while the window closes.
- The integration suite writes to `corpus/files/.integration-fixtures/runtime-e2e.pike`, which is in git, and leaves it changed.
- **Worth an issue.** The edit fuzzer fails now and then in CI on seed 24 (`cross-inherit-chain-b.pike`), without any edit left in the script: a fresh server misses what `cross-inherit-chain-c.pike` inherits, here one semantic token (run 51789410193), and on `fix/rename-name-in-use` references (run 51738542708). 12 of 12 replays pass on a fast machine. An answer about the end of the chain seems to be given before the chain is wired.
- A run in a window without a folder was tried by hand, not in the integration suite: that needs a second start of VS Code.

From G9 (`feat/pull-diagnostics`):

- Pike itself aborts now and then on Roxen's `modules/scripting/cgi.pike` with `pike.roxen.mode: off`: 2 of 6 runs of `check` had no answer for it, which `check` says. In the default mode it is not compiled.
- With the same setting `base_server/roxen.pike` gets no answer in any run: Pike's `master.pike` throws `Cannot index unknown with "warnings"` in the worker.
- VS Code no longer asks for a document that it keeps open after its tab was closed. Its problems are gone until it closes the document. It does so with every server that is pulled.
- Helix announces the refresh as `workspace.diagnostic`, the protocol has `workspace.diagnostics`. So Helix is pushed to, as before.
- The message about too many folders is a request (`window/showMessageRequest`) also in clients that announce none. Emacs then waits for an answer. "Check workspace" sends a notification.
- What a check finds *new* after a save, in a file that had no problem, needs the command again. Compiling only what depends on the saved file would need every way to depend on one, and the index does not have the modules reached by a name.
- For *open* files `main` has the staleness that the review found in "Check workspace": `x.pike` is open and uses `Util.g()`, `Util.pmod` is fixed on disk, and the error stays, also after an edit of `x.pike`. The index's dependencies leave out modules reached by a name.
- `#include "dep.txt"` and `#string "dep.txt"`: clients watch `.pike`, `.pmod`, `.h` and `.inc`, so a fix in the text file is seen with the next change to a Pike file.
- After a check whose process was killed, its files are not queued again. They are taken off the list, and a message says so.
- A folder opened through a link beside a second folder: results of a check carry the real path, not the name the user opened. They are not doubled when the file is opened by the link's name.
- The single binary leaves its unpacked `pike-lsp-runtime-*` in `TMPDIR` when the server exits, as on `main`. The process that checks removes its own.
- A file that times out in a check is listed with "Compilation timed out, will retry on next save.", also when it is not open, where no save of it follows.
- `tests/lsp/pullDiagnostics.test.ts`, "to a client that pulls and can be asked to pull again", has bun's limit of 5 s and ran out of it once on a busy machine.
- `worker.ldLibraryPath` reaches the check's Pike as `LD_LIBRARY_PATH`, as it reaches the server's own Pike on `main`.
- A listed file that is renamed on disk loses its problems until the next "Check workspace": its new name counts as a new file.

From G16 (`feat/definition-c-symbols`):

- Hover on a member of a value of unknown type shows the global function of that name: `object o; o->write` describes `write()`. The same for a member that the known class does not have. Fixed here only where the member is in C.
- `::write` and `Fd::write` in a class that inherits `_Stdio.Fd` have no answer, as on `main`.
- Where file names ignore case, the pages of five pairs such as `Search` and `search` share one file, which holds the one asked for last.
- Members of GTK are not in the index: its sources are made by a generator that AutoDoc does not read.
- Go to Definition on `h["read"]` has no page for the string, only `h->read` has.
- `Parser.HTML` leads to line 1 of `Parser.pmod/module.pmod`, which passes the C class on, and not to the page of the class.
- A Pike release newer than the index gets the line of the nearest release it knows, and the file without a line for its own. `scripts/build-c-symbols-index.ts` has to be run by hand for a new release.

From G11 (`feat/flow-typing`):

- **Known wrong output, on `main` too.** Members of a library class that has a C part come and go with the files a server has read before. `Tools.pmod/AutoDoc.pmod/MirarDocParser.pike:499`, `parser->parse_tag_name`: 54 members, or none. `completion-parity-sweep.ts` over a copy of Pike's `lib/modules`, `--sample 2000 --seed 280`, once with `--jobs 4` and once with `--jobs 5`: 13 of 2,000 accesses differ on `main`.
- **Known wrong output, on `main` too.** `object a = Cat(), b; [a, b] = ({ Dog(), Cat() }); a->` offers the members of `Cat`. ADR 0067 keeps the old guess after an assignment whose value nothing here types, and the guess does not see this assignment. It does not see `foreach (cats, o)` for an `o` declared before either. In one of the review's random programs `main` offered the right class all the same, because its guess also took every value that `p` has anywhere for the `p` in `o = p`; flow knows the one `p` holds there. Seeing the two forms means more patterns in the text scan of the guess (`variableSources.ts`), not a line.
- The guess for a half-typed line can offer a class that `main` did not offer in the same half-typed line, when both offer it once the line is finished: one of 152 places in random programs (seed 107).
- Hover on `setxattr`, `removexattr` and `listxattr` of a `Stdio.File` leaves out arguments or the result: the bundled index has them wrong, and they are in C, so no source corrects it. The same on `main` for a declared variable.
- Completion below 1,000 `else if` in a row takes 0.05 s on `main`, below 2,000 it takes 0.6 s, and below 4,000 it offers nothing. Here it is the same. The 0.6 s are the indexing of the file: `collectBlock` in `declarationCollector.ts` asks for `node.parent`, which searches from the root.
- Completion on a receiver that flow reads parses the function around the caret once more, finished: 0.1 s for each 1,000 lines of that one function. `main` parses it only when it finds no members. An incremental parse from the tree there is would save most of it.
- Definition behind 18,000 lines that name four variables costs 0.3 to 0.5 s (`main` 0.1), in proportion to the lines. One line of 190,000 characters costs a hover on a key 0.15 s (`main` 0.02).
- In a half-typed loop the guess lacks what the loop assigns below: `object o = Cat(); while (z--) { o->| \n o = Dog(); }` offers `Cat` alone, the finished line both.
- `foreach (({ Dog() }), object q) q->bark();` has completion, but no hover and no Go to Definition: the list is a literal, whose elements only the compiler types.
- `Animal o = (object) Stone(); o->`: with a class that has nothing to do with the declared one, the declaration stands. Roxen's `config_interface/sites/drop_module.pike:62` does this.
- `sscanf(o->` has no tree until its format is written: the grammar wants both.
- `hoverHandler.ts`, `withCompilerType`: `!canAskCompiler(ctx, uri)` tests a promise, so it never stops early. The function it calls asks again and waits, so only time is lost.
- Opening Roxen's `etc/modules/RXML.pmod/module.pmod` costs the server 9 s of CPU in some sessions of `session-probe.mjs` and 1.3 s in the others, on `main` too (5 of 12 there, 4 of 12 here). The cause was not looked for.
- The compiler crash of #349 has one more first line in the log, `Backtrace at time of fatal:`, that `tools/edit-fuzz/known-failures.json` does not list, so the fuzzer reports it as new: seed 314153, `scope-for-catch.pike`, the same on `main`.
- `tests/tooling/rename-reference-sweeps.test.ts` fails when another test process writes into `corpus/files/__test_tmp__` meanwhile. Not in `bun test`, which runs one file at a time.

From G8 (`feat/file-rename`). The replays are `REPO=<worktree> bun harness.ts <cases> [filter]` in `~/work/pike-audit-prototypes/review-403/`. In the first three the program breaks as it does without a file rename in the server:

- **C3, issue after the landing.** A rename says nothing of a name that only exists while the program runs: `registry["dog"]` filled from `get_dir`, `compile(cpp(Stdio.read_file("plugins/" + n + ".pike")))`, a list such as `constant PLUGINS = "cow dog"`, `low_cast_to_program("dog")`, `root_module["Dog"]`. Replay: `cases4.ts`, 22 of 72 cases.
- **C4, issue after the landing.** A module folder linked in from outside the workspace: `w/m.pmod` leads to `../real`, and `real/kid.pike` has `inherit "Dog.pike"`, which keeps the old name without a word. Issue #407, one file known under two paths, may have the same cause. Replay: `cases7.ts "linked module folder"`.
- **C5, issue after the landing.** From the eleventh doubtful place on the message only counts, so the one line that breaks can sit in "and 2 more". Replay: `cases8.ts`.
- `write("dog.pike")` and `report_plugin("dog.pike")` are silent when the workspace inherits its own function of that name that loads the argument. The check for an own declaration looks in the same file only. Replay: `cases4.ts "own write() elsewhere"`.
- `##` of three parts (`D##X##gBig`) and of two arguments that are not next to each other is silent. Replay: `cases4.ts "paste"`.
- Files read by name (`Stdio.read_file("plugins/" + n + ".pike")`, a template `n + ".h"`, a process) are silent. Replay: `cases4.ts "read_file"` and `cases4.ts "process"`.
- A macro of 300 KB took 10 s, continued over many lines, and 24 s on one line, most of it without answering. Fixed with the hang in this branch: under 1 s. Replay: a `#define M` with `a \` on each line, in a file that names the module.
- ~~60 KB of import lines in one file that names the module, or 12,000 files that name it, end at the 15 s limit with its message. With 40 KB of imports the server did not answer anything else for up to 14 s: `resolveInheritedProgram` looks each import up through all those above it. Find References on `main` has the same.~~ The imports are fixed in batch 2. 12,000 files that name it still end at the 15 s limit.
- On Roxen the first question after the start reached the limit once (`module.pike`, 18 s, with two other test runs on the machine); asked again it took 2.4 s.
- `willRenameFiles` with `file:///%zz.pike` answers with the error "URI malformed", not `null`; the server lives. No editor is known to send one.
- ~~The parser needs 26 s for 60 KB of `/* a /* a`, of `"/*` or of `#include <` lines without an end, for any request that reads the file, also on `main`. Each one is read to the end of the file.~~ Refused after 0.1 s since batch 2.
- ~~The parser fails with "memory access out of bounds" on 2,500 `#define` lines after a declaration, or on 2,500 calls inside each other, also on `main`. After that it fails for every file until the server is restarted, and a file rename answers with that error.~~ Fixed in batch 2.
- A move to another folder, another extension and a rename of a module folder are declined with a message. Each needs its own search: the file's own relative lines change too, and a module can leave the module path.
- F2 on the name of a module could rename the file (`RenameFile` in the edit), on the same search. Today it says to rename the file.
- A folder that is not a module, `lib/` in `inherit "lib/dog.pike"`, can be renamed without a word: the server asks to be told of Pike files, headers and `.pmod` folders only.
- A name that the program builds from pieces none of which is the file's name (`"d" + "og"`), or that comes from a database or a Roxen configuration file, is not seen. Nothing in the workspace shows it.
- On Roxen about half of the "may name" messages point at a word that is not about the file. Following a string to the cast it reaches would tell most of them apart.
- `if (f == "dog")` is not flagged in a file that lists no files itself: there the word is nearly always about something else, but `f` can come from a file that does.
- Pike scripts without an extension (`tool` with `#!/usr/bin/env pike`) are not indexed, so a line in a closed one keeps the old name without a message.
- When a symbolic link outside the renamed file's folder leads to it, and its own text names files beside it, what those names find through the link is not looked at.
- A new name that a function has beside `dog::f()` is declined without need: `int cat()` is no label, and Pike would still find the file.
- An undeclared `Dog` beside a folder `Dog.pmod/` flags a rename of `Dog.pike` that could be followed.
- In a workspace of 12,000 files that all name the file the search ends at 15 s and the server declines, on every try. It keeps nothing of the search for the next one.
- On Roxen a request soon after the start takes up to 5.6 s, and `base_server/module.pike` took 8.4 s on a loaded machine.
- F2 on a class, to the label of a later inherit, changes what `dog::f()` calls and is not refused: `class dog`, `inherit dog; inherit A : cat;`, renamed to `cat`. The same on `main`; the rename of a file checks it.
- `strftime` and `strptime` are builtins in Pike 8.0.1956 and not in 8.0.1116. The server takes them for builtins in both.
- A name with letters outside ASCII is always declined. With `#charset utf-8` in every file that names it, all but a cast would work.
- A header or a `#string` text with another extension than `.pike`, `.pmod`, `.h` and `.inc` is renamed without the server being asked.
- When a file that is closed and excluded by the settings names the renamed file, nothing is said: such files are not searched, and the guide says so.

From batch 2 (`fix/nothing-hangs`).

- **The cause of #342 is two lines of Pike:** `object o = Sql.pgsql_util.proxy(); destruct(o);` waits for a mutex for ever, on 8.0.1116 and 8.0.1956. `describe_program()` of pike-introspect does that with each class that it describes. It should not make an instance, or not destroy it.
- A chain of `else if` is quadratic in the grammar: 1,000 take 0.33 s, 2,400 are refused. No file of Roxen 6.1 or Pike's library has more than 81 in all.
- Twelve classes or more that all inherit each other cost 0.4 to 1.4 s for each request. It ends, and no real code is like it.
- Find References leaves out a closed file that the parser refuses, with a line in the log only. Rename refuses in that case.
- The gate for slow patterns does not see a loop of `matchAll` or `indexOf` that starts again at each match.
- `extractParamsFromStdlibSignature` finds no parameters when a type among them has brackets inside brackets.
- A document whose URI is no path on this machine (`file://server/share/a.pike` on Linux, `a%2Fb.pike`) has no compiler messages: `uriToPath` throws in `publishFindings`, and an "unhandledRejection (fatal)" is logged. The server goes on.

## Outcomes & Retrospective

To be written when the waves are done.

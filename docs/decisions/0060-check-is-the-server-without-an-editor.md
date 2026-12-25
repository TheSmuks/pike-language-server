# ADR 0060: `check` is the server without an editor

**Date**: 2026-12-25
**Status**: Accepted

---

## Context

What the server knows about a file was visible only in an editor. A project that wanted it in CI or before a commit had nothing: `pike` compiles one file, prints the compiler's own words without a code, and says nothing about unused names or suppressions.

The command `pike-language-server check` gives the editor's diagnostics for a tree (G3 of the [backlog](../plans/2026-12-24-production-backlog.md)). It is a gate: its worst mistake is status 0 for a file nobody looked at.

## Decision

**One implementation.** The command starts the real server in its own process, with a client on two in-memory pipes (`server/src/check/session.ts`). It opens a file, waits until nothing is left to do for it, keeps what was published, and closes it. `tests/lsp/checkParity.test.ts` holds the result against a server with an editor's client on the corpus: 87 of 87 files with the same diagnostics.

**How a compile ended is known.** An editor needs no difference between a clean file and one on which Pike crashed; it compiles again soon. The diagnostic manager now keeps a `CompilerOutcome` for each file: compiled, Roxen, opted out by a `#require`, or failed with a reason. Only the first is a checked file, and only when no line of it lost its messages to a name of Roxen. This showed one hole: in the 30 seconds after three crashes in a row the worker answers "no diagnostics" without asking Pike, and now says so in `notAsked`.

**Pike judges the bytes on disk.** An editor owns the text of a file, and hides a byte order mark or a byte outside the declared charset; `pike` refuses both. So here the worker reads the file itself (`from_disk`), while the server's own analysis has the text an editor would send. `check` and `pike` agree on all 648 files of Pike's library and the corpus: 598 compile, 23 have errors, 27 have an unmet `#require`. Reading the file also took away five false warnings in three files with ISO-8859-1 bytes, which the server had sent on as UTF-8.

**What was not checked is one list in every output**, with a kind and the reason: files on which Pike failed, too large ones, Roxen modules, files with lines that name something of Roxen, files whose `#require` is not met, and links and pipes in the folders. The first two always give status 2. Roxen gives 2 unless `--allow-roxen` accepts it. The rest do not, because they are there on purpose most of the time: a `#require` is how a module says that it does not apply on this machine, and 27 of the 561 files of Pike's library use it so. `--require-all` makes them fail the check.

**Exit status** 0: nothing of the level of `--fail-on` (default `error`). 1: something of it or worse. 2: a wrong command, no Pike, a crash of the command, a signal, a reader that left, or any file without an answer. 2 wins over 1, because the list is not complete, and the findings are printed all the same.

**Outputs.** Text in the form `file:line:column: severity: message [code]`, which editors and problem matchers read. JSON with the diagnostics of LSP, unchanged, because their definition exists, and a `version`. SARIF 2.1.0, which GitHub and others read; a test validates it against the schema of OASIS. The report alone goes to stdout.

**The status and the counts are of what was found**, before `maxNumberOfProblems` cuts the list. The list stays as the editor has it, and says how many are missing.

**Settings come from a file that is named**, `--settings <file>`, in the form the extension uses, so `.vscode/settings.json` works as it is. They go through the one reader of [ADR 0058](0058-one-list-of-settings.md). A name or value that means nothing is an error here, and not a line in a log.

**Trust.** Without `--trust` the gate of [ADR 0046](0046-trust-gate-for-the-compiler.md) is closed before a server exists, and the command refuses. The settings file cannot open it.

**The index cache is left alone** (`leaveIndexCacheAlone`). A second server that writes into the editor's cache replaces it with what the check happened to read, and one that starts from it begins with stubs. Loading is not harmless either: it moves an old cache and deletes one of another version. Without the cache the result depends on the files only. The corpus takes 1.0 s, so nothing is lost.

**Every limit speaks**: files, size, time for an answer, time for a file. Each is a message and status 2. So is a file that Pike had no time to compile again for the strict types preview ([0061](0061-strict-types-preview.md)), about which the editor only writes a line to its log. Only regular files are read, the settings too: opening a pipe waits for a writer, and Node cannot end while one of its threads does.

## Alternatives considered

- **A flag for each setting.** 29 flags beside a list that exists. One for the severities alone would leave out `modulePaths`, without which many projects do not compile.
- **Find `.vscode/settings.json` without being told.** The result would depend on a file that many people do not commit, so a check would pass for one and fail for another. The option costs one line in a hook.
- **A configuration file of its own.** A second place for the same settings. It can come when a project without VS Code asks.
- **Syntax errors only, without `--trust`.** It would be green for a program that does not compile. Nobody reads the small print of a green check.
- **A child process that serves LSP over stdio.** The same diagnostics, but the client could not know when a file is finished except by waiting for silence. Inside the process it asks the manager.
- **Calling the diagnostic manager without a server.** Opening a document also reads its dependencies, which decide which names are deprecated, and activates Roxen handling. A second copy of that order would drift.
- **Files in parallel.** The Pike worker answers one request at a time, so a second one is a second server. At 11 ms a file it is not needed.
- **Status 2 for an unmet `#require`.** A project with one optional module could not pass anywhere.
- **Show the errors of a line that names Roxen.** Some of them come from the missing name, and Pike does not say which.

## Consequences

- The time limit cannot interrupt the server's own code: a file on which the parser or an analysis blocks holds the command as it would hold the editor. Two such shapes are in the plan's list.
- One worker compiles all files, as in the editor. So a module's side effects reach the files after it, and the server's own modules can be seen. The guide lists this and more under "What `check` cannot see".
- `--trust` on a pull request from outside runs its code. The [guide](../check.md) says where that is acceptable.
- Every package runs `check` once in `scripts/check-distributions.sh`. A package without the Pike worker fails there.

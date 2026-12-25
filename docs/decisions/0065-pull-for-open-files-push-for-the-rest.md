# ADR 0065: Open files are pulled, the rest is pushed, and "Check workspace" is `check` in a process of its own

**Date**: 2026-12-25
**Status**: Accepted

---

## Context

The server sent `textDocument/publishDiagnostics` for open files and nothing else. A client could not ask for the problems of a file, and after a change to a base class nobody could see in the editor what broke elsewhere (G9 of the [backlog](../plans/2026-12-24-production-backlog.md)).

What other servers and clients do, read on 2026-12-25:

| Who | Pull and push |
|---|---|
| rust-analyzer | Its own findings: pulled when the client has `textDocument.diagnostic`, else pushed. What `cargo check` finds is always pushed. `workspaceDiagnostics: false`. Asks for a refresh when its state changed |
| gopls | Pushes. Pull is an option, marked as work in progress. `workspaceDiagnostics: false` |
| clangd | Pushes only |
| VS Code, Neovim | Keep what is pulled and what is pushed in two lists, and show both |
| VS Code's client | Pulls the files that are in a tab, on open and on each change. With `workspaceDiagnostics` it asks for the whole workspace again two seconds after each answer |
| Emacs (eglot) | Pulls when the server offers it, and announces no `workspace/diagnostic/refresh` |

So a server that does both for one file shows every problem twice, and one that stops pushing loses whatever it finds after its answer, unless it can ask the client to pull again.

## Decision

### Which way a problem travels

**A file is pulled from the moment the client asks for it, until it is closed. Everything else is pushed.** Per file, not per session. VS Code does not pull an open file without a tab, and another client may announce the request and never send it; such files are pushed as before. With the first pull the server takes back what it had pushed for the file. So each problem is in one of the client's two lists, never in both and never in none.

**`diagnosticProvider` is announced to a client that has both `textDocument.diagnostic` and `workspace.diagnostics.refreshSupport`.** Any other client gets exactly what it got before. That includes Helix, which announces the refresh under a name the protocol does not have (`workspace.diagnostic`). Without the refresh, a problem that appears because another file changed would never be shown.

**A pull is answered at once, with what would be on the screen if the server had pushed.** The list is made in one place, and the only thing that differs is who carries it. While a compile is under way that is the syntax errors of the new text with the compiler's last answer. When the list changes later, the server asks for a refresh, unless a pull is already waiting. Holding the answer back until Pike is done would hide a syntax error for the 500 ms of debounce and the compile, which push does not do.

**Who asks without having announced the refresh gets the finished answer.** That is a script or a tool that asks once. The pull waits for the edit, the file's dependencies and the compile that is due.

**The `resultId` is a hash of the text and of the answer.** The dependency hash alone would not do: severities, the strict types preview, the trust and an unfinished compile change the answer too, and an input that somebody forgets turns `unchanged` into a hidden problem. The answer is there already when it is asked for, so hashing it costs nothing that `unchanged` was meant to save.

**`interFileDependencies` is true.** A changed file changes the problems of those that inherit, import or include it.

**`workspaceDiagnostics` is false, and `workspace/diagnostic` is not built.** Its results would have to be pushed as well, for the clients without it. VS Code would ask for it every two seconds for as long as it runs, also when nobody wants a check. Pushing works in every client.

### "Check workspace"

**The command `pike.checkWorkspace`** compiles every `.pike` and `.pmod` file of all folders, by the rules of [`check`](0060-check-is-the-server-without-an-editor.md): the same files left out, the same limits, the same list of what was not checked. What it finds in files that are not open is pushed.

**It is `check` itself, in a second process of this same program.** The server starts itself with a job on stdin and reads one line of JSON for each file. Inside the server's own process the same session would

- hold up hover: on Roxen 6.1 `check` blocks its event loop for up to 185 ms, and 38 times for more than 50 ms;
- switch off the editor's index cache, delete the unpacked Pike files a running worker needs, and share its trust and its heap, because all of these belong to a process;
- share the Pike worker, where each compile drops the types that hover has remembered ([0051](0051-type-at-a-position-by-compiling.md)).

A process of its own takes its memory with it when it ends, so the memory governor ([0040](0040-memory-governor-heap-trigger.md)) has nothing to demote. It runs at the worker's lower priority, and ends when the server does: its stdin closes then, however the server died.

**It checks what is saved.** Pike reads the files from the disk, as in `check`. A file with unsaved changes has its live problems already, and its dependents are checked again when it is saved.

**When results go away.** All files that are listed are checked again when any Pike file is saved, changes on disk, appears or disappears, and when a setting or the list of folders changes. Results of a folder that is removed go at once. A file that was open is checked when it is closed, as closing takes its live problems away.

That runs in the background, half a second after the last change, in one more process for all of them. Files with errors come first: on Roxen 6.1 nearly all listed files have only hints.

It does not ask which file changed. The first version did, by the index's dependencies. Those are what a file inherits, includes and imports, and not the modules it reaches by a name: `Dep.g()` kept its error after `Dep.pmod` was fixed. 12 of 23 ways to depend on a file ended with an outdated line (`tests/helpers/dependencyCases.ts`): ten through a module, two through a text file, which no client watches. Those two are now seen with the next change to a Pike file. Looking only at changed modules is not enough either, because a module can inherit the file that changed.

**Where Pike has no answer after a change, what it had found is taken off the list**, and a message says for how many files. What was true before the change may not be, and a fixed error that stays is worse than one that the next check finds again.

Files *without* a problem are not checked again before the next "Check workspace". That would mean a compile of the whole workspace at each save. So what is listed is true, and what is new needs the command. This is the same promise as that of a build.

**Trust.** The job says whether Pike may start, and the process sets the gate ([0046](0046-trust-gate-for-the-compiler.md)) before anything else runs. With `syntaxOnly` it checks syntax and lint without Pike, and the message says so. `check` on the command line refuses instead ([0060](0060-check-is-the-server-without-an-editor.md)), because nobody reads the small print of a green check; here the message is the answer.

**Limits, each with a sentence in the message:**

| Limit | Value | At the limit |
|---|---|---|
| Files of one check | 10,000 | nothing is checked, as in `check` |
| Time of one check | 15 minutes | the rest is counted and named in the log as not checked |
| Time without a sign of life | three compile limits and 10 s | the process is ended, the same |
| Problems kept for files that are not open | 10,000 | the files beyond are counted |

**The message at the end is a warning when anything was not checked**, with the numbers. The reason for each file is in the log. It is sent as `window/showMessage`, not as the request that asks for a choice: Emacs would wait for an answer. A check that was cancelled keeps what it found, and says how far it came.

## Alternatives considered

- **Pull only, for clients that have it.** Files without a tab, and all that are not open, would show nothing.
- **Push and pull together.** Twice the same line in the Problems list of VS Code and Neovim.
- **Middleware in the VS Code extension that turns pull off.** VS Code would then be the one client in which it never runs.
- **The check on a thread.** It takes the hover's stall away, but not the shared Pike, and the single-file program would have to carry a second entry point for it. A process is what `check` already is in every package.
- **The nested server in the same process.** See the three points above.
- **Compile unsaved text.** The result would differ from `check`, and a half-typed base class would fill the list with errors in files that are fine.

## Consequences

- Starting the process costs about half a second for each check, also for the check after a save.
- Every save compiles every listed file once more, at low priority: 287 files, 10 s and 14 s of CPU on Roxen 6.1, while hover and completion stay as quick as without it. With nothing listed, a save costs nothing.
- There are two Pike processes while a check runs.
- A document that VS Code keeps open after its tab was closed is no longer pulled, and its problems are gone until it is closed. That is how VS Code treats every server that is pulled.

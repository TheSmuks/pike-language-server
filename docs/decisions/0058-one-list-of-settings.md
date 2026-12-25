# ADR 0058: One list of settings, read one way

**Date**: 2026-12-25
**Status**: Accepted

---

## Context

A client can give a server its settings in `initializationOptions`, in `workspace/didChangeConfiguration`, and by answering `workspace/configuration`. LSP 3.17 recommends the last: the server registers for the change notification, which then says only that something changed, and asks.

The server had five lists: the options it read at start (39 names), the ones it read after a change (11 of them, 3 under the names an editor's settings have), the table in `resourceConfiguration.ts`, the VS Code manifest, and the mapping between the two in the extension. It never asked. What followed (#288):

- 3 of the 29 settings worked when pushed, as Neovim does with `settings`, and nothing said that the other 26 did not. The same for a misspelt name or a wrong value.
- `indexFullScanFileLimit` was checked and could not be set.
- `indexing.ignoreGlobs` did nothing for a search in the default indexing mode.
- Eight options were read, checked and used by nothing. Three of them were in VS Code's settings page: `worker.heartbeatIntervalMs`, `worker.watchdogTimeoutMs`, `hibernation.idleThresholdMs`.

## Decision

- **One list**, `server/src/settings.ts`: for each setting its option name, its name in the editor's settings, type, bounds and default. **One reader** for all three sources, which takes either name, nested or with dots.
- The extension sends VS Code's `pike` settings as they are, so it has no list. The manifest needs one, because VS Code reads it from a file. A test compares the manifest, the README and docs/other-editors.md with the list.
- **Ask who can answer.** A client that announces `workspace.configuration` is asked for `pike`, after `initialized` and again after each change. From any other the server takes what it pushes. The first answer is taken before the index is built, for at most 2 seconds; a later one still counts.
- **Client settings stand above `initializationOptions`, those above the defaults.** A setting taken back returns to the one below.
- **A mistake is said once**, with the name and what is accepted, through `window/logMessage`, which every client shows somewhere. `pike/log` reaches only the VS Code extension.
- **A change applies at once.** For one that decides what the index holds, such as `modulePaths`, the server makes a new index and opens the open documents again. That is the same work as at start, without the new process and parser.
- **`trust` is read at the start only.** It decides whether workspace code may run, and in some editors settings can come from the workspace. A wrong value means `syntaxOnly`.
- **An option that does nothing is not in the list.** The eight are gone, from the manifest too.

## Consequences

- A name in `initializationOptions` that was ignored in silence is now reported.
- Values out of range are moved into it. Before, the worker took any positive number.
- VS Code still restarts the server after a change: the heap limit is an argument of the process. The new server gets the settings at its start.
- A new setting is a line in the list, a line where it is used, the manifest entry, and a row in `tests/lsp/settings.test.ts`, which the compiler asks for.

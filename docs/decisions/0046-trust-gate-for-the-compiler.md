# ADR 0046: Pike is started only for a workspace the client trusts

**Date**: 2026-12-24
**Status**: Accepted

---

## Context

Compiler diagnostics, compiler-inferred types and AutoDoc come from a Pike process that compiles the user's files. Compiling is not passive in Pike: a call in a compile-time assertion is evaluated, and a module that a file refers to is instantiated, so its variable initialisers and `create()` run. With the default settings this happens when a file is opened. Language servers that run build scripts have the same property, and they let the client say whether the workspace is trusted.

This server had no such switch. VS Code disabled the whole extension in Restricted Mode, because its manifest said nothing about trust, so an untrusted folder had no outline and no navigation. Other editors had no way to say it at all.

Measured with `tests/lsp/trustGate.test.ts` on two files that show this: opening them ran both (2 markers) and the server started Pike 3 times, twice as `pike --show-paths` and once as the worker.

## Decision

**An initialization option `trust`.** `"full"` is the default and changes nothing. `"syntaxOnly"` means the server never starts Pike: no worker and no detection process. Features that need the compiler answer as they do when Pike is not installed. Any other value counts as `"syntaxOnly"` and is logged, because someone who writes the option wants less, not more.

**The check sits where processes start.** `assertPikeAllowed()` (`pikeTrust.ts`) is called in `pikeWorkerSpawn.ts` and `pikeDetection.ts`, the only two files that may import `child_process`. A test fails when a third one does. The value is module state, set first thing in `initialize`: a parameter could be forgotten at a new call site.

**Changing it takes a restart.** `workspace/didChangeConfiguration` does not carry it.

**A `syntaxOnly` session does not write the index cache.** It knows fewer module paths, so fewer dependencies resolve. A later trusted session that restored those entries missed references in files it had not opened.

**VS Code decides through Workspace Trust.** The manifest declares limited support and withholds the seven settings that name a binary or a path until the workspace is trusted. The extension sends `syntaxOnly` until then, says so in the status bar, and restarts the server when trust is granted.

## Alternatives considered

- **Default to `syntaxOnly`.** Diagnostics are the main feature, and every existing setup outside VS Code would lose them without a word.
- **`diagnosticMode: "off"`.** It stops the diagnostics only. Hover, completion and saving still ask the worker.
- **Remove the compile-time evaluation in the worker.** It closes one of the two routes. Useful behind the gate, not instead of it.
- **Sandbox the worker.** Works on Linux only, and reads stay possible. Also an extra layer, not the gate.

## Consequences

- With `syntaxOnly`, Pike's own modules are found only in the well-known install directories, or through `modulePaths` and `includePaths`.
- A client that always uses `syntaxOnly` starts each session without an index cache.
- With `"full"` nothing is contained: opening a file still means running its code.

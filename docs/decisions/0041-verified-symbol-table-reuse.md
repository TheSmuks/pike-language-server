# ADR 0041: Rebuild a symbol table only when what it read has changed

**Date**: 2026-12-19
**Status**: Accepted
**Amends**: ADR 0023 (on-demand indexing), ADR 0031 (lazy indexing and dependency closure)

---

## Context

A symbol table is built from a file's own text plus what the index answers while `wireInheritance` and `wireIncludes` run. So indexing a file has to reach the files that depend on it. Until now it reached all of them: every index write emptied the tables of every dependent, and each was built again when next needed.

On Roxen 6.1, opening eight files and typing in them ran **113 table builds (15.8 s of CPU) and 82 parses (4.4 s)** for about 50 distinct files. Two causes:

- **Wrong order.** The dependency walk built files in the order it found them, so each file was wired against tables that did not exist yet, then emptied when they appeared.
- **Wrong question.** "Is it downstream?" is not "did it read something that changed?". Most files that inherit or import another never read its table at build time.

Answers also depended on timing: a file built before its include was indexed could not resolve the include's macros until something else rebuilt it.

## Decision

1. **Record what a build read.** `recordBuildInputs` (`buildInputs.ts`) wraps the index for one build and keeps every distinct question with its answer. `buildInputsUnchanged` asks them again later. If all answers match, the table is kept; unchanged text with unchanged inputs is not built at all.
2. **Compare tables by identity, and keep the identity when nothing visible changed.** Wiring reads declarations and scopes, never references. If an edit leaves those equal, the new table counts as the same one (`keepIdentityIfEquivalent`), and dependents stay valid. Typing inside a function body therefore invalidates nothing.
3. **Dependencies first.** `indexDependencyClosure` finds the files from their syntax, then builds them in dependency order and invalidates once, at the end. A walk keeps at most 32 MB of trees and parses the rest again when it builds them: WASM memory never shrinks, so the highest total stays with the process.
4. **Included headers before the file itself.** Includes are merged into the table at build time, and they are small. Inherited and imported modules still follow in the background.
   A request can index a file before the walk reaches it, and then that file was wired against dependencies that were not there. The walk follows such files too (`indexedOnDemand`) and builds them again if what they read has changed. Skipping them left the opened file with unresolved inherits until it was closed.
5. **Requests before background work.** Between two files, a walk or a repair lets the running requests finish (`requestPriority.ts`). Requests that arrive later do not hold it up, and a hung one holds it for at most a second, because some answers need what the walk indexes. Queries that sweep the whole index wait for documents being indexed (`withSweepableIndex`).
   An edit gives way too, but only to requests the syntax answers (outline, folding, selection, formatting). Every other request, and every file event, first waits until the index holds the edits that arrived before it, whichever document they were in (`editsInFlight`, `waitForEdits`). Without that wait, a request right behind an edit of a header was answered from the header's previous text. The wait is for all edited documents, not only those the asked file depends on: the edit itself may change what it depends on, and the build holds the thread anyway.

## Alternatives considered

- **Keep invalidating all dependents, but delay or coalesce the rebuild.** The same work later, with a longer window in which tables are empty.
- **Hash each file's exports and compare hashes.** It needs a definition of "exports" that matches exactly what wiring reads, and that definition goes wrong silently when wiring changes. Recording the reads cannot drift: what is asked is what is recorded.
- **A general query engine (salsa).** The same idea applied to everything. One derived value, the table, has cross-file inputs here, so one recorder is enough.
- **Give requests strict priority over background work.** Tried: 27 cross-file clicks right after opening a file went empty, because the module they needed was never indexed in time.

## Consequences

- The same session runs 79 builds in 1.6 s.
- Answers no longer depend on the order in which files were indexed: the answers after opening equal the answers after re-indexing every open file three times. The old build's did not.
- A table restored from the persistent cache has no recorded inputs, so it cannot be verified and is rebuilt as before when a dependency changes.
- Anything new that a build reads from other files must go through the `BuildIndex` it is given. A read that bypasses it is not recorded and would leave a stale table.

## Evidence

- `tests/perf/sessionWork.test.ts` counts builds for a chain of files, for body edits and for a burst of keystrokes.
- `tests/lsp/requestPriority.test.ts` covers the ordering rules.
- `tests/lsp/closureAfterRequest.test.ts` covers a file that a request indexed before the walk.
- `tools/perf/session-probe.mjs` is the session that was measured. Numbers are in `CHANGELOG.md`.

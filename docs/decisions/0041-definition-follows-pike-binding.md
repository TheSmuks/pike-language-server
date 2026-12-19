# ADR 0041: Go to Definition binds names by Pike's rules, from source, on demand

**Date**: 2026-12-19
**Status**: Accepted
**Relates to**: ADR 0031 (index open files only)

---

## Context

Several releases reported Ctrl+click fixed on Roxen code. Measured the way a user clicks (built server over stdio, empty cache, one file open, no wait), 0.9.3 answered nothing on 49,607 of 185,575 clicks in Roxen 6.1. 178 more answered only when asked again.

The causes were of three kinds:

- **Names the server did not know.** Roxen's loader makes `RequestID`, `report_debug`, `roxen` and about 100 others global with `add_constant()` before it compiles anything else. Pike's own `master.pike` does the same for `error` or `basename`.
- **Receivers it could not type.** `id->conf->query_name()` needs the type of every step, each declared in another file.
- **Files not indexed yet.** The index holds open files only (ADR 0031), and indexing one file empties the tables of the files that depend on it. A resolver that read the index directly lost the first click.

Binding order, checked with Pike 8.0.1116: local scopes, inherited, imported, `add_constant()` globals, then the module path.

## Decision

One resolver binds a name at a place in that order (`nameBinding.ts`). One typer follows an expression through declared types, initializers, calls, casts, indexing and object-like macros (`expressionType.ts`). Both read other files only through `liveSymbolTable()`, which indexes a missing file at once. Steps and depth are bounded.

When the receiver's type is unknown, the answer is nothing.

The loader's names are a table in `roxenLoaderGlobals.ts`. It applies to files in the Roxen tree and to files that carry a Roxen module marker. A test checks each entry against a real tree when `ROXEN_HOME` is set.

## Alternatives considered

- **Jump to the only declaration with that spelling.** It would fill about 10,000 of the empty answers at once, and many wrongly: `destruct` is C code, not the function in `throttler.pike`. A wrong answer costs the reader more than none.
- **Extend `typeResolver.ts`.** It works from type names inside one table and falls back to names, so each new shape of receiver needed its own case. It stays as the fallback for completion and hover, and for accesses the new typer does not answer.
- **Read `add_constant()` calls from the loader's source.** The calls loop over `indices()`, rename, and sit behind `#if`; following them means running the loader. The one wholesale export, `prototypes.pike`, is read from source.
- **Ask Pike.** Compiling a Roxen module needs a running Roxen, and instantiating it runs its code.
- **Index the workspace at startup.** ADR 0031 removed that for its cost, and the first click would still race it.

## Consequences

- A first click reads the files it needs, so it can take longer than an empty answer did.
- The table must follow Roxen when its loader changes; the `ROXEN_HOME` test names the entries that broke.
- C functions and C modules have no Pike source and stay empty.
- The index cache format is 7, because tables now hold declarations the old ones missed.

## Evidence

- `tools/lsp-audit/cold-click-sweep.ts`, run as described in `docs/debugging.md`. Numbers are in the changelog.
- `tests/lsp/coldClickDefinition.test.ts`, `tests/lsp/coldClickRoxen.test.ts`.

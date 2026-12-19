# ADR 0044: Go to Definition binds names by Pike's rules, from source, on demand

**Date**: 2026-12-19
**Status**: Accepted
**Relates to**: ADR 0031 (index open files only)

---

## Context

Several releases reported Ctrl+click fixed on Roxen code. Measured the way a user clicks (built server over stdio, empty cache, one file open, no wait), 0.9.3 answered nothing on 49,607 of 185,575 clicks in Roxen 6.1. 178 more answered only when asked again.

The causes were of four kinds:

- **Names the server did not know.** Roxen's loader makes `RequestID`, `report_debug`, `roxen` and about 100 others global with `add_constant()` before it compiles anything else. Pike's own `master.pike` does the same for `error` or `basename`.
- **Receivers it could not type.** `id->conf->query_name()` needs the type of every step, each declared in another file.
- **Files not indexed yet.** The index holds open files only (ADR 0031), and indexing one file empties the tables of the files that depend on it. A resolver that read the index directly lost the first click.

- **Headers that were lost after the first click.** Opening a file indexes its headers and then theirs, and each of those empties the header that includes it. The opened file was rebuilt while `module.h` was empty, without its macros, and stayed so until the next edit. On an idle machine this cost about 100 more clicks than on a busy one.

Binding order, checked with Pike 8.0.1116: local scopes, inherited, imported, `add_constant()` globals, then the module path.

## Decision

One resolver binds a name at a place in that order (`nameBinding.ts`). One typer follows an expression through declared types, initializers, calls, casts, indexing and macros (`expressionType.ts`). Both read other files only through `liveSymbolTable()`. A file the index does not hold is read as an outline: its declarations, without function bodies, parameters, comments and references (`fileOutline.ts`). Steps and depth are bounded.

A file's symbol table is built only after the headers it includes have theirs (`includePreparation.ts`), so the names merged from headers, which completion and highlighting read, do not depend on timing either.

When the receiver's type is unknown, the answer is nothing.

The loader's names are a table in `roxenLoaderGlobals.ts`. It applies to files in the Roxen tree and to files that carry a Roxen module marker. A test checks each entry against a real tree when `ROXEN_HOME` is set.

## Alternatives considered

- **Jump to the only declaration with that spelling.** It would fill about 10,000 of the empty answers at once, and many wrongly: `destruct` is C code, not the function in `throttler.pike`. A wrong answer costs the reader more than none.
- **Extend `typeResolver.ts`.** It works from type names inside one table and falls back to names, so each new shape of receiver needed its own case. It stays as the fallback for completion and hover, and for accesses the new typer does not answer.
- **Read `add_constant()` calls from the loader's source.** The calls loop over `indices()`, rename, and sit behind `#if`; following them means running the loader. The one wholesale export, `prototypes.pike`, is read from source.
- **Index each file a click reads in full.** The first version did. A sweep of all clicks took 1,023 s instead of 347 s, most of it parsing the bodies of five files in `base_server/`.
- **Ask Pike.** Compiling a Roxen module needs a running Roxen, and instantiating it runs its code.
- **Index the workspace at startup.** ADR 0031 removed that for its cost, and the first click would still race it.

## Consequences

- A first click reads the files it needs. An outline costs a fifth of a full table or less, because function bodies are most of Roxen's text.
- An outline never enters the index. References, rename and call hierarchy read bodies, and would take a table without them for the whole file. The background walk still indexes what the open file depends on in full.
- What the Pike worker could not answer is not asked again until files or module paths change.
- The table must follow Roxen when its loader changes; the `ROXEN_HOME` test names the entries that broke.
- C functions and C modules have no Pike source and stay empty.
- The index cache format is 8, because tables now hold declarations the old ones missed.

## Evidence

- `tools/lsp-audit/cold-click-sweep.ts`, run as described in `docs/debugging.md`. Numbers are in the changelog.
- `tests/lsp/coldClickDefinition.test.ts`, `tests/lsp/coldClickRoxen.test.ts`.

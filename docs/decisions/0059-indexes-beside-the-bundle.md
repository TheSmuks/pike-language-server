# ADR 0059: The indexes of Pike's library are files beside the server

**Date**: 2026-12-25
**Status**: Accepted

---

## Context

The server reads four indexes at startup (`server/src/data/*.json`, 3 MB): the documentation of Pike's library, the built-in functions and the Roxen API. esbuild turned them into object literals inside `server.mjs`, which was 4.6 MB for 1.6 MB of code.

That cost memory twice:

- V8 keeps the source of a program. One character outside Latin-1 makes it store two bytes for each, and 60 arrows, dashes and ellipses in comments did: 8.8 MB of source.
- Compiling the literals takes 16 MB outside the V8 heap for a moment. The C library gives that back to the system only when nothing was allocated behind it. The same code measured 86 MB or 102 MB after the start, by what else the program did. The diagnostics of #393 moved it from one to the other, and `performance` failed at 1.084 of the base.

## Decision

The esbuild builds write the indexes beside the bundle (`--loader:.json=file --asset-names=[name]`). `server/src/bundledData.ts` is the only module that imports them. It reads each file once, or takes the value where Bun imports it: in the tests and in the single-file programs.

The WASM files are beside the bundle already, so a copy of `server.mjs` alone never worked.

| Session on `corpus/files`, medians of five | main d0fb62f | #393 before | #393 with this |
|---|---|---|---|
| Peak memory (RSS) | 148 MB | 150 or 166 MB | 145 MB (0.980) |
| Peak heap | 44.0 MB | 50.7 MB | 40.4 MB (0.918) |
| Heap after a forced collection | 29.6 MB | 30.7 MB | 24.4 MB (0.824) |
| CPU time | 1,560 ms | 1,660 ms | 1,590 ms (1.019) |

The standalone archive and the npm package shipped the files next to the bundle before too, unused. All four packages pass `scripts/check-distributions.sh`.

## Alternatives considered

- **The indexes as text in the bundle, for `JSON.parse`.** 156 MB, but 36 MB of heap after a collection, because the text is there twice.
- **The same, with comments taken out so that the source is one byte per character.** 147 to 150 MB, and 31.3 MB of heap, more than main.
- **Only making the source one byte per character.** Saves 5 MB, and the 16 MB still come and go by chance.

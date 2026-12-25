# ADR 0052: A diagnostic's code names its rule

**Date**: 2026-12-25
**Status**: Accepted

---

## Context

The code of a compiler message was `P2` and the line number: line 6 gave `P20006`, and three different messages on line 8 shared `P20008`. The code of a syntax error was `P1` and its place in the list. Only the lint rules had codes that meant something, `P3001` to `P3005`, and nobody could know what (#284).

An editor shows the code beside the message and lets the user open it. A filter, a setting or a suppression comment needs it to say the same thing tomorrow.

## Decision

**A code is a kebab-case name for what is wrong**: `undefined-identifier`, `bad-argument-type`, `unused-local`. All codes are in `server/src/features/diagnosticCodes.ts`. Names, numbers, types and lines in a message are its parameters and never part of the code. Severity is not part of it either.

**A family of messages is what one format string of the compiler prints**, or a few that report the same mistake. The patterns come from the C sources of Pike 8.0.1116 (`language.yacc`, `las.c`, `pike_types.c`, `cpp.c`, `preprocessor.h`, `lexer.h`, `program.c`, read at the tag on GitHub). A family has a code only when `pike` printed it here: from the corpus, from Pike's own `lib/`, or from a small program written for it.

**The server and the compiler share a code when they find the same thing.** "Unused local variable x." from Pike and "Variable 'x' is unused" from the server are both `unused-local`.

**A line that continues another message has no code of its own.** `Index   : "x".` is part of the message before it ([0053](0053-one-mistake-is-one-diagnostic.md)).

**A message of no known family is `pike-error` or `pike-warning`.** A compile-time assertion (`_Static_assert`) prints any text its author wrote, so it stays there.

**`codeDescription.href` points to `docs/diagnostics/<code>.md` on the `main` branch on GitHub.** Each page has the message, what it means, a program for which `pike` prints it, and the corrected program. The server sends the link to a client that announced `codeDescriptionSupport`, as it sends tags to one that announced `tagSupport` with that tag. LSP allows both only then.

**A code and its page are never renamed or removed.** Released servers link to the page on `main`, and settings and comments of users hold the code. A code that is no longer sent keeps its page, with a note.

The retired codes: `P1xxx` → `syntax-error`, `missing-token`, `unexpected-end-of-file`; `P2xxx` → the compiler codes; `P3001` → `unused-local` and `unused-private`; `P3002` → `unused-parameter`; `P3003` → `unreachable-code`; `P3004` → `missing-return`; `P3005` was never sent.

## What keeps it true

`tests/tooling/diagnosticCodes.test.ts`:

- Every code has a page and every page a code, and the index is generated from the pages (`bun run scripts/diagnostics-index.ts`).
- `pike` prints the quoted message for the example of each page, and compiles the corrected one. The server publishes a diagnostic with the code of the page for the example.
- The programs of `tests/fixtures/mistakes.ts`, which made a review find defects, have no generic code.
- On the corpus and in the goldens no code is a number, none is generic, and one message has one code.
- The families on the corpus, which `tools/lsp-audit/diagnostics-sweep.ts` reads from the wording without this table, match the codes one to one (`tools/lsp-audit/diagnostic-families.json`).

`bun run audit:diagnostics --root <dir>` prints the same table for any tree. Pike's `lib/` had 10 generic codes among 98 compiler messages before `unequal-replace` was added, and has none now.

## Alternatives considered

- **Numbers with a meaning** (`P2101`). Every reader has to look them up, and the ranges fill unevenly.
- **The message with its parameters removed as the code.** It changes with every wording change in Pike, and is too long for a comment.
- **Pages in the wiki or on GitHub Pages.** The wiki is not part of a pull request, so a code could arrive without its page. GitHub Pages would be a site to run. Files in the repository are checked by the same test as the code.
- **A link to the page at the release's tag.** Development builds have no tag, and corrections would not reach users of older releases.

## Consequences

- A script that matched `P20006` or `P3001` finds nothing now. No client could rely on the first, and the changelog names the replacements of the second.
- A new message in a later Pike release shows as `pike-error` or `pike-warning` until the table knows it.

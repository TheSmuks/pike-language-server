# ADR 0053: One mistake is one diagnostic

**Date**: 2026-12-25
**Status**: Accepted

---

## Context

Pike prints more than one message for most mistakes:

```
$ pike a.pike
a.pike:2:Undefined identifier foo.
a.pike:2:Calling a void expression.
```

Some of the lines continue the one before (`Expected: int.`, `Opening '{' was here.`). Others are errors of their own that exist only because of the first: an unknown name has no type, and a parser that lost its place misses a `;`, a `)` and the end of the file. The server joined `Expected:` and `Got:` to their message and published the rest as separate problems. On the corpus, 10 lines carried 19 such extra messages; the user fixes one mistake and sees four entries go.

## Decision

**Lines that continue a message are joined to it in the order Pike prints them**, in `Common.pike`, before the messages are sorted by line. Only that order tells what such a line belongs to.

**A message that follows from another becomes related information of it.** `diagnosticFolding.ts` has the table: which code follows after which, on the same line. Two messages of the parser, `Missing ...` and `Unexpected end of file.`, may stand on the next line, because the parser looks for a place to go on. A message folds only into one that `pike` printed earlier.

**The types stay in the message.** `Expected: int` and `Got: string` are what the user needs to fix a type error, some clients never show related information, and the quick fixes read them.

**A client that does not announce `publishDiagnostics.relatedInformation` gets the same lines at the end of the message**, with the line number when they are about another place. This is done in one place, `publishable()`, and covers the lint rule for unreachable code too, which used to send related information to everyone.

**"Opening '{' was here." points to the brace.** The line Pike gives with it is the one it had read by then, often the last of the file (seen with 8.0.1116). The server looks for the innermost brace that is still open.

**A repeated message about the same place is dropped.** Pike checks some expressions twice.

**A deprecated use is one warning on the name.** Pike says "Calling a deprecated value." and "Using deprecated int value.", up to ten times for one line, and never which name. The server knows the names, so on a line where both speak each name gets Pike's warning as "`old` is deprecated.", and the first one holds Pike's words. Where Pike is silent, because only `//! @deprecated` says so, the use is a Hint. A second use on that line that only Pike could resolve is not marked.

## What stays separate

- Two unknown names on one line. Each is a mistake.
- Every unused name. Each has its own place.
- A follow-up on another line, such as the uses of a variable whose declaration failed. Pike does not say what caused them, and a guess would hide real errors.

## Alternatives considered

- **Drop the follow-ups.** Shorter, but a wrong entry in the table would then hide an error. As related information it is still there.
- **Fold every message on a line into the first.** It needs no table, and it hides the second of two real mistakes on one line.
- **Put the types into related information too.** The VS Code problem list would be shorter, and Vim, Helix and Emacs users would lose the types.

## Consequences

- `bun run audit:diagnostics`: lines with more than one compiler message about one mistake, corpus 10 → 0. Pike's `lib/` 19 → 0; one line there has two messages, about two names. The codes `void-call`, `void-assignment` and `unexpected-end-of-file` no longer occur on the corpus: each was a follow-up.
- `tests/lsp/oneMistake.test.ts` compiles 13 programs with `pike` and checks that one diagnostic carries every line of its output, with and without related information.
- A new follow-up of a later Pike release shows as a separate diagnostic until the table has it.

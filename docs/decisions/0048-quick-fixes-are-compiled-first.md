# ADR 0048: A quick fix is offered only after Pike compiled it

**Date**: 2026-12-24
**Status**: Accepted

---

## Context

Two of the three compiler quick fixes never fired. Their patterns expected messages Pike does not print, and their tests fed them the same invented messages (#276). Repairing the patterns alone would have replaced dead fixes with wrong ones: the arity fix inserted the word `mixed`, and an import helps only if the module really brings the name in.

A fix for a compiler message is a guess: the nearest spelling, a module that has the name, a value for a missing argument. The server cannot decide from the text whether the guess is right. The compiler that raised the message is running beside it.

## Decision

**Compile the edited text before offering the fix.** Producers (`quickFix*.ts`) recognise a message and propose edits. `quickFixVerify.ts` compiles the document with and without the edits, with the same paths and unsaved dependencies as the diagnostics. The message must occur less often afterwards, and no error may occur more often. Otherwise the fix is not offered.

**Errors Pike had not reported yet are not held against a fix.** Pike stops after 21 errors. When it did, errors after the last reported line are ignored; the worker says so with `truncated`.

**A guess never runs code.** Pike refuses to evaluate functions with side effects in constants, enums and case labels. It does call the function in a `static_assert` or `_Static_assert`. In a file that has one, only the fixes with one right answer are offered (unused variable, renamed keyword).

**`source.fixAll` applies only the fixes with one right answer.** Editors run it on save, and a nearby spelling is a choice.

**Missing arguments need snippet support.** The values are placeholders to type over. A client that does not announce `snippetEditSupport` and `documentChanges` gets no such fix, because `0` left behind compiles and is wrong.

## Alternatives considered

- **Decide from the symbol table and the bundled index.** Fast, but the server does not type-check, so a spelling with the wrong type or an import that does not help would still be offered.
- **Compile in `codeAction/resolve`.** Cheaper, but the menu would list fixes that then turn out not to work.

## Consequences

- A request compiles the file once, plus once per proposal, at most 16 proposals. Results are kept while the document stands still. Measured in process: 2 to 4 ms on a corpus file, about 0.2 s on 1,000 lines and 1 s on 5,000 lines the first time, 15 ms when repeated.
- Without Pike, or with trust off, there are no quick fixes. There are no compiler messages to fix either.
- A file with an error in a declaration can hide errors in function bodies until it is fixed. A fix that uncovers them is not offered, although it is right.

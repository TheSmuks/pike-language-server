# ADR 0051: The type of an expression comes from the compiler, at its place

**Date**: 2026-12-25
**Status**: Accepted
**Supersedes**: the `typeof_()` parts of ADR 0019

---

## Context

The worker had a `typeof` request for what the syntax tree cannot type. It never answered (#233): it kept the result only if it was a string, and `typeof` gives a type value. Its wrapper compiled `typeof(expression)` as a constant at the end of the file, where locals and parameters do not exist. One of its four callers passed the document's URI as the source. It also rejected expressions with a quote in them and a list of "dangerous" names, which protected nothing: the source beside the expression was compiled unchecked.

The compiler does know the type of every expression, and it evaluates the condition of a `_Static_assert` while it compiles.

## Decision

**The probe is compiled where the expression stands.** `typeProbe.ts` replaces the expression by `(lambda(){_Static_assert(__pike_lsp_type(typeof(EXPRESSION)),"");})`. worker.pike defines `__pike_lsp_type` during that compile and receives the type value. `typeof` does not evaluate its argument, so the expression is typed and not run. Line numbers do not move.

**A function in place, not a statement in front.** Both were tried on Pike 8.0.1116. A statement breaks `if (x) … else …` without braces, is a syntax error at file and class scope, and cannot see the variables of a loop's head or of an earlier declarator. The function works in all of them.

**The server writes the probe, the worker compiles.** The worker sees UTF-8 bytes, where a column counts something else.

**Members come from the type value**, without an instance: `(program)type`, then `_describe_program`. For an array they are those of its elements, because `->` maps over them. A mapping has none: `->` looks up a key. Nor has a directory module, whose type is a class of Pike's master.

**The answer says which kind it is**: `typed` (where `mixed` means the compiler does not know either), `failed` with the first error, or `timedOut`. An unavailable or untrusted Pike throws `PikeUnavailableError`, as for every request.

**The trust gate covers it.** Compiling runs the file's compile-time code, exactly as diagnostics do (ADR 0046). The request goes through the worker's `start()`, which asserts the gate. The filter for dangerous names is gone.

**Answers are kept in the worker's client**, at most 512 and 8 MB. The key is a hash of the file name and the source with the probe in it, which stands for source, position and expression. Errors are kept too. What the source uses is not in the key, so a diagnose, a changed file and a stopped worker empty the cache. Timeouts are not kept.

## Alternatives considered

- **Read the type from a deliberate error message.** `_Static_assert(0, sprintf("%O", typeof(e)))` gives the text but no type value, so no members. The tests use it as their second opinion.
- **Repair the `typeof` request.** File scope has no locals, which are what is asked about.
- **Several expressions in one compile.** An error in one expression keeps the compiler from all that follow, so they would have to be asked again one by one. Nothing asks for more than one yet.

## Consequences

- An error that Pike reports before the expression leaves it without an answer: any error above it, and a syntax error, a missing include or an unknown inherit anywhere.
- `typeof(list[*]->f())` is the type for one element. Pike 8.0.1116 refuses that expression in a program ("[\*] not supported here"), so there is no right answer to give.
- Signature help lost its type callback. Nothing read it.

## Evidence

`tests/lsp/typeAt.test.ts`: the nine expressions of audit finding `C1-type-at-position`, with expected types printed by `pike`. Typed correctly: 0 of 9 with `typeof`, 9 of 9 with `typeAt`.

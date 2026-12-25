# ADR 0051: The type of an expression comes from the compiler, at its place

**Date**: 2026-12-25
**Status**: Accepted
**Supersedes**: the `typeof_()` parts of ADR 0019

---

## Context

The worker had a `typeof` request for what the syntax tree cannot type. It never answered (#233): it kept the result only if it was a string, and `typeof` gives a type value. Its wrapper compiled `typeof(expression)` as a constant at the end of the file, where locals and parameters do not exist. One of its four callers passed the document's URI as the source. It also rejected expressions with a quote in them and a list of "dangerous" names, which protected nothing: the source beside the expression was compiled unchecked.

The compiler does know the type of every expression, and it evaluates the condition of a `_Static_assert` while it compiles.

## Decision

**The probe is compiled where the expression stands.** `typeProbe.ts` replaces the expression by `(lambda(){_Static_assert(__pike_lsp_type(typeof(EXPRESSION)),"__pike_lsp_type");})`. worker.pike defines `__pike_lsp_type` during that compile and receives the type value. `typeof` does not evaluate its argument, so the expression is typed and not run. Line numbers do not move.

**A function in place, not a statement in front.** Both were tried on Pike 8.0.1116. A statement breaks `if (x) … else …` without braces, is a syntax error at file and class scope, and cannot see the variables of a loop's head or of an earlier declarator. The function works in all of them. One name means something else in it: `this_function`. An expression with that name, also from a macro, is not typed.

**The worker looks at the preprocessed text before it compiles.** It calls `cpp()` and `compile()`, which is what `compile_string()` does: on the 81 files of `corpus/files` and 151 modules of Pike's library both give the same messages. In between it checks that the brackets of the expression balance. A macro whose text closes more than it opens could end the probe and put code of its own behind it, which the compiler would evaluate. Such an expression is not typed.

**The server writes the probe, the worker compiles.** The worker sees UTF-8 bytes, where a column counts something else.

**Members come from the type value**, without an instance: `(program)type`, then `_describe_program`. For an array they are those of its elements, because `->` maps over them. A mapping has none: `->` looks up a key. Nor has a directory module, whose type is a class of Pike's master. An answer lists at most 2,000 members and 400,000 characters of names and types, because the server takes a response of 1 MB. When it leaves some out it says `truncated: true`.

**The answer says which kind it is**: `typed` (where `mixed` means the compiler does not know either), `failed` with the first error, or `timedOut`. An unavailable or untrusted Pike throws `PikeUnavailableError`, as for every request.

**The trust gate covers it.** Compiling runs the file's compile-time code, as it does for diagnostics (ADR 0046). Typing an expression adds nothing to what runs: calls, constructors, lambdas called in place, overloaded operators, casts and splices in it are not evaluated. The request goes through the worker's `start()`, which asserts the gate. The filter for dangerous names is gone.

**Answers are kept in the worker's client**, at most 512 and 8 MB. The key is a hash of all that is sent: the file name, the source with the probe in it (which stands for source, position and expression), the paths, and the texts of the open files the source uses. Errors are kept too. Files on disk are not in the key, so a diagnose, a changed file and a stopped worker empty the cache. Timeouts are not kept.

**A dependency is compiled again only when it changed.** The worker remembers the text it last compiled each one from. It starts at the first that differs and does all that follow, because the list is leaf-first. Files on disk count as changed when the server says so (`files_version`). A diagnose still refreshes all of them.

**The compiler is asked only where the source has no answer.** Every question is a compile.

| Feature | When it asks | What it asks about |
|---|---|---|
| Hover on a variable of this file | its declared type is `mixed` or a bare `object`, `array`, `mapping`, `multiset`, `function` or `program` | its initialiser, not the variable: that is `mixed` for the compiler too |
| Hover on a member name, bracket, arrow or operator | no other source has a hover | the expression up to there |
| Completion after `->` or `.` | the engine of ADR 0047 has no member, in the file as it is and in the repaired one | the receiver; for a vague variable its initialiser, or what `foreach` iterates over |

The declared type stays, and the other is labelled "Inferred from the initialiser", because a later assignment may store something else. Hover says nothing for `mixed`, for `0` and for empty containers. It names classes as the source does: `Conf` for `{ Conf = object(implements main.pike()->Conf) }`.

**The bodies of the other functions are left out** (`outlineText`, as in ADR 0047). An error in one of them would silence the probe, and they take time to compile. Their directives stay, because the preprocessor does not know functions: a `#define` or `#undef` in a body holds for all that follows and can change the type.

**So a question can run a compile-time assertion that the diagnose of the same file does not reach.** Pike stops evaluating at the first error. When that error is in the body of a function above, diagnostics stop there. The compile for hover leaves that body out and goes on to the assertions behind it, in the body around the expression and at class level. The code that runs is the document's own, behind the same trust gate, and it runs in a diagnose as soon as the error is corrected. The README and `docs/other-editors.md` say so. The other way round, assertions in the bodies left out do not run.

**Completion does not ask what has no answer.** To the compiler a `mixed` variable is `mixed` too, so a parameter, a variable without an initialiser and whatever is looked up in one (`args->x->`) cost nothing. Nor do numbers, strings and mappings. The name being typed is replaced by `x` in the compiled text, so every letter of it asks the same question.

A variable that `foreach` fills has the members of the array's elements. For any other object it has none: `foreach (Stdio.FILE(path); int n; mixed line)` gives strings, and Pike types the values of a file, an `ADT.List`, an iterator and a class with `_get_iterator` as `mixed`.

**A request waits 500 ms at most.** Then hover shows the declaration alone, and a completion list is marked incomplete, so the editor asks again. The compile goes on and its answer is kept, so whoever asks next has it. **A text of more than 200,000 characters is not compiled.** Without its function bodies a file is far shorter. One whose braces do not balance, as with an `#if` that opens what an `#else` opens again, keeps them all (#315).

**Replacing the worker loses no question.** It is replaced after 100 requests, which hovers reach soon, and that rejected whatever it had not answered. Type queries count like any other request, because each leaves a compiled program's memory behind. The replacement waits until nothing is under way.

An automap that Pike refuses, as in `mixed d = list[*];`, is not asked about: `typeof` would answer for one element.

**Roxen code is not asked about**, by the same test as diagnostics (`roxenOrigin` is `own`, ADR 0050). An ordinary file beside it is.

## Alternatives considered

- **Read the type from a deliberate error message.** `_Static_assert(0, sprintf("%O", typeof(e)))` gives the text but no type value, so no members. The tests use it as their second opinion.
- **Repair the `typeof` request.** File scope has no locals, which are what is asked about.
- **Several expressions in one compile.** An error in one expression keeps the compiler from all that follow, so they would have to be asked again one by one. Nothing asks for more than one yet.

## Consequences

- An error that Pike reports before the expression leaves it without an answer: any error above it, and a syntax error, a missing include or an unknown inherit anywhere.
- `typeof(list[*]->f())` is the type for one element. Pike 8.0.1116 refuses that expression in a program ("[\*] not supported here"), so there is no right answer to give. Hover shows nothing for `list[*]` before `->` or alone.
- Signature help lost its type callback. Nothing read it.
- A chain that starts at a vague variable has no members even when the initialiser has a type: `mixed a = (x + y)[0]; a->f()->`. The probe would have to stand at the initialiser with the chain behind it.

## Evidence

`tests/lsp/typeAt.test.ts`: the nine expressions of audit finding `C1-type-at-position`, with expected types printed by `pike`. Typed correctly: 0 of 9 with `typeof`, 9 of 9 with `typeAt`. The same file pins with a marker file what is not evaluated, the bounds of the cache and of the member list, and when a dependency is compiled again.

`tests/lsp/hoverCompilerType.test.ts`: hover on seven vague declarations and on eleven expressions, against the types `pike` prints.

`tests/lsp/completionCompilerFallback.test.ts`: nine receivers, each typed in five ways, against `indices()` of the running program. `tests/lsp/workerQueue.test.ts`: order and withdrawal.

`completion-parity-sweep.ts` also counts accesses where neither definition nor completion has an answer. In 1,500 accesses of Pike's own library (`--root <pike>/lib/modules --sample 1500 --seed 280`) that is 437 → 418. Of the 418, 336 start at a variable that nothing gives a type. The compiler was asked about 82: it says `mixed`, a bare `object`, a mapping or another type without members to 53, and cannot compile 29, most of them behind an `#if` or in a macro. Those compiles took 9 ms at the median, 82 ms at p95 and 122 ms at most.

A 3,000-line file, 12 rounds, a new receiver each time so that nothing is cached:

| Completion, median / slowest | Before | After |
|---|---|---|
| the engine has the type, code finished | 99 / 113 ms | 93 / 102 ms |
| the engine has the type, half-typed | 133 / 159 ms | 128 / 171 ms |
| only the compiler has it, finished | 98 / 107 ms, no members | 102 / 120 ms, members |
| only the compiler has it, half-typed | 153 / 195 ms, no members | 151 / 202 ms, members |

An editing session in Roxen (`tools/perf/session-probe.mjs`), three runs of each build, alternated: 8,443 → 8,320 ms of CPU on average, where single runs of one build differ by 2,000 ms.

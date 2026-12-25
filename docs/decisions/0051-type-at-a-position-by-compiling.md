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

**Answers are kept in the worker's client**, at most 512 and 8 MB. The key is a hash of all that is sent: the file name, the source with the probe in it (which stands for source, position and expression), the paths, and the texts of the open files the source uses. Errors are kept too, and timeouts, because asking again would hang again and end another process. Files on disk are not in the key, so a diagnose, a changed file and a stopped worker empty the cache.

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

**The worker has one request at a time** (`pikeWorkerQueue.ts`). The next is written when the last is answered. Until now each was written to the pipe at once. The worker reads the pipe in order, so an urgent request could not overtake a compile, nor could a cancelled one be left out.

- Hover and completion go before diagnostics, but hold them back for 50 ms at most (`backgroundWaitMsMax`), plus the compile that runs then. Otherwise a moving pointer keeps diagnostics away for as long as it moves.
- The 50 ms count from when the diagnose was queued, or from when the last one was done, whichever is later. So quick requests that wait together stay together, a slow one hands over at once, and in a crowd of diagnoses hover still waits only for the one that runs.
- The start of a process does not count towards them. It takes longer (91 ms measured), and a hover at the 100th request would wait for a diagnose too.
- The time limit of 5 s begins when a request is sent. When it began in the queue, a request that never got its turn ended a healthy process and was reported as a compile that took too long.
- A process that hangs or dies takes only the request it had with it. What waited goes to the next one.
- A question that nobody waits for any more stays in the queue only until the next such question.

**Replacing the worker loses no question.** It is replaced after 100 requests, which hovers reach soon, and that rejected whatever it had not answered. It now happens between two requests. Not counting type queries was the other way: but each leaves a compiled program's memory behind, which is what the limit is for.

An automap that Pike refuses, as in `mixed d = list[*];`, is not asked about: `typeof` would answer for one element.

**Roxen code is not asked about**, by the same test as diagnostics (`roxenOrigin` is `own`, ADR 0050). An ordinary file beside it is.

## Alternatives considered

- **Read the type from a deliberate error message.** `_Static_assert(0, sprintf("%O", typeof(e)))` gives the text but no type value, so no members. The tests use it as their second opinion.
- **Repair the `typeof` request.** File scope has no locals, which are what is asked about.
- **Another order in the queue** (numbers under Evidence). A diagnose that goes first once it has waited since it was queued: in a crowd all have waited, so each hover gets a compile put before it. Counting from the edit is that rule with 0 ms, since the debounce of 500 ms has passed by then. Strict turns: a hover that needs two requests, its autodoc and a type, pays with a compile between them. First come, first served: a hover waits for every diagnose before it.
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

What it costs. CPU is that of the server and of every Pike process it started. The builds ran in turn:

| 32 library files, two runs each | Before | After |
|---|---|---|
| completion (356), median / p95 | 1.0, 0.8 / 6.6, 5.2 ms | 1.4, 1.4 / 7.3, 8.2 ms |
| completions with an answer | 211 | 224 |
| completion, CPU | 850, 680 ms | 1,230, 1,260 ms |
| hover (338), median / p95 | 0.9, 0.8 / 4.8, 4.5 ms | 2.7, 2.9 / 8.1, 7.9 ms |
| hovers with an answer | 155 | 257 |
| hover, CPU | 530, 560 ms | 1,390, 1,380 ms |
| whole run with opening and diagnosing, CPU | 7,310, 6,500 ms | 8,880, 8,710 ms |

The whole run costs a fifth to a quarter more CPU: 27 % in these runs, 21 % over all five pairs measured. The requests themselves cost twice as much, 1,310 → 2,630 ms on average, about half of the increase in Pike and half in the server. The rest of the whole run differs by less than two runs of one build do. An editing session in Roxen (`tools/perf/session-probe.mjs`) shows none of this: it asks nothing about Roxen code, and it counts the server process alone.

`tools/perf/library-requests.mjs` measures this table. Run again from the final branch, three alternated runs on a busier machine: 9,390 → 11,583 ms for the whole run (+23 %), 1,903 → 3,577 ms for the requests. What to do about it is #384.

**Who waits for the worker** (`tools/perf/worker-wait.ts`). Every compile takes a set time. The error is typed while the pointer moves over code that needs a compile per place; the time runs from the edit and includes 500 ms of debounce. "Busy" is one request after the other while three diagnoses are always waiting. Median of three runs, all builds at the same time:

| Compiles of 150 ms | Before G4 | 1,000 ms since queued | **50 ms held back** | 100 ms held back |
|---|---|---|---|---|
| error shown, median / slowest | 504 / 512 ms | 1,578 / 1,650 ms | **619 / 661 ms** | 642 / 832 ms |
| diagnose behind two compiles, median / slowest | 240 / 301 ms | 1,084 / 1,144 ms | **136 / 196 ms** | 180 / 240 ms |
| hover while busy, median / p95 | 1 / 3 ms, no type | 79 / 144 ms | **79 / 144 ms** | 80 / 145 ms |
| completion while busy, median / p95 | 2 / 6 ms, no members | 79 / 146 ms | **79 / 144 ms** | 79 / 143 ms |

| Compiles of 400 ms | Before G4 | 1,000 ms since queued | **50 ms held back** | 100 ms held back |
|---|---|---|---|---|
| error shown, median / slowest | 509 / 529 ms | 1,777 / 1,834 ms | **829 / 944 ms** | 947 / 1,009 ms |
| diagnose behind two compiles, median / slowest | 640 / 802 ms | 1,205 / 1,370 ms | **281 / 441 ms** | 319 / 482 ms |
| hover while busy, median / p95 | 2 / 6 ms, no type | 181 / 352 ms | **181 / 355 ms** | 183 / 364 ms |
| completion while busy, median / p95 | 5 / 14 ms, no members | 183 / 353 ms | **236 / 353 ms** | 183 / 353 ms |

Before G4 hover never asked the compiler, so an error waited for nothing but its debounce. Now it can come behind a compile that has begun, which nothing interrupts: at 400 ms that alone puts the slowest above 900 ms.

Both rules with other waits, one run of 12 hovers and 12 completions each, before the start of a process was left out:

| Waited since queued | Error shown, 150 / 400 ms compiles | Hover while busy, p95, 150 ms | Hovers with a type while busy, 400 ms |
|---|---|---|---|
| 0 ms | 631 / 589 ms | 491 ms | 0 of 12 |
| 150 ms | 781 / 980 ms | 447 ms | 0 of 12 |
| 300 ms | 920 / 968 ms | 452 ms | 0 of 12 |
| 500 ms | 1,073 / 1,372 ms | 145 ms | 0 of 12 |
| 1,000 ms | 1,570 / 1,791 ms | 143 ms | 11 of 12 |
| strict turns | 616 ms / not measured | 387 ms | not measured |

| Held back | Error shown, 150 / 400 ms compiles | Hover while busy, p95, 150 ms | Hovers with a type while busy, 400 ms |
|---|---|---|---|
| 0 ms | 623 / 604 ms | 253 ms | 5 of 12 |
| 50 ms | 630 / 833 ms | 144 ms | 10 of 12 |
| 100 ms | 655 / 938 ms | 144 ms | 11 of 12 |
| 150 ms | 766 / 963 ms | 141 ms | 11 of 12 |
| 300 ms | 912 / 972 ms | 146 ms | 11 of 12 |
| 500 ms | 1,089 / 1,329 ms | 201 ms | 11 of 12 |

50 ms is the shortest that costs hover nothing. With 0 ms an error shows 230 ms earlier behind compiles of 400 ms, and most hovers there lose their type.

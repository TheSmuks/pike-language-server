# ADR 0067: Flow typing in three bounded steps

**Date**: 2026-12-25
**Status**: Accepted
**Extends**: ADR 0047 (one engine for definition, hover and completion)

---

## Context

A Pike variable is often declared `object`, `mixed` or `mapping`, and the code around it says what it holds (#313). Until now the engine read three things: the declared type, a `@decl` comment, and the assignments to the variable in the same function, up to eight, in whatever order they run. The last is a guess:

| Program | Pike 8.0.1116 and 8.0.1956 | The server until now |
|---|---|---|
| `object o = Cat(); o = Dog(); o->` | a Dog | members of Dog and of Cat |
| `mixed o = Dog(); if (stringp(o)) o->` | a string | members of Dog |
| `Animal o = Puppy(); o->yip()` | runs | nothing for `yip` |
| `args->title = 1; args->` | a key | nothing |

Other servers use a control flow graph of the whole function (pyright, TypeScript, Sorbet) or turn each condition into ranges of source where it holds (Solargraph). All of them limit it: Sorbet narrows only local variables, because two calls need not return the same thing. Pyright drops what it knows about a captured variable that is assigned later, and does not narrow what is declared `Any`. Solargraph's ranges do not end at an assignment, so they can be wrong.

## Decision

Three steps, each with a bound. None is a data-flow engine: no graph, no fixed point, no types joined where paths meet. **Where a rule below does not hold, the server answers what it answered before.**

The steps read the syntax tree and the text of one function. They start no Pike process, so they work the same under `pike.trust: "syntaxOnly"`.

### How a place is read (`variableFlow.ts`)

The walk starts at the caret and goes up the tree to the block, function or loop that declares the variable. At each level it looks at the earlier siblings that spell the name, the nearest first. It collects the checks that hold and stops at the first assignment.

It looks at **local variables and parameters**. A member of a class can be changed by any call in between.

It gives no answer at all (not even a check) when:

- a lambda, a local function or a local class assigns the variable: any call may run it;
- the name is declared again further in;
- the code does not parse there (while a member name is typed, the repaired copy of ADR 0047 is read);
- a macro used there assigns it, or the name stands in the text of a `#define`;
- the variable is spelled more than 400 times, or its scope is longer than 200,000 characters. That is the limit on what is looked at: the work grows with the uses of one name, not with the statements of the function.

Most variables are passed on and asked for members, and nothing else. So the text from the declaration to the place is read first: without `x =`, `foreach (…, x)` or `…p(x)` in it there is no flow, and no tree is looked at. Of the places that remain, `x->` and `x[` only read the variable and are skipped.

### Step 1: the last assignment that dominates the caret

`x = E` counts when each path to the caret runs it and nothing assigns `x` in between:

- it is in the same block or an enclosing one, before the caret, and is not in a part that may be skipped: a branch, a loop's body, the right side of `&&` or `||`, an arm of `?:`, a `catch`;
- a conditional assignment between it and the caret ends the search without an answer, except in a branch that ends in `return`, `break` or `continue`, which does not reach the caret;
- the caret is in no loop that also assigns `x` and starts after `x = E`, because the next round brings that value to the caret;
- in a `switch`, no `case` label lies between;
- `+=`, `++`, `sscanf`, `[x, y] = …` and a `foreach` with a list of names assign something, and nothing here says what;
- under `#if`, it must stand in the same arm as the caret, or outside of all.

`foreach (list, x)` assigns the elements of `list`, and an initialiser is an assignment. When two paths assign different values the rule does not hold: an `object` then offers the members of both, as before.

The assigned value replaces the guess. Against a declared type that says something it counts only when it says more: an alternative of the declared type, a class that inherits from the declared one, or `array(Dog)` for `array`. Classes are compared as classes, not by name: `CacheEntry` in Roxen's cache.pike is one class at the top and another inside a class. When the assigned class is the declared one, the declaration stays, with the path it is written with. An assigned value with no known type (`x = 0`, `x = f()` for an `f` without a type) changes nothing. A declared type that is a module (`object(Stdio) o = Dog()`, which compiles and runs) is no class, so it says nothing against the class of the object.

**What flow says of a receiver is the last word on it.** Three later answers would otherwise contradict it, and stand back: the member that the symbol table bound to the first value when the file was read, the older resolver by type name, and the question to the compiler, which knows no flow. When flow finds the assignment but not its type, the compiler is asked for the type of the assigned expression rather than of the variable. A class that Pike implements in C (ADR 0064) is a value like any other: `o = Stdio.Buffer(); o->read` opens the page of that symbol.

One case is left to them: the variable still holds the value it was declared with, and that has no class here, such as `mixed o = Calendar.now()`. An `objectp(o)` then says no more than the declaration did, and the older resolver finds `o->timezone` through the module.

While a name is typed, an assigned expression with `this`, `this_object()` or `this_program` is not read, and the guess stands: the half-typed line can end the class or the function too early in the symbol table, and then `this` would be another object.

**Half a statement is finished before it is read** (`completionReceiver.ts`). An editor closes each bracket by itself, so what a user has is `return z ? see(o->|)`, with no `;` and no other side. The brackets after the caret are written anew, with what a `for`, `foreach`, `switch` or `?:` still needs. How many of the open brackets the lines below close is counted, up to the first statement that ends there, in at most 20,000 characters: a condition or an argument list that goes on stays whole. The statement below `while (o->|)` stays its body, since what it assigns reaches the caret in the next round.

### Step 2: a type check

`stringp`, `intp`, `floatp`, `arrayp`, `mappingp`, `multisetp`, `objectp`, `functionp`, `programp` and `callablep`, called with the variable alone. The check holds

- in the branch it guards: `if`, `while`, `for`, `?:`, and the right side of `&&`;
- after `if (!stringp(x)) return;`, also with `break` or `continue`.

`!` turns it round. `&&` gives both sides when true, `||` gives both when false; the other two cases say nothing. It ends at an assignment, like everything above.

A check that holds keeps the alternatives of the type that can pass. `mixed` becomes the checked type. One that fails removes them. That is exact for the seven value types and not for `functionp`, `programp` and `callablep` (a class is a program that can be stored as a `function`, and an array of functions is callable), so those three say nothing when they fail.

**An object whose class has `_is_type()` passes any check it likes**, checked with Pike. Such a class stays.

`error()` and `throw()` do not count as an exit: a class can inherit another function of that name. `Program.inherits()` and `object_program()` are not read. They would need the class in the condition to be bound first, and a comparison in both directions.

### Step 3: the keys a function already uses (`mappingKeys.ts`)

For a mapping, declared or narrowed, `args->` and `args["` offer the string keys this function reads or writes on the same receiver: `args->title`, `args["title"]`, and the keys of `args = ([ "title": … ])`. The receiver is a name or a chain of names (`id->misc`). The first name must be the same variable. Only the enclosing function is read, with its lambdas.

The list says which keys are **used here**, not which exist. The item's detail and the hover say so. After `->` only keys that are identifiers are offered; `args["` offers them all.

Hover on a key says how often the function uses it, links to the first use, and gives the value's type when that is declared. For a key that is used once it says nothing, for then there is nothing to say.

**Go to Definition answers nothing for a key.** This was built and taken out again. A key has no declaration, and what definition resolves, references must find: rename, references and definition agree on every use in the corpus because of that rule, and references does not follow a mapping's keys. The link in the hover leads to the same place and claims less.

At most 400 places are read in a function of at most 200,000 characters, and in a mapping literal at most 20,000 characters. Beyond the first two nothing is offered; a longer literal gives no keys.

`"` becomes a completion trigger. Outside of an index it answers an empty list.

### Rename and Find References do not use it

`ExpressionTyper` reads flow only when asked to (`flow: true`): Go to Definition, hover and completion. Rename, Find References and "Extract to variable" keep the declared types and the old guess, because a guess there is marked as one, and rename then refuses. So the three audits give the numbers they gave before.

## Alternatives considered

- **A control flow graph per function.** It would type the merge of two branches. What it adds are unions, which the old answer already gives for `object` and `mixed`. It would have to be built again after each letter typed.
- **Ask the compiler.** Pike 8.0 has no flow types: a `mixed` variable is `mixed` to it after any check.
- **Drop the old guess where the rule does not hold.** `if (a) o = Dog(); else o = Cat(); o->` would lose its answer, which is right.
- **The keys of the whole file, or of the callers.** Another function's mapping of the same name is another mapping.

## Consequences

- The members of a class that the variable no longer holds are gone.
- Definition can resolve a use that references does not list: `.first f = .both(); f->depth` in tests/fixtures/rename/member-of-another-parent, where the assigned object says more than the declaration. Rename still refuses there, with its reason. The use is listed in `reference-inverse-fixtures.json`; the corpus has none.
- The work grows in proportion to the text of the function. A function is read once for all the variables an expression names, its nodes are reached from above (the parser finds a parent by searching from the root), and a long evaluation lets other requests in every 20 ms. `tests/perf/requestGrowth.test.ts` holds this for 18 shapes of code: the first version blocked the server for seconds on one long word and on a long chain of `else if`.
- While a name is typed, `sscanf(o->` does not parse until its format is written, and keeps the guess. A list whose comma is missing below the caret gets one, and nothing else is repaired below that line.

## Evidence

Measured 2026-12-25 against `main` at 94e9bd6.

| What | `main` | with flow |
|---|---|---|
| `flow-typing-sweep.ts`, corpus: accesses with a missing or wrong answer | 8 of 72 | 0 |
| The same, 2,000 of 3,923 accesses of Roxen 6.1 (seed 313) | 1,364 of 1,691 | 2 |
| `completion-parity-sweep.ts`, 2,000 accesses of Roxen (seed 280): completion offers nothing | 775 | 317 |
| `flowTyping.test.ts`, judged by `pike` 8.0.1116 and 8.0.1956 | 50 of 125 pass | 125 |
| `mappingKeys.test.ts` | 11 of 28 pass | 28 |

The two that are left in Roxen: `drop_module.pike:62`, where the declared class and the assigned one have nothing to do with each other, so the declaration stands; and `sscanf(args->`, which does not parse until its format is written.

**Checked for wrong answers.** Every access that the two builds answer differently was read or judged, in 7,500 of Roxen and 5,000 of Pike's library (half-typed and finished):

- 156 places in Roxen where the type of the receiver changed, read against the source.
- 633 places in Roxen and 4,987 keys offered there: a script that shares nothing with the server found each key used on that receiver in that function.
- 157 places in Pike's library where the compiler gives the last assigned expression a type: none contradicts it.
- 4,283 of those Roxen accesses again, half typed with the brackets closed: no member offered that the finished line does not offer, where `main` did not offer it too.

This found six defects, each now a test: the two `CacheEntry`, the class with Pike's own path, `this` while typing, a parameter that hides a mapping of the file, `foreach (list, T x)`, and brackets that the editor has closed. After the fixes, 0 wrong.

**Cost.** `library-requests.mjs`, the fastest of six alternating runs of each request: p95 of completion 6.3 → 5.8 ms, of hover 10.7 → 11.0 ms. Medians: 1.1 → 1.4 and 2.5 → 2.7 ms. On Roxen, `session-probe.mjs`, twelve alternating pairs: p95 of completion 281 → 265 ms, of hover 194 → 196 ms. Right after a file opens, these answers wait for work in the background.

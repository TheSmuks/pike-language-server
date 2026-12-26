# ADR 0049: One search finds the uses of a name, and rename refuses what it cannot settle

**Date**: 2026-12-24
**Status**: Accepted
**Relates to**: ADR 0044 and 0045 (Go to Definition binds names by Pike's rules); replaces the search described in decision 0016

---

## Context

Rename, Find References and Go to Definition each had their own idea of what a name means. References read the `resolvesTo` that the symbol table recorded, then walked the files with an inherit or import edge to the declaration. Rename used a third path. The result, measured by the sweeps in `tools/lsp-audit`:

- Of 957 renames on the corpus, 88 changed what a program does or stopped it from running, and in 23 rename edited other places than references listed.
- Of the audit's 29 broken renames, 15 left the class name in an `inherit` clause, 10 left calls through a variable (`Leaf leaf; leaf->info()`), 3 renamed a function but not its overrides, and 1 rewrote `String.capitalize` along with a module's own `capitalize`.
- On a Roxen 6.1 sample, references missed 312 of 1,992 uses that Go to Definition resolves.

What Pike does, each point checked by running 8.0.1116:

- Functions, variables, constants and nested classes are all virtual. A member of a subclass with the same name replaces the inherited one, also for the ancestor's own code. Renaming one of them alone changes the program.
- A header included in the body of a class gives its names to that class, not to the file.
- `low::rate()` also finds an inherit called `low` in what the program inherits: the one with the fewest inherits in between, and of several the last. Only then the class around it is asked.
- A `private` member is not replaced by a subclass. A `private` member of a subclass does replace an inherited public one.
- `private int p` is not reachable as `x->p`, not even as `this->p`: the value is 0.
- A variable declared as `Base` can hold a `Derived`, and `b->only_derived()` runs.
- A macro name is replaced after an arrow too. `a->VAL` with `#define VAL real` reads `real`.
- `` int `size() `` is used as `x->size`.
- `x["name"]` reads the member `name` of an object.
- A header can use names that only the file that includes it declares. A header can also declare names, or hold the only use of one in a macro's body.
- Classes are virtual too: with `class Row` in `Base` and another in `Wide`, which inherits `Base`, the code of `Base` makes a `Wide` row and reads the members of that. So the members of the two `Row` are one member each.
- A string can name a member: `map(items, "cost")`, `compile_string("int g() { return helper(); }")`, `master()->resolv("Shapes.count")`.
- `indices(this)` and `this[name]` find a class's own members. Roxen finds the tags of a module by `glob("tag_*", indices(this_object()))`.
- Identifiers are not ASCII only: `länge` is one name.

## Decision

**One search, `occurrencesAt` in `occurrences.ts`.** Every name spelled alike in the indexed files is a candidate, the names in `inherit` and `import` paths included. Each is resolved by the code Go to Definition uses. It counts when it lands on the target.

**The target is a family.** `overrideFamily.ts` collects the members that override the one under the cursor, or that it overrides, through the inherits of all files, and those of classes that replace one another. Prototypes, `variant` functions and `#if` twins belong to it too.

**Three answers, not two.** A candidate is a use, is none, or is in doubt: `mixed x; x->name`, a macro body, a header that uses a name it does not have, a union in which only one class is ours, a variable that is assigned elsewhere, a declared type that does not have the member (`A a = C(); a->size`, where `C` has `size` from another parent). A doubt keeps its reason.

**One order.** The files are searched by name. The index holds them in the order in which reading them ended, and the same question then listed the same places in another order from run to run.

**Rename edits exactly the uses references lists, or refuses.** It refuses

- when there is a doubt, and lists up to ten of the doubtful places. For a receiver without a type it says that declaring the type makes the rename possible;
- when a string can name the member: `x["name"]`, the argument of a function of Pike that indexes with it, the name alone in a string of a file that has the program, or a word of a longer string where such a file compiles or resolves strings;
- when the name is in a macro argument that the macro uses as a name, or in text the parser could not read;
- when a class of the family looks up its own members and can mean this one;
- when Pike calls the function by its name (`create`, `main`, `_sprintf`, `_iterator_next`; `namesPikeCalls.ts`);
- when it overrides a library's member, or is a builtin that some use can mean;
- when the program registers it with `add_constant("report_debug", report_debug)`, or Roxen's loader does: the string stays, and Pike then says `Undefined identifier` in every other file;
- when the classes inherit deeper than 64 levels: what is above was not read;
- at a use that nothing in the workspace declares.

`prepareRename` gives the same reason, so the editor shows it before asking for a new name.

**The new name is looked up both ways** (`newNameRefusal.ts`, #301). Rename is refused

- when the new name, at a place where the old one is used, reaches a declaration at least as near;
- when a place that has the new name already would reach the renamed declaration. This covers a use of a builtin or module, and `x->name` on an object that has no such member yet, or, in a file that has the program, on one of unknown type;
- when the same block, class, base class or subclass declares it;
- when it is a macro in reach, or the renamed thing is a macro and the name stands anywhere in its reach. A name in a macro's text is looked up where the macro is used;
- when Pike calls a function of that name, or a class finds its members by name and would find this one;
- when it is `this`, `this_object`, `this_program` or `this_function`.

A name that is merely hidden is no obstacle. `prepareRename` does not know the new name, so the editor shows these reasons after it was typed. The check errs towards refusing: of 3,000 renames of the corpus to names of the same programs none changes a program, 664 are refused, and for 68 of those Pike sees no difference.

**The answer does not depend on the session.** The index can hold a file as a stub, with edges and no names, when an earlier session cached it. A search by name restores the stubs that spell the name first. The sweeps ask in three states: every file open, one file open without a cache, and one file open on the cache of an earlier session.

**One query, one reading.** Files are listed once while the client watches them, trees of expressions and masked texts are kept by their text, and what one query finds out about inherits, macros and undeclared names is kept until its end. A search lets other requests in every 20 ms and stops when it is cancelled. There is no limit on the number of candidates, because a list cut short looks like all of it.

**References also lists doubts, but only near the declaration:** in its file and in the files that depend on it. A wrong line there costs a glance.

**Go to Definition on a declaration's own name, and document highlight, ask the same search.** Highlight searches one file (`within`) and does not index the workspace for it.

**Go to Definition does not guess a member either.** When nothing says what `x` is, `x->name` has no answer. It used to open a `name` that the file inherits, a module file called `name`, or the member of a module file called `x` (#312, #317). References then had to agree with a guess.

**What a function assigned, or a documentation comment declares, is no guess.** For a variable declared `object` or `mixed`, the last value assigned above in the same function gives the type (`variableSources.ts`), then the type in its `@decl`. The variable can have changed since, so rename treats such a use as a doubt (`guessed`), and references list it.

**There is no fallback to the only class that declares the member.** Of 25,002 accesses with `->` in Roxen, Go to Definition answered 9,824 with the guesses, 9,403 without them, and 9,687 with the types above. Of the 421 that were lost 17 came back, 8 of them with the same answer. We read a sample of 60 of the others by hand (seed 311). The old answer was right in 10. In 35 of the 60 exactly one class that the file can reach declares the member, and that class was right in 7: one in five, far from the nine in ten that would justify it. Most of the others index a mapping: `id->misc->foldlist`, `args->xsize`.

**A name that Roxen's loader gives a value in place is a target:** in `add_constant("roxenp", lambda() …)` the string is the declaration. References work from it, and rename is refused.

## Alternatives considered

- **Add the missing cases to the old search.** Each cause above would have been one more special case in two places, and the two would have gone on disagreeing.
- **Record more in the symbol table,** such as references for `inherit` paths with a resolved target. A table is built from the files read so far, so what it binds depends on the order of indexing. That was the cause of #244 and #252.
- **Rename what is certain and report the rest.** LSP has no way to say "done, except these" that every client shows. A half-renamed program looks finished.
- **Let Pike check the result.** It needs a compile of every dependent for each rename, and does not see `x->name` on a `mixed`.

## Consequences

- Corpus: 88 broken renames → 0, 23 disagreements → 0, 25 missing references → 0, in all three states and from uses as well as declarations.
- A review wrote 61 more programs and found 78 renames that changed one: 26 with a fresh cache and 52 more in a later session. They are fixtures in `tests/fixtures/rename` now, and the number is 0.
- Refusing for strings and for classes that list their members has a price. Of 367 declarations from the outlines of Roxen 6.1, 176 could be renamed before that and 141 can now. 150 of the 226 refusals are for a receiver without a type. Offering the doubtful places for confirmation is [#378](https://github.com/TheSmuks/pike-language-server/issues/378).
- Checking each candidate costs time, mostly for names that hundreds of receivers share (`name`, `id`, `create`). With all of Roxen open, 99 references queries take 19 to 21 ms of CPU each against 14 to 18 for the search before; the median answer is three times faster (4 to 5 ms against 13 to 16) and the slowest twentieth slower (p95 50 to 55 ms against 18 to 30). The next lever is the type of a receiver, about 0.3 ms each.
- A file with a syntax error can block a rename of the same name elsewhere. The message names the line.
- **Declared types are trusted.** Pike lets a variable of type `I` hold any object with the right members. When a class that does not inherit `I` is used that way, its member is not renamed with that of `I`. Only when `I` has no such member is the place in doubt.
- A member that code finds by name is a refusal where the code shows it: a string that goes through functions of the workspace to `x[key]`, `indices(x)` where the type of `x` or the file it is made from says whose members they are, and a name put together from parts, `x["get_" + key]` ([#377](https://github.com/TheSmuks/pike-language-server/issues/377), 2026-12-26). The new name is asked about in the same way. Not seen: `indices(x)` of an `object` that nothing says the origin of, since refusing for each took 61 of 141 renames of a sample of Roxen 6.1; a string that is kept in a variable first, in a file that has nothing to do with the program; and a file that spells neither the name nor the program. A third of the members of Roxen have their name alone in some string of the workspace, so refusing for each would refuse most renames.
- An inherit of a constant or typedef follows its value (`constant Alias = Second;`). A value that does not say which program it is, `old ? One : Two`, is a doubt.
- A name put together by a macro is not seen: `get_name` written as `GET(name)` with `#define GET(n) get_##n()`. The rename of `name` itself is refused there.
- A name that is a macro up to an `#undef` and a variable after it counts as the macro throughout.
- References on `x` do not list `this` or `this_object()`, although Go to Definition on them opens the class: they do not spell its name.
- Uses under another spelling are not listed: `werror` is Roxen's `roxen_perror` ([#316](https://github.com/TheSmuks/pike-language-server/issues/316)).

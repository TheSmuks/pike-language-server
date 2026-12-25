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
- A `private` member is not replaced by a subclass. A `private` member of a subclass does replace an inherited public one.
- `private int p` is not reachable as `x->p`, not even as `this->p`: the value is 0.
- A variable declared as `Base` can hold a `Derived`, and `b->only_derived()` runs.
- A macro name is replaced after an arrow too. `a->VAL` with `#define VAL real` reads `real`.
- `` int `size() `` is used as `x->size`.
- `x["name"]` reads the member `name` of an object.
- A header can use names that only the file that includes it declares.

## Decision

**One search, `occurrencesAt` in `occurrences.ts`.** Every name spelled alike in the indexed files is a candidate, the names in `inherit` and `import` paths included. Each is resolved by the code Go to Definition uses. It counts when it lands on the target.

**The target is a family.** `overrideFamily.ts` collects the members that override the one under the cursor, or that it overrides, through the inherits of all files. Prototypes, `variant` functions and `#if` twins belong to it too.

**Three answers, not two.** A candidate is a use, is none, or is in doubt: `mixed x; x->name`, a macro body, a header that uses a name it does not have, a union in which only one class is ours, a variable that is assigned elsewhere. A doubt keeps its reason.

**Rename edits exactly the uses references lists, or refuses.** It refuses when there is a doubt, when the name is in a string index, in a macro argument that the macro uses as a name, or in text the parser could not read, when Pike calls the function by its name (`create`, `main`, `_sprintf`), when it overrides a library's member, when the name is a builtin's, and when Roxen's loader registers it (`add_constant("report_debug", report_debug)`: the string stays, and Pike then says `Undefined identifier` in every other file). The reason names the place, and `prepareRename` gives the same one, so the editor shows it before asking for a new name.

**References also lists doubts, but only near the declaration:** in its file and in the files that depend on it. A wrong line there costs a glance.

**Go to Definition does not guess a member either.** When nothing says what `x` is, `x->name` has no answer. It used to open a `name` that the file inherits, a module file called `name`, or the member of a module file called `x` (#312, #317). References then had to agree with a guess. On Roxen this drops 299 of 12,153 answers for member accesses; in the first 70 read by hand about a quarter were right.

**A name that Roxen's loader gives a value in place is a target:** in `add_constant("roxenp", lambda() …)` the string is the declaration. References work from it, and rename is refused.

## Alternatives considered

- **Add the missing cases to the old search.** Each cause above would have been one more special case in two places, and the two would have gone on disagreeing.
- **Record more in the symbol table,** such as references for `inherit` paths with a resolved target. A table is built from the files read so far, so what it binds depends on the order of indexing. That was the cause of #244 and #252.
- **Rename what is certain and report the rest.** LSP has no way to say "done, except these" that every client shows. A half-renamed program looks finished.
- **Let Pike check the result.** It needs a compile of every dependent for each rename, and does not see `x->name` on a `mixed`.

## Consequences

- Corpus: 88 broken renames → 0, 23 disagreements → 0, 25 missing references → 0. 101 of 957 renames are refused: 96 names that Pike calls, 4 for code that could not be read, 1 builtin name.
- On the Roxen sample 313 of 400 declarations can be renamed. 64 of the 87 refusals are for a receiver without a type. Declaring the variable's type makes them possible.
- A file with a syntax error can block a rename of the same name elsewhere. The message names the line.
- Renaming to a name that is already in use is not checked ([#301](https://github.com/TheSmuks/pike-language-server/issues/301)).
- **Declared types are trusted.** Pike lets a variable of type `I` hold any object with the right members. When a class that does not inherit `I` is used that way, its member is not renamed with that of `I`.
- A name put together from parts is not seen: `x[prefix + "name"]`, or `get_name` written as `GET(name)` with `#define GET(n) get_##n()`. The rename of `name` itself is refused there.
- A name that is a macro up to an `#undef` and a variable after it counts as the macro throughout.
- References on `x` do not list `this` or `this_object()`, although Go to Definition on them opens the class: they do not spell its name.
- Uses under another spelling are not listed: `werror` is Roxen's `roxen_perror` ([#316](https://github.com/TheSmuks/pike-language-server/issues/316)).
- Checking each candidate costs time. With all of Roxen open, references take 41 ms of CPU per query instead of 25. In the default mode, where files are read on demand, they take 12 % less than before.

# ADR 0053: One mistake is one diagnostic, and no mistake is lost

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

Some lines continue the one before (`Expected: int.`, `Opening '{' was here.`). Others are errors of their own that exist only because of the first: an unknown name has no value, and Pike says so again where the value is used. The server joined `Expected:` and `Got:` to their message and published the rest as separate problems.

The first version of this decision folded by a table of codes: a `Calling a void expression.` went to any undefined name on its line, and the parser's `Missing ...` to any syntax error up to a line above. That hid real mistakes. Three lines that each missed a `}` became one diagnostic, and `bar(); nothing()();` lost the second call. Hiding a mistake is worse than showing it twice.

## Decision

**A message is folded into another only when it is proven to be about the same mistake.** Everything else is a diagnostic of its own, on its own line, with its own code. There are three proofs:

1. **It continues the message.** `Expected:`, `Got:`, `Index:`, `Indexed module was:` and `Opening '{' was here.` are printed by the call that prints the message. `Error in constant definition.` and `Error in enum definition.` come only when nothing was wrong before the value was computed. `Common.pike` joins them in the order Pike prints them, before the messages are sorted by line.
2. **One action of the compiler prints both, one after the other.** `SEQUENCES` in `diagnosticFolding.ts` has the pairs, each with the place in the sources of Pike 8.0.1116: `Missing '}'.` with its opening brace and then `Unexpected end of file.`; an illegal character and the `$undefined` the parser gets for it; the errors of one macro call; an exception and the message that reports it.
3. **It is about the use of the missing value.** The syntax tree has the place of the unknown name, and going outwards from there gives its uses: called, indexed, assigned, looped over, a condition, an argument, a type. For each use Pike has one message, read from its output for every use. The name takes that one message on its line and no other. Two unknown names take two. When the number of messages about a name differs from its places on the line, as in the text of a macro, nothing is folded.

**What was not provable stays separate.** `Missing ')'.` after a `syntax error` may be about the same place or about another: the grammar has an error rule and an empty rule for it that print the same. So a syntax error can still give two or three diagnostics.

**A follow-up is a diagnostic until it is sent.** It has its own place and code, so that settings and comments treat it by its code (ADR 0054). `publishable()` then makes it related information of the first message. A line from another place keeps that place.

**The types stay in the message.** `Expected: int` and `Got: string` are what the user needs to fix a type error, some clients never show related information, and the quick fixes read them.

**A client that does not announce `publishDiagnostics.relatedInformation` gets the same lines at the end of the message**, with the line, and the file if it is another, when they are about another place. No client gets an empty list.

**Placing has a limit.** Pike stops after some errors, but its warnings have no limit, and the server answers nothing while it places them. `diagnosticCandidates.ts` reads the nodes of a line and the types of the declarations once for a compile, and equal messages of a line share what was found. It reads at most 250,000 nodes, which takes 0.3 to 0.5 seconds. Past that a message stands at the name in it, or at the start of its line.

**Two wordings of a syntax error.** Pike 8.0.1116 prints `syntax error, unexpected TOK_RETURN, expecting ';'`, Pike 8.0.1956 prints `syntax error`. The server reads the message, never the version. Both differences are about the token that is not named:

- *Is it about the illegal character before it?* With a token, `$undefined` says so. Without one, it is certain only when no syntax error came earlier: after one, the parser skips a while and says nothing about the character, and the next `syntax error` is another mistake (`int x = ) $ 3; int e = 6 int f;`). Then both stay.
- *Where is it?* tree-sitter's error on the line gives the token: the second one in it, or the one after it when a bracket is left open. With no error on the line, it is the macro used there, or else the first token, because the cause is on a line above. In 1,181 corpus files and damaged copies this was the token that 8.0.1116 names in 569 of 773 syntax errors. Of the 463 compiler diagnostics on the corpus and the small programs, 458 are the same with both compilers, and 5 are on another token of the same line.

**"Opening '{' was here." points to the brace.** The line Pike gives with it is the one it had read by then, often the last of the file (seen with 8.0.1116). The server looks for the innermost brace that is still open, and one further out for each further block.

**A file that does not compile is named.** `inherit "lib.pike";` with an error in `lib.pike` gives `Error finding program`, `Compilation failed.` and `Illegal program pointer.` The diagnostic is "Compilation failed. (lib.pike)", because that says why, and the errors Pike printed for that file are related information with a link to their lines. Each of these errors is a message of its own that follows from the failure, so switching `compilation-failed` off shows them on the line of the `inherit`. The worker forgets a program that failed before each compile; the master would answer the next one without the reason.

**Of several messages with the same words, the first is about the first place, the second about the second.** Pike gives a line and no column. The rules in `diagnosticPlaces.ts` find the places a message can be about, and the names, numbers and types in it leave out the others: `Bad argument 2 to add.` with `Got: string(113..113)` is about the `"q"` of `add(2, "q")`. With fewer messages than places Pike does not say which it means. The range then covers the places when they are in one statement, and is the first word of the line when they are not. It never reaches from one statement into another.

**A message about a name that is printed more often than the name stands on the line is a repeat.** Pike compiles some expressions twice. It becomes a follow-up of the first, unless a macro on the line may hold the name.

**A use of a deprecated name is one warning on the name.** Pike warns about a line and names nothing. `Calling a deprecated value.` is printed once for each call. `Using deprecated int value.` is printed for each step in which the compiler compares a type that has the mark (`program.c`, `push_type_attribute`): seven times for `old() + old()`, so its number says nothing about the number of uses. The server knows which names have `__deprecated__`. Each such name on a line that Pike warns about becomes "`old` is deprecated." with Pike's words as related information, and a type step with the same words is shown once. A warning that is not about one of these names, by its type or by the number of calls, stays a diagnostic of its own, on the member or the class it is about. Where only `//! @deprecated` says so, Pike is silent and the use is a Hint, also when Pike warns about another name on the line.

## The check

`tools/lsp-audit/diagnostics-against-pike.ts` compiles each file with a separate `pike` and looks for every line of the output in what the server published: in a message or in related information, at Pike's line, and each published line stands for one printed line. A line about another file must name it. The type steps of a deprecated value are the exception. It then switches off each code of the file, one at a time, and looks again: only lines of that code may be absent (ADR 0054).

`bun run audit:diagnostics` prints the numbers and ends with an error when a line is lost. `tests/lsp/oneMistake.test.ts` does the same in the test suite, over `corpus/files`, the programs of `tests/fixtures/mistakes.ts`, the examples of the pages and the files of Pike's own library that draw a message, and once more over the small programs with a comment instead of the setting.

| Lines of Pike's output | printed | lost on `main` before | lost now | with one code off: lines of other codes | lost |
|---|---|---|---|---|---|
| `corpus/files` | 288 | 0 | 0 | 139 | 0 |
| small programs with mistakes | 573 | 12 of 531 | 0 | 941 | 0 |
| the same, code suppressed by a comment | | | | 911 | 0 |
| the examples of the pages | 158 | not measured | 0 | 46 | 0 |
| Pike's `lib/` | 111 | 0 | 0 | 161 | 0 |

The 12 lines were the types of a mistake in an included file or a used module. The number on `main` is from before three programs were added, whose `#warning` lines have the words of the compiler. Six of their 42 lines were lost here until the server left out only the heading `Function type:` and not every line that begins so.

These are the numbers of Pike 8.0.1116. With 8.0.1956 they are the same, but for Pike's own `lib/`, which is another one: 105 lines, 0 lost, and 123 of other codes, 0 lost. No range has zero width with either.

Four kinds of line are published at another line than Pike's, on purpose: an unused name stands where it is declared, an opening brace where it is, a comment without an end where it starts, and a message on an empty line, or past the end of the file, on the last token before it. The heading `Function type:` and the call stack of the compiling process are not published; they say nothing about the program.

## Alternatives considered

- **Drop the follow-ups.** Shorter, but a wrong entry in the table would then hide an error.
- **Fold by code on the same line.** The first version, see above.
- **Fold nothing.** Nothing is lost, and every unknown name is two entries in the problem list.
- **Put the types into related information too.** The VS Code problem list would be shorter, and Vim, Helix and Emacs users would lose the types.

## Consequences

- When the server knows one deprecated name on a line, and only Pike knows a second one that has the same type and is not called, the second is not marked. Pike prints the same for both.
- A follow-up of a later Pike release, or of a use that is not in the table, shows as a separate diagnostic. That is the safe side.
- A syntax error can have more than one entry, as in `pike` itself.
- The uses are read from the syntax tree. A file with a syntax error may have none for a name; its messages then stay separate.

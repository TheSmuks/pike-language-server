# ADR 0061: The strict types preview is a second compile, marked as a preview

**Date**: 2026-12-25
**Status**: Accepted

---

## Context

`#pragma strict_types` makes Pike report much more: calls with a `mixed` argument, indexing `mixed`, locals that are assigned and never read. To see what it would say about a file, one had to insert it, read, and take it out again (#292). The server could compile with the pragma in front of the source, but nothing used that, and every line it reported was one too high.

## Decision

**A setting, `pike.languageServer.strictTypesPreview`: `off` (the default), `hint` or `warning`.** What Pike says about a file stays as it is. What it would say more with the pragma is shown beside it, with that severity.

**The pragma goes in front of the preprocessed text, not of the source.** The worker calls `cpp()` once and then `compile()` twice: with its output, and with `#pragma strict_types\n` in front of it. `cpp()` begins its output with `#line 1 "file"`, so no line moves, in the file or in a header, and `#charset`, `#pike` and `#!` are read as before. With the pragma in front of the source, 228 of the lines shown on `corpus/files` stood in another place than with the real pragma, and 84 were none that `pike` prints more.

**Shown is the difference.** Each message of the first compile takes away one equal message of the second: severity, file, line and text. So a message is never shown twice, and a file that has the pragma has no preview. Such a file is not compiled again. A pragma in the file's own text counts, also below other code. One in a comment, a string or an `#if` arm that is left out does not, nor does one in a header, which holds only for what follows the `#include`.

**One repeat is left out.** Pike says "Using deprecated … value." for each step of comparing a type and takes more steps with the pragma. A line that already has that message gets it again, with nothing new in it. The pragma is then not offered either, because Pike's output would change.

**A preview message can be told from a real one** by three things:

- The text begins with `With strict_types: `, because some editors show only the text.
- The source is `pike strict_types preview`. The quick fixes that change code look for `pike`, so they are not offered for something that is not wrong today.
- It has the severity of the setting, not Pike's.

**It keeps the code of its kind** (`indexing-mixed`, `strict-argument-type`). So `diagnosticSeverity` and the suppression comments of [0054](0054-settings-and-comments-switch-codes-off.md) work on it, and still hold once the pragma is in the file. A severity the user gave a code wins over the preview's.

**It takes nothing from the real diagnostics.** They are placed and joined first, by themselves, and are the same with the preview on and off. `maxNumberOfProblems` counts the preview apart. Only a lint finding gives way to a preview message with the same code in the same place, as it does to the compiler's own.

**"Insert #pragma strict_types"** is a code action of the kind `source.insertStrictTypes`. It is offered when the preview is on and Pike has said that the pragma changes nothing in the text as it is now. Not beside an error: Pike then keeps its warnings to itself, and its silence says nothing. The pragma goes below `#!`, `#charset` and `#pike` lines at the top, with the line ends of the file.

**Limits.**

- An answer holds 900 messages and 400,000 bytes of preview at most, and says how many more there are. One file of Pike's library has 11,000, and a worker answer above 1 MB is thrown away, with the real messages in it.
- The second compile does not start when the first took more than 40 % of the request's time limit (2 of 5 seconds), because a timeout would lose the first one's messages. The file then has no preview, and the log says so.

## Why not one compile

One compile with the pragma cannot say which messages the pragma brought. Read in the source of Pike 8.0.1116, and tried:

- The same text comes in both modes. "Unused local variable x." is said about a variable that is never assigned, and with the pragma also about one that is. Type mismatches in `foreach` are said in both, with another severity.
- The error handler gets severity, file, line and text, and nothing about the mode.
- One set is not a part of the other. Under `#pike 7.8` the pragma turns warnings into errors, and after an error Pike drops the warnings that follow. So taking the "strict" messages out of a strict compile would lose real ones.

The order matters too: a warning in an inherited file is reported only by the first compile of that file. So the plain compile goes first. In between, the worker forgets the programs that failed, or their errors would read differently the second time.

## Cost

| `corpus/files`, five pairs, medians | main 58fc317 | this, preview off |
|---|---|---|
| CPU of the server | 1,630 ms | 1,620 ms (0.994) |
| Heap after a collection | 24.5 MB | 24.6 MB (1.004) |
| Peak RSS | 144 MB | 142 MB (0.986) |

| CPU of Pike for compiling, preview off → on | |
|---|---|
| `corpus/files`, where most files have the pragma | 1.07 |
| the same without their pragmas | 1.86 |
| 48 files of Pike's library | 2.02 |

With the preview on, the CPU of the server itself was 1.02 of off, on the corpus and without its pragmas, and its memory the same.

## Consequences

- **What a file runs while it is compiled runs twice** with the preview on: a call in a `_Static_assert`, for example. With `trust: "syntaxOnly"` nothing is compiled, whatever the setting says.
- `tools/lsp-audit/strict-types-against-pike.ts` compares the preview with a `pike` process of its own that compiles the file with the pragma as its first line. On the corpus 208 of 208 lines are shown, each where it stands with the real pragma. `bun run audit:diagnostics --strict-types-preview warning` prints it.
- On Pike's own library the comparison is not exact: in a sample of 4,188 lines 74 differ. Pike writes the same type in more than one way, depending on what the process has loaded before (`Stdio.UDP` or `module.pmod()->UDP`). In fresh processes that compile the same things in the same order, 470 of 479 files gave the same messages.
- Many messages that only the pragma brings have no code of their own yet and show `pike-warning`.

## Alternatives considered

- **A preview severity per code.** `diagnosticSeverity` does that already.
- **A code of its own for the preview**, `strict-types-preview`. Then no code could be switched off alone, and a suppression comment would stop working on the day the pragma is inserted.
- **A command that prints the count instead.** It shows no places, and the count alone does not say what to do.
- **Offering the action always, with the count in its title.** The preview shows that count already, line by line, and a file full of new warnings is not what one click should give.

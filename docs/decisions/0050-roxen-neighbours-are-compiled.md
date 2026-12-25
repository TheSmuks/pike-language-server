# ADR 0050: Only Roxen code itself is not compiled

**Date**: 2026-12-25
**Status**: Accepted

---

## Context

A file counts as Roxen code when it carries a marker, lies in an installation, or has a marked file beside or above it, up to the workspace root. The last rule gives helpers without a marker Roxen hover and completion.

The compiler followed the same answer. The stock `pike` cannot check Roxen code, because `Roxen`, `RXML`, `inherit "module"` and the loader's globals exist only in a running Roxen server, so every Roxen file was skipped. One module therefore hid the type errors of every plain file in its folder and in all folders below, and nothing told the user (#281). A file that only mentioned `Roxen.x`, in a comment even, was skipped too, whatever the setting said.

The goal: no file loses compiler diagnostics silently.

## Decision

**`roxenOrigin()` answers `own`, `neighbour`, `plain` or `off`.** `own` is a marker in the file's code, a detected installation, or the mode `on`; only such a file is not compiled. `neighbour` has just a marked file beside or above it. `off` is the mode `off`: every file is compiled and every message shown.

**A marker is code.** One in a comment or a string does not count. `inherit "module"` does not count when it resolves to a program of the workspace that is not Roxen's: Pike inherits that program, and the file compiles.

**In a compiled file, the lines that miss a name of Roxen get a note instead of errors.** When Pike reports `Undefined identifier X.` and X is a name Roxen provides, all messages on that line are replaced with one Information diagnostic on X (source `pike-lsp`, code `roxen-name`). Every other message stays. In a neighbour, X is any name of the bundled index. In a plain file it is only `Roxen` and `RXML`: `capitalize` and `query` are Roxen globals too, and leaving one undefined there is a mistake the user must see. In a type (`RXML.Tag tag`) Pike says `Indexing on illegal type.` and names nothing, so there the name is read from the line.

**Skipping is announced.** A client that sets the initialization option `compilerChecksNotification` gets `pike/compilerChecks` (`{ uri, off }`) on every change; the VS Code status bar shows "Roxen file: compiler checks off" while such a file is in view. Any other client gets one `window/logMessage` per file and one `window/showMessage` per session.

## What one missing name does to other lines

Asked of Pike 8.0.1116, with the 149 files of Roxen 6.1 that carry no marker. 53 of them miss a name of Roxen, on 88 lines. Each was compiled as it is and again with those names declared.

| Effect | Evidence | What we do |
|---|---|---|
| More errors on the same line (`Calling a void expression.`, `Illegal program pointer.`) | 124 messages on the 88 lines | They go with the line. |
| Errors where a variable assigned from it is used | None. `int n = status(); n = "x";` adds nothing on other lines. | Nothing to do. |
| `Must return a value for a non-void function.` on a correct bare `return;` further down | 3 lines in 2 files | Shown. The same text is right for `int f() { return; }`, and Pike says it after any first error, not only this one. |
| An error at the start of a call or literal that spans lines (`Too few arguments to sizeof` one line above the name) | 0 in the 149 files; made by hand | Shown, for the same reason: it may be real. |
| Fewer errors: Pike looks for type errors only until the first error, and in no function at all when the name is missing in a type, an `inherit` or outside a function | `int after = "x"` below the name is not reported, `int before = "x"` above it is | The note says "Pike may leave other lines unchecked". |

The last row is the remaining gap. It is Pike's behaviour after any error, and the user sees a note where it starts.

## Alternatives considered

- **Drop all messages of a file that misses a Roxen name.** Done first. 472 of the 489 names are undefined in stock Pike, `status`, `query`, `load` and `set` among them, so one typo hid every error of the file.
- **Drop only the messages that name a Roxen name.** The other errors on the line would stay, and they are the harder ones to understand.
- **Compile again with the missing names declared as `mixed`.** This would close the gap in the last row, and it doubles the compile time of such files. The next step if the gap matters in practice.
- **Compile Roxen code with stubs for its names.** Tried before and rejected: constant folding calls the stubs.

## Consequences

- A copy of Roxen 6.1 that is not recognised as an installation shows errors that come from paths Roxen's start script sets up (`inherit "common.pike"`): of the 149 files, 71 show 304 messages, and 36 show 108 notes. Without the rule for lines it would be 519 messages in 93 files. Opened as an installation, they show none.
- In a plain project, an undefined `Roxen` or `RXML` is a note, not an error.

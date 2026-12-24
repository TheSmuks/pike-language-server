# ADR 0049: A file beside Roxen code is still compiled

**Date**: 2026-12-25
**Status**: Accepted

---

## Context

A file counts as Roxen code when it carries a marker, lies in an installation, or has a marked file beside or above it, up to the workspace root. The last rule gives helpers without a marker Roxen hover and completion.

The compiler followed the same answer. The stock `pike` cannot check Roxen code, because `Roxen`, `RXML`, `inherit "module"` and the loader's globals exist only in a running Roxen server, so every Roxen file was skipped. One module therefore hid the type errors of every plain file in its folder and in all folders below, and nothing told the user (#281).

## Decision

**Hover and completion follow the folder; the compiler does not.** `roxenOrigin()` answers `own` (marker, installation, or mode `on`), `neighbour` (only a marked file beside or above), or null. `own` is not compiled. A neighbour is.

**A neighbour that misses a Roxen global is Roxen code after all.** When the compiler reports `Undefined identifier X.` and the bundled index has `X`, all its messages are dropped. One name decides for the whole file, because Pike adds follow-up errors that name nothing: of the 149 files of Roxen 6.1 without a marker, 40 miss a Roxen global, and 34 of those have such follow-ups.

**Only neighbours get this second look.** `capitalize` and `query` are Roxen globals too. In a project without Roxen, leaving one undefined is a mistake the user must see.

**A detected installation stays `own`.** It is not a guess from a neighbour. 28 of those 149 files fail without naming a Roxen global, because Roxen's start script sets up their paths.

**Skipping is announced.** The server sends `pike/compilerChecks` (`{ uri, off }`) when it changes and logs one line when checks go off. The VS Code status bar shows "Roxen file: compiler checks off" while such a file is in view.

## Alternatives considered

- **Drop only the messages that name a Roxen global.** The follow-ups would stay, and they are the harder ones to understand.
- **Stop the folder rule at the file's own directory.** The files beside the module would still be silent.
- **Compile Roxen code with stubs for its names.** Tried before and rejected: constant folding calls the stubs.

## Consequences

- A helper that uses a Roxen global hides its own type errors, as every Roxen module does, but says so.
- A helper that fails only on a path Roxen sets up (`inherit "common.pike"`) shows that error when it lies outside an installation. In a copy of Roxen 6.1 that is not recognised as an installation, 20 of the 149 files show messages they did not show before.

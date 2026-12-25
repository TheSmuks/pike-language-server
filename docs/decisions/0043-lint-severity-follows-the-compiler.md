# 0043: Lint severity follows the compiler

**Status**: Accepted
**Date**: 2026-12-19
**Amends**: decision 0028 (`decisions/0028-lint-layer.md`)

## Context

Decision 0028 made unused variables (P3001) and unused parameters (P3002) Hints.
The code had drifted to Warning for both. On Roxen 6.1 (442 files, problem cap
lifted) that gave 2,672 visible problems (Error, Warning or Information) in 303
files, 1,954 of them unused parameters. Roxen's API is made of callbacks: `string
query_location(RequestID id)` has to take `id` whether it uses it or not.

`pike -w` 8.0.1116 is the reference for what a Pike programmer is warned about:

| code | `pike -w` |
|---|---|
| unused parameter, also in a lambda | silent |
| `int v;` in a function, in `for (int i; …)`, in `if (int c)` | `Unused local variable v.` |
| `int v = f();` | silent |
| unused foreach, `sscanf(…, int c)` or `[int a, int b] = …` variable | silent |
| `private int v;` at file or class level | `v is private but not used anywhere.` |
| a local only a macro body uses | silent |
| below `#pragma strict_types`: each of the locals above, with a value or not | `Unused local variable v.` |
| missing return, unreachable code | silent |

## Decision

- An unused symbol is a **Warning only where `pike -w` warns**. `tests/lsp/lint.test.ts`
  compares `tests/fixtures/lint-unused-severity.pike` with the compiler's own output.
- Every other unused variable, and **every unused parameter, is a Hint** with the
  `Unnecessary` tag: the editor fades the name and the Problems list stays empty.
- Unreachable code stays a Warning and a missing return stays a Hint, as 0028 set
  them. The compiler says nothing about either, but unreachable code is nearly
  always a mistake: the 8 reports left on Roxen are all real.
- A syntax error under `#ifdef NAME`, where the file does not define `NAME`, is a
  Warning that names the macro. Pike compiles such a file. Under `#if 0` nothing
  is reported.
- The problem cap sorts by severity before it cuts, and Hints have their own
  bound (1,000), so lint can never push out an error.

## Consequences

- Roxen 6.1 goes from 2,672 visible problems to 44 in 26 files, and no file reaches the cap.
- Unused locals with an initializer no longer appear in the Problems list. They
  are still faded. The quick fix "Remove unused variable" acts only on the
  compiler's own warning, as before, so it is not offered for them.
- A name that occurs in a `#define` of the file is not reported. Macros from an
  included header are not consulted.

## Alternatives considered

- **Keep unused locals as Warnings whatever their form.** It would report 162 more
  places on Roxen where the compiler is silent.
- **Drop the parameter check.** The faded name is useful while writing code and
  costs nothing in the Problems list.
- **Skip parameters only in known callbacks.** It needs a list of Roxen's callback
  names and fails for every other framework.
- **A severity setting.** Nobody has asked for one, and the default is what was wrong.

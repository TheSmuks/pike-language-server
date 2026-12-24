# ADR 0047: Completion types receivers with the engine Go to Definition uses

**Date**: 2026-12-24
**Status**: Accepted
**Amends**: ADR 0044, which kept `typeResolver.ts` as the fallback for completion

---

## Context

After `->` and `.`, completion had its own type inference: `completion-chain.ts` walked calls, `typeResolver.ts` turned a type name into a class, and the type came from `assignedType`, one name noted when the symbol table is built. Go to Definition and hover follow expressions instead (`expressionType.ts`). So completion offered nothing where the other two had an answer (#280): for `mixed a = make();`, for an element of an `array(Dog)`, for a `foreach` value, for `object g = Dog();`. `mixed f = Stdio.File();` offered the members of the module `Stdio`.

Measured with `tools/lsp-audit/completion-parity-sweep.ts`: of 110 accesses in `corpus/files` whose member Go to Definition finds, completion lacked it at 28. In a fixed sample of 2,000 accesses in Roxen 6.1 it lacked it at 575 of 1,014.

There was a second cause. While `if (id->` is being typed the code does not parse. The tree then holds the receiver in pieces, and sometimes loses the function around it and with it the type of `id`.

## Decision

**One engine.** Completion asks `ExpressionTyper` what the receiver can be and lists the members of the programs it names. `programMembers.ts` lists them by the rules `memberOf` finds one by: own names, headers, inherits across files, files of a directory module. Protected, private and static members are left out, because `->` and `.` never reach them.

**The receiver is read from the text, backwards from the caret** (`completionReceiver.ts`). What stands before the operator is complete even when the code around it is not, and it is only a chain of names, calls and indexings. The tree is asked where strings and comments are, nothing else.

**A half-typed file is repaired only when nothing was found.** The name, brackets and semicolon that are missing at the caret are added to a copy, which is read as an outline that keeps the body of the caret's function.

**Library programs are known by path.** A name no Pike source declares, such as `String.Buffer`, becomes a value with a path. For a path, and for library classes a program inherits, the bundled index and the running Pike add what C code contributes. The worker describes objects as well as classes, because `Crypto.SHA1` is an object.

**Removed:** `completion-chain.ts`, the dot and arrow triggers, and the member collectors of `completion-items.ts`, `completion-stdlib-members.ts` and `typeResolver.ts`.

`assignedType`, `resolveType` and `resolveTypeName` stay for other features: rename, cross-file references, signature help, the receiver tables of references, getters and setters, and the fallback of hover and Go to Definition.

## Alternatives considered

- **Teach `assignedType` more shapes.** Each shape needs its own case, in a second engine that keeps drifting from the first.
- **Ask for the definition of each candidate name.** Correct by construction, but one search per name for lists of up to 500 names.
- **Read the receiver from the syntax tree.** It worked in finished code. In half-typed code, which is when completion is asked, 26 of 110 corpus accesses failed.
- **Always repair the buffer.** It costs a second parse of the outline for each request, and most requests do not need it.

## Consequences

- What Go to Definition learns about a receiver, completion offers too. The corpus sweep runs in the test suite and accepts no miss.
- An untyped receiver (`object o`, `mapping args`) offers nothing (#313). Go to Definition still guesses by name for some of them (#312). It used to offer the members of a wrong class at times.
- A receiver typed as a class no longer lists macros and names of inherits, which Pike cannot index.
- `this->` inside a condition that is still open can leave out the function being typed: something was found, so nothing is repaired.
- After `::`, and for bare names, completion still reads the wired symbol table (#265).
- Without the optional Introspect module, library classes offer only what the bundled index and their Pike source declare: 37 of the 90 members of a `Stdio.File`. This was so before.

## Evidence

- `tools/lsp-audit/completion-parity-sweep.ts`, run by `tests/tooling/completionParity.test.ts`; how to run it on another tree is in `docs/debugging.md`.
- `tests/lsp/completionReceiverTypes.test.ts` takes its expected lists from `indices()` in Pike 8.0.1116.

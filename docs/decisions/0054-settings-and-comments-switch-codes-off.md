# ADR 0054: A setting and a comment switch a code off

**Date**: 2026-12-25
**Status**: Accepted

---

## Context

A project that does not want one kind of problem could only live with it or turn all diagnostics off (#286). Since every diagnostic has a stable code ([0052](0052-diagnostic-codes-name-the-rule.md)), there is a name to switch off.

## Decision

**One setting maps a code to a severity.** `diagnosticSeverity` is an object: `{ "unused-parameter": "off", "missing-return": "error" }`. The values are `off`, `hint`, `information`, `warning` and `error`. It holds for the compiler's messages and the server's alike. It is a setting of VS Code (`pike.languageServer.diagnosticSeverity`, with the codes offered while typing), an initialization option for other editors, and part of `workspace/didChangeConfiguration`, after which open files are published again without a new compile.

**What is wrong in the setting is written to the client's log, once each**, and ignored: a code that does not exist, a value that is no severity. The rest of the setting holds.

**A comment suppresses codes in one place**:

```pike
// pike-lsp: ignore-next-line unused-local
// pike-lsp: ignore-file unused-parameter, missing-return
```

- It stands alone on its line and begins with `// pike-lsp:`. For Pike it is a comment like any other. It is not autodoc, which begins with `//!`. pike-fmt has its own word, `// pike-fmt:`; the prefix says which tool reads the comment.
- It must name codes. A comment that switches everything off would hide the next, real error.
- `ignore-next-line` is about the line after it, or after a group of such comments. Above the documentation (`//!`) of a declaration it is about the declaration, and that is where the quick fix puts it. Between the two it would work as well for Pike, but the hover of this server then took the documentation of another declaration. `ignore-file` works anywhere in the file; the quick fix writes it at the top.
- Text inside a string or a block comment is not a suppression.

**Both work on one message, not on one diagnostic.** A diagnostic can hold messages that follow from its first one ([0053](0053-one-mistake-is-one-diagnostic.md)), and each has its own code. When the first one is switched off, what followed from it is shown as a diagnostic of its own; when a follow-up is switched off, only its line goes. A follow-up that the user makes more severe than its first message stands by itself. So switching `undefined-identifier` off never hides an `Assigning a void expression.`, and switching `compilation-failed` off does not hide the errors of the file that did not compile. The check of [0053](0053-one-mistake-is-one-diagnostic.md) proves this for each code of each file.

**Two quick fixes write the comment**, "Suppress … for this line" and "Suppress … in this file", after the real fixes. They have the kind `quickfix` and are never part of `source.fixAll`. They name the codes of all messages in the diagnostic, so that the follow-ups do not come up instead. If a comment is there, they add the codes to it. Where a line cannot be inserted, inside a string or a macro of several lines, only the second is offered.

**A code that suppresses nothing is reported** as `unused-suppression`, a faded Hint on that code. A code that does not exist gets it too. It is not reported while the answer is not known: when the file has an error, since Pike then keeps its warnings to itself, before the compiler has answered, and, where Pike does not check the file, for codes the compiler reports.

**Four codes cannot be suppressed by a comment**: `too-many-problems`, `diagnostics-pending` and `compile-timeout` are about the server and not about the code, and `unused-suppression` would be a comment about a comment. The setting can switch them off.

**Suppression comes first, then the setting, then the cap** of `maxNumberOfProblems`. A comment stays used when the setting switches its code off, and what is off takes no room.

The default severities do not change: they stay as [0043](0043-lint-severity-follows-the-compiler.md) set them.

## Alternatives considered

- **`#pragma`.** Pike warns about a pragma it does not know, and the comment would then cause a diagnostic.
- **`#pragma no_deprecation_warnings` and the like for everything.** Pike has such pragmas for deprecation only.
- **An annotation in the documentation**, `//! @ignore unused-local`. It would appear in the generated documentation.
- **A trailing comment on the line itself.** One more form to know, and it does not fit on long lines. It can be added later without breaking the others.
- **One setting per rule**, or an `enabled` list and a `severity` list. More names for the same thing.
- **A project file.** Every editor would share it. Worth its own decision when somebody asks; the values would be the same.

## Consequences

- `tests/lsp/diagnosticRules.test.ts` covers the setting at start-up and on change, both comments, what is not a comment, unused ones, and applies both quick fixes to every problem of a program and to the example of each page in `docs/diagnostics/`: the problem is gone, and `pike` reports nothing it did not report before.
- The list of codes in `extension.package.json` must match the table; the test says so when it does not.

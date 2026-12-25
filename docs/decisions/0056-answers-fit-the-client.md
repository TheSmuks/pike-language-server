# ADR 0056: Answers are fitted to the client in one place

**Date**: 2026-12-25
**Status**: Accepted

---

## Context

The server read three client capabilities and sent the rest regardless. LSP 3.17 says a missing capability is one the client does not have. Neovim 0.10 announces no `snippetSupport`: 247 of the 406 completion items in a four-line file inserted text such as `write(${1:fmt}, ${2:args})` there (#287).

Measured by `tests/lsp/clientFeatures.test.ts`, with a client that announces everything except one capability, for each of 27 settings: 29 answers held something that client had not announced. In addition `workspace/codeLens/refresh` was asked of everyone.

## Decision

**`readClientFeatures` reads the initialize parameters once** into a flat `ClientFeatures`. Nothing else looks at `params.capabilities`, and nothing looks at the client's name.

**The features keep answering in the richest form, and `fitAnswers` takes away what the client did not announce**, on the connection the handlers are registered on. Seven modules write snippets and more write markdown. A check in each is one that the next producer forgets. The cost is one pass over a completion list, and a copy of each item.

What a client gets instead:

| Not announced | Answer |
|---|---|
| Snippets | the name alone. The parameters are types and names of the declaration, which one would have to delete. A keyword is the keyword. The item that only fills in arguments is left out. The `//!` skeleton keeps its text |
| Markdown | plain text. Fences and marks go, code keeps every character |
| Several formats | the first in the client's list that the server writes |
| A tree of document symbols | the flat list, each name with its container |
| Kinds of symbols or completions newer than the first version | the nearest older kind |
| Code action literals | no code actions, and none announced: such a client takes only commands, and every action here is an edit |
| `prepareSupport` | `renameProvider: true` without options, which the specification requires |
| Progress | none. The library's `createWorkDoneProgress` checks this itself |

**Server requests are checked where they are sent**: refreshes and registrations are no answers.

## Consequences

- The record has fields that nothing reads yet: label details, insert-and-replace edits, definition links, code action resolve, and those of diagnostics and tags, whose producers are in other open changes. The table test asserts that the server sends none of the first three.
- A client that announced nothing but coped with a tree, markdown or snippets now gets less. It has to announce what it supports.

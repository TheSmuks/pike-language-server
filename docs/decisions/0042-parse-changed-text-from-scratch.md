# ADR 0042: Parse changed text from scratch

**Date**: 2026-12-19
**Status**: Accepted
**Supersedes**: `decisions/0018` §1 (incremental parsing). The tree cache itself stays.
**Upstream**: [tree-sitter-pike#25](https://github.com/TheSmuks/tree-sitter-pike/issues/25)

---

## Context

`parse()` passed the previous tree to tree-sitter after each edit. Tree-sitter promises the tree of a fresh parse, but only where the grammar has one reading of the text. The Pike grammar is ambiguous in places, for instance a qualified type after a modifier (`protected Foo.Bar x;`), and there the incremental parse can settle on the other reading, even in lines the edit did not touch.

Measured by inserting one blank line and comparing with a fresh parse of the same text: **35 of 1,199 files** from Roxen 6.1, the Pike 8.0 library and the corpus got another tree (93 of 3,597 edits). Reduced case: parse `;protected e.e g(){}{}`, then insert a newline.

A wrong tree lasts until the document is closed. The outline, the highlighting and the symbol table then depend on how the text was typed.

## Decision

A changed document is parsed from scratch. An unchanged one still comes from the tree cache, and tables are no longer rebuilt without need (ADR 0041), so each edit costs one parse.

## Alternatives considered

- **Keep incremental parsing.** About 10 ms per edit instead of ~130 ms on the largest file (rxmltags.pike, 14,000 lines), but wrong answers in 3% of files.
- **Incremental first, then a fresh parse to check it.** Costs more than the fresh parse alone, and answers change under the user.
- **Incremental only where the grammar is unambiguous.** Tree-sitter does not say where that is.

## Consequences

- The outline after a keystroke costs a full parse: ~130 ms on rxmltags.pike, less on smaller files. This is now most of that request's time.
- When the grammar ambiguity is fixed upstream, incremental parsing can return. The test below must then be extended to compare both parses over the corpus.

## Evidence

- `tests/perf/analysisComplexity.test.ts`, "an edited document parses like a freshly opened one": three reduced cases, all failing with incremental parsing.

# ADR 0057: Positions are UTF-16, and the server says so

**Date**: 2026-12-25
**Status**: Accepted

---

## Context

Since LSP 3.17 a client lists the position encodings it knows in `general.positionEncodings` and the server picks one. UTF-16 is the default, and every client must support it. The server answered nothing. Helix lists UTF-8 first, Neovim 0.10 lists only UTF-16.

## What UTF-8 would cost and save

Measured with Bun 1.3 on Pike's library (574 files, 224,665 lines) and Roxen 6.1 (463 files, 198,511 lines).

| | |
|---|---|
| Conversions the server does today | 0. JavaScript strings, web-tree-sitter columns and LSP characters all count UTF-16 units |
| Lines where the two encodings differ at all | 0.24 % and 0.38 % |
| One conversion, given the line's text | about 1 µs |
| Every name of a file, as semantic tokens need | about 1 ms for an average file |
| A location in a file that is not open | its text, which the index does not keep: 0.5 ms (SSD) to 2.3 ms (HDD) to read each file |
| Code that writes or reads positions | about 515 places in 89 files, or one pass over every request and answer |

The server would save nothing, because it has no conversion to drop. A client that works in UTF-8 saves its own, on the positions it receives. References to a name used in 200 closed files would take the server 0.1 to 0.5 s longer, to spare the client a computation it can do on lines it reads anyway to show them. Every place forgotten would be a wrong position on a line with an accent.

## Decision

**UTF-16 only, announced to every client.** The specification allows that answer whatever the client offers, also nothing.

## Consequences

Reconsider when a client appears that does not know UTF-16, or when the parser delivers UTF-8 columns.

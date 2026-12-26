# ADR 0069: A text that costs too much is refused

**Date**: 2026-12-26
**Status**: Accepted
**Extends**: ADR 0042 (a changed document is parsed from scratch), ADR 0051 (what waits for whom at the Pike worker)

---

## Context

The server is one thread, so a parse that takes 20 s stops every answer for 20 s. Three things in tree-sitter made one text do that. All were measured on the parser alone, with the grammar of v1.5.1:

| What | Text | Cost | Why |
|---|---|---|---|
| Reading | 20 KB of `/* a ` | 1.2 s | The lexer looks for `*/` up to the end of the text, finds none, skips a character and starts again: each character is read 2,003 times. Normal code is read 1.0 to 2.0 times. |
| | 20 KB of `"/*` | 0.9 s | The same, 1,667 times. |
| | 20 KB of `#include <` lines | 0.5 s | The same with `>`, 910 times. |
| Two readings | 2,000 chained calls with two arguments | 1.0 s | A comma can belong to the argument list or to a comma expression. Both readings are kept, and comparing them walks the whole chain. 4,000 calls take 4.3 s. |
| Depth | 2,500 `#define` lines after a declaration, or 2,500 calls inside each other | the parser is gone | To free its stack, tree-sitter calls itself once for each level. web-tree-sitter has 64 KB for C calls, and behind them lies its static data. It is overwritten: "memory access out of bounds" for this text and for every later one, until the server is restarted. |

The first two have their cause in the grammar and are fixed there as well ([tree-sitter-pike#30](https://github.com/TheSmuks/tree-sitter-pike/pull/30)). A limit is needed all the same: the grammar has other places with two readings, and new ones come with each change.

The Pike worker has the same shape of problem. A text that crashes the compiler (#349) was compiled again on every request, and after three crashes the server answered "no diagnostics" for 30 s: the file looked clean.

## Decision

**A text over a limit has no tree. The server says so in the file, and answers for all other files as before.**

### The limits (`parserRuntime.ts`)

| Limit | Value | Largest real case (1,112 files of Roxen 6.1 and of Pike's library) |
|---|---|---|
| Characters read | 2,000,000 and 20 times the text | 2.0 times the text |
| CPU time | 500 ms and 20 ms per 1,000 characters, at most 2 s | 383 ms for 221 KB (`FIPS10_4.pmod`) |
| Depth | where V8 stops, between 5,000 and 10,000 levels | 1,313 directives in a row (`keysyms.h`), 67 brackets |
| Inherits and imports of one program | 500 | 224 (`rxmltags.pike`) |
| Bytes of the compiler's messages about one file | 400,000 | none reaches it |

- CPU time and not the clock: on a busy machine a real file must not be refused.
- 20 ms per 1,000 characters is what a table of numbers needs (`({ 1,1,1, … })`, 36 µs for each), the slowest text for its length that is no mistake.
- The read limit is there beside the time limit because it is quick: it stops 60 KB of open comments after 0.1 s instead of 1.7 s, and that text is parsed again on every keystroke.

### Depth

The C stack is moved to a block of 8 MB when the runtime is loaded. Then V8's own limit on calls is met first, and it throws a `RangeError` where the 64 KB used to overflow silently. The parser object that was interrupted is put aside and a new one takes its place. The trees of the other files are whole (40 overflows in a row, all older trees unchanged).

Each overflow leaves 10 to 17 MB behind that nothing can free. So the size of the text is remembered for its file, the file is tried again when it is much less deep, and after 20 overflows no deep text is tried any more.

Any other error of the runtime means that its memory cannot be trusted. The server then says that it must be restarted.

### What the user sees

- The diagnostic `file-not-parsed`, with the reason, beside the compiler's messages.
- Requests that an editor sends by itself have no answer for that file. Rename and commands, which a user asks for and waits for, fail with the reason.
- **A rename is refused when a refused file has the old or the new name in it.** Without that, the use in it would be left out without a word. The rename of a file (ADR 0066) names such a file among the places in doubt.
- A question about another file that inherits or includes the refused one is answered without it, as for a file that cannot be read.

### No second parse

Completion parses a finished copy of the text to know types in a half-typed statement. For a text that took more than 0.6 of its time this is left out, and so is flow typing (ADR 0067), which parses the function once more. A copy that is parsed anyway is parsed once and shared.

### The compiler

- `file-not-compiled` says that the compiler's answer is missing, and why: a crash, a pause after several crashes, a compile that gave up without a word, a request that failed.
- A text that crashed the worker is not compiled again before it or a file on disk changes. What is remembered is a hash of the text and all that is sent with it. After a pause the server asks again by itself.
- A symbol whose module hung the worker is not asked for again before a file on disk changes (#342). Completion waits 500 ms for all symbols together, then answers with `isIncomplete`.
- Errors come first when the messages do not fit.

## Consequences

- A file over the limits had answers before, after seconds. Now it has none. No file of Roxen or Pike comes near.
- Nor does one in which something is being typed: with an unfinished comment, string, bracket, `#include`, `#if` or `#define` put near the top and in the middle of each of those 1,112 files, 0 of 27,813 texts are refused. The slowest takes 358 ms.
- On a machine five times slower than the one that was measured, `FIPS10_4.pmod` would be refused.
- A statement with 2,000 chained calls still costs 1.0 s on each keystroke until a grammar without the two readings is vendored.

## Not taken

- **Parsing in a worker thread.** Every handler walks the tree synchronously, and a WASM tree cannot be shared between threads.
- **An incremental parse** from the previous tree: ADR 0042, and it does not help here. With two readings the second parse of the same text costs as much as the first (1,089 ms against 1,230 ms).
- **Ending the process on an overflow.** All open files would lose their state, and the client gives up after five restarts.

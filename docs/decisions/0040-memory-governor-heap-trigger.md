# ADR 0040: The memory governor compares the V8 heap, not process RSS

**Date**: 2026-12-14
**Status**: Accepted
**Amends**: ADR 0030 (memory budget with demotion)
**Issue**: #205

---

## Context

The memory governor (`memoryGovernor.ts`) checks memory every 10 s. While usage is above `0.8 × memory.budgetMb`, it demotes every non-open index entry (drops its symbol table), evicts half the tree cache and forces a GC. It compared **process RSS** with the budget. The setting itself is documented as "Maximum heap in MB", and the failure the governor was built to prevent (c0d4024) was the **JS heap** reaching the `--max-old-space-size` cap (`max(budget + 256, 1.5 × budget)`, 768 MB at the default).

RSS also counts tree-sitter WASM memory, native buffers and V8's own reservations. Demotion cannot release any of that. On Roxen 6.1 at the default 512 MB budget, RSS was 412–460 MB against a 410 MB threshold, while the heap was 70–190 MB. The governor stayed degraded and demoted on every tick without lowering RSS.

With ADR 0039, global queries rebuild what demotion emptied, so this turned into a rebuild loop. Measured with a stdio client, built server run in place, fresh `XDG_CACHE_HOME`, RXML `module.pmod` and `rxmltags.pike` open, and references on `t_text` six times, 11 s apart:

| trigger | demotions | first query | repeat queries | `t_text` | peak RSS | RSS at end |
|---|---|---|---|---|---|---|
| RSS | 33–47 files every tick | 9.2 s | 1.72–1.89 s | 178 | 414 MB | 413 MB |
| heap | none | 8.2 s | 0.10–0.13 s | 178 | 386 MB | 217 MB |

The 80-query run from ADR 0039 under the heap trigger: no demotion, `t_text` 178 in both orders, median 54 ms, peak RSS 389–399 MB (412–460 MB under the RSS trigger).

## Decision

The governor's default source is `process.memoryUsage().heapUsed`. It measures the memory demotion can release, and the memory the hard cap guards. The budget keeps its documented meaning ("Maximum heap in MB"). Thresholds, hysteresis and the relief action are unchanged.

## Alternatives considered

- **Keep RSS.** It keeps demoting memory it cannot free. With ADR 0039 every global query after a tick rebuilds its files (1.7–1.9 s instead of ~0.1 s), and without ADR 0039 the queries return partial answers (#205).
- **Keep RSS, but skip relief when the heap is small.** This needs two thresholds to answer one question: whether demotion would help. The heap trigger answers it directly.
- **Heap plus `external`/`arrayBuffers`.** WASM linear memory and native buffers would count again, and the governor cannot shrink them.

## Consequences

- A workspace whose heap really grows (many indexed files) is demoted once the heap reaches 0.8 × budget, about 360 MB below the default hard cap. The crash scenario from c0d4024 is still caught, and caught on the metric that causes it.
- Memory that demotion cannot release no longer triggers degraded mode. On Roxen 6.1 the server now runs at 217–399 MB RSS without demoting, against 412–460 MB with constant demotion before.
- Any RSS figure (VS Code's Process Explorer) can exceed the budget by the non-heap share, which is ~200–250 MB with Roxen open. The budget never promised RSS, and the docs say heap.

## Evidence

- `tests/lsp/resourceResilience.test.ts`, "the default source measures the V8 heap, not process RSS": the threshold sits halfway between this process's heap and its RSS. It passes with the heap source and fails with the RSS source.
- The bench numbers above, taken on 2026-12-14 against `/tank/projects/roxen-6.1/server` with the client recipe in AGENTS.md.

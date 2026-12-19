# ADR 0039: Global queries rebuild demoted entries instead of refusing

**Date**: 2026-12-14
**Status**: Accepted
**Supersedes**: the "Degraded mode … returns explicit unavailable errors for global features" decision in `specs/001-resource-resilience/research.md`
**Issue**: #205

---

## Context

Under memory pressure the governor (`memoryGovernor.ts`, ADR 0030) demotes every index entry that is not open: it drops the symbol table and keeps the entry. Global queries (references, rename, call and type hierarchy, implementation, workspace symbol) sweep entries and skip any without a symbol table. The workspace scan behind them skips any file that already has an entry. So a demoted file dropped out of the answer, and the query returned a shorter list with no error.

The resource-resilience contract said global features return `temporarily unavailable under memory pressure` while degraded. `prepareGlobalQuery` had an `isDegraded` option for this, but no handler passed it, so the rule was never in force.

Measured on Roxen 6.1 (stdio client, built server run in place, fresh `XDG_CACHE_HOME`, default 512 MB budget). RXML `module.pmod` and `rxmltags.pike` were open, and references ran on `t_text` plus 79 top-level declarations of `module.pmod`:

| build | `t_text` queried | demotions during run | `t_text` locations | median query |
|---|---|---|---|---|
| before | first | 47, then 366 files | 62 | 52 ms |
| before | last | none | 178 | 56 ms |
| after | first | held (0 files) | 178 | 53 ms |
| after | last | held (0 files) | 178 | 54 ms |
| after, 4096 MB budget | first | none | 178 | 54 ms |

The governor compares process RSS with the budget. RSS was ~420–460 MB against a 410 MB threshold, so the server stays degraded for most of a Roxen session.

## Decision

1. Global queries never answer from a partially demoted index. `restoreEmptyLiveEntries` rebuilds demoted entries along with entries emptied by a rewire, and references and rename still restore only the files that spell the name.
2. A global query holds demotion (`withSweepableIndex`, `WorkspaceIndex.demotionHold`) from the start of the request until its answer is built. While a hold is taken, `demoteNonEssentialEntries` and `demoteEntry` do nothing. The governor's next tick after release demotes as before.
3. The unenforced "unavailable while degraded" rule, the `isDegraded` option and `DegradedGlobalUnavailableError` are removed.

## Alternatives considered

- **Enforce the refusal.** On Roxen the RSS trigger keeps the server degraded, so references and rename would be refused for the whole session. Refusing is honest, but it disables the feature in exactly the workspaces that need it.
- **Rebuild without a hold.** The governor ticks every 10 s and demotes every non-open file. Restoring and sweeping both await, so a tick in between empties what was just rebuilt. The test `a demotion while the query runs does not drop results` fails without the hold.
- **Pin only the entries the query rebuilt.** This is more precise, but it needs per-entry bookkeeping across every sweep. A query-scoped hold is one counter, and demotion only waits a few seconds at most.

## Consequences

- During a sustained burst of global queries, demotion is postponed until the burst ends. In the measured run, the ticks that landed during queries demoted nothing.
- After a demotion, the next global query rebuilds the files it needs, which costs time on that query. With the RSS trigger, demotion repeats every tick while above threshold, so this cost recurs. Whether the governor should compare RSS at all is the second half of #205 and is decided separately.

## Evidence

- `tests/lsp/referencesUnopenedFiles.test.ts`: references and rename after a demotion, and a demotion during the query. All three failed before the change, and the last one fails again with the hold's guard removed.
- `tests/lsp/workspaceIndex.test.ts`: demotion waits while held, a double release does not free an outer hold, and demotion resumes after release.

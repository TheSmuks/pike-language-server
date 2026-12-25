# ADR 0055: CI compares the cost of a build with its base, on the same runner

**Date**: 2026-12-25
**Status**: Accepted

---

## Context

Nothing in CI noticed when a change made the server slower or made it keep more memory. The bench existed (`tools/perf/session-probe.mjs`), but only by hand. GitHub's runners are shared machines of different speed, so a number alone says little.

## Decision

The `performance` job builds the pull request and its base, and replays the same editing session on the test corpus with both, five times each in turn, in one job. It compares the medians (`tools/perf/compare-builds.mjs`) and fails above these limits:

| | Limit | Worst of ten comparisons of one build with itself |
|---|---|---|
| CPU time | 1.10 | 0.990 to 1.024 |
| Peak heap | 1.20 | 0.998 to 1.004 |
| Heap after a forced collection | 1.05 | 0.997 to 1.004 |
| Peak memory (RSS) | 1.08 | 0.987 to 1.013 |

Evidence: [ten jobs, 100 sessions](https://github.com/TheSmuks/pike-language-server/actions/runs/51700519408), no false failure. A deliberate slowdown (CPU 2.27 of the base) and a deliberate leak (retained heap 1.44) both [failed](https://github.com/TheSmuks/pike-language-server/actions/runs/51703881602) [the job](https://github.com/TheSmuks/pike-language-server/actions/runs/51703890553).

Each limit is at least four times the worst difference seen. The peak heap gets more room: 2 of the 100 sessions collected garbage at another moment and peaked near 42 MB instead of 49.

## Alternatives considered

- **Fixed limits in milliseconds and megabytes.** They would have to allow for the slowest runner, and would then hide a regression on a fast one.
- **A stored baseline.** It drifts with the runner image and the Node version, and someone has to renew it.
- **Wall time.** It follows the load of the machine. CPU time does not.
- **Three pairs.** Single runs in one job differ by up to 12% in CPU and RSS. In the same ten jobs the medians of the first three pairs were 0.950 to 1.020 for RSS and 0.966 to 1.018 for CPU, those of five 0.987 to 1.013 and 0.990 to 1.024. A pair takes about 9 seconds.
- **Roxen instead of the corpus.** It is the larger and more telling workload, and CI does not have it.

## Consequences

- A regression below 10% of CPU passes, and several small ones can add up. The bench on Roxen stays the tool for that.
- An accepted cost is paid once: the next pull request is compared with the merged build.

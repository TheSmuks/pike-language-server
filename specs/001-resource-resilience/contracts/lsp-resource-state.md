# Contract: LSP Resource State and User Signals

## Server-to-client notification

Notification method: `pike/resourceState`.

Payload fields:
- `state`: `normal` | `indexing` | `degraded` | `hibernating` | `hibernated` | `waking`.
- `message`: short user-facing text for status bar.
- `reason`: machine-readable reason.
- `startedAtMs`: timestamp.
- `details`: optional object for metrics such as `heapUsedBytes`, `rssBytes`, `cpuUserMs`, `cpuSystemMs`, `heapLimitBytes`, `entriesDemoted`, `filesIndexed`, `filesTotal`.

Client behavior:
- Show persistent states in a non-intrusive status-bar item.
- Do not show modal notifications for routine resource transitions.
- Clear to `normal` when the server sends `normal`.

## WorkDoneProgress

Long operations that block a specific request must use workDoneProgress when supported:
- First global query preparing dependency map/declarations index.
- Full-mode background indexing.
- Wake/rehydration when it blocks a request.

Cancellation:
- Cancellation stops candidate expansion at safe boundaries.
- Cancelled global preparation must not cache partial results as complete.

## Degraded global feature behavior

Global features (workspace symbol, find references, rename, call and type hierarchy, implementation) never answer from a partially demoted index:
- Before sweeping, they rebuild the entries they need that demotion emptied (`restoreEmptyLiveEntries`), exactly as they do for entries emptied by a rewire.
- They hold demotion (`withDemotionHeld`) from the start of the request until the answer is built. The governor's tick waits; demotion resumes after release.
- No partial success: a shorter list with no error is a wrong answer.

This replaced an earlier rule that global features return `temporarily unavailable under memory pressure` while degraded (#205). It was never enforced, and the governor compares process RSS, which on Roxen 6.1 stays above the demotion threshold for the whole session (~420 MB against 410 MB at the default 512 MB budget), so enforcing it would have disabled references there for good.

Open-file hover/completion/diagnostics/semantic tokens over already-indexed closure remain available.

## Operational logs

Required log events:
- degraded-mode entry/exit, including heap/budget reason.
- memory demotion, including entries demoted and heap before/after.
- indexing mode choice and auto-mode fallback reason.
- worker timeout, force-kill, restart, health-check failures, and backoff.
- hibernation enter/exit/wake and save-deadline expiry.
- cache migration/prune counts.

Format follows project logging convention: literal `[INFO]`, `[WARN]`, `[ERROR]`, `[DEBUG]`; no emoji.

# Project Context

This file is auto-discovered by AI coding agents. It provides project-level context that guides agent behavior.

## Project Overview

- **Name**: Pike Language Server
- **Description**: Tier-3 LSP implementation for Pike, using pike as oracle for semantic information and tree-sitter-pike as syntactic parser. VSCode as primary client.
- **Primary Language**: TypeScript 5.x, Node.js 22+

## Build & Run

```bash
# Install dependencies, in every new worktree too (git ignores both results)
bun install
pmp install   # modules/Introspect.pmod; pmp 0.6.0 or newer

# Build
bun run build

# Run tests (serial, single process — this is the gate)
bun test

# Run tests faster while iterating (parallel workers, ~41s vs ~106s)
bun run test:fast

# Type check
bun run typecheck
```

Pike-dependent tests skip when `pike` is missing; set `REQUIRE_PIKE=1` (CI does)
to make that a failure instead. Roxen tests run only with `ROXEN_HOME` pointing at
a real Roxen tree. A test preload (`bunfig.toml`) turns any `process.exit` inside
the runner into a failure — bun otherwise exits 0 and skips every later file.

`bun test` is deliberately serial. `--parallel` implies `--isolate`, so each
file gets its own process and cross-file pollution from global mutable state
stops being detectable — the server is one long-lived process, so that bug class
is real. Use `test:fast` for local iteration, but let the serial run be the
thing you trust before pushing.

### Hazards (measured, not guessed)

- **Index cache lives in `~/.cache/pike-lsp/<workspace>-<hash>/`** (respects `XDG_CACHE_HOME`).
  A second server on the same workspace starts from stubs (entries without symbol tables).
  Benchmarks must set `XDG_CACHE_HOME` to a fresh dir per run, or "cold" numbers are warm.
  Test servers share one per-run cache dir (next item); give a test its own
  `XDG_CACHE_HOME` when the cache state matters (see `tests/lsp/referencesUnopenedFiles.test.ts`).
- **Tests isolate the cache in a preload** (`tests/helpers/isolateTestDirs.ts`): `XDG_CACHE_HOME` and `TMPDIR` point into a
  per-run temp dir that is removed after the run. Bun does not pass that to child processes, so a test
  that spawns a server must pass `env: process.env`, or it writes to the real `~/.cache/pike-lsp` (#202).
- **Indexing is `openFiles` by default (ADR 0031)**: no background scan runs, and the log says
  "openFiles mode — skipping workspace scan". Global features prepare on demand.
- **Indexing a file empties its dependents' symbol tables** (rewire). Anything that sweeps entries
  must call `restoreEmptyLiveEntries` *after* any preparation that indexes files, and background work can
  empty them again before the sweep ends: run it in `fromSteadyTables`, which sweeps again when a table is gone. Anything that follows
  a name into another file reads its table through `liveSymbolTable()`, never from the index directly.
- **pmp 0.6.0 or newer**: the server expects `modules/Introspect.pmod`. Older versions link the module
  under another name, and Introspect-backed tests then fail locally.
- **Run a built server from `server/dist/` in place.** A copied `server.mjs` cannot find the Pike
  worker runtime, and Pike-backed answers silently degrade.
- **The memory governor compares the V8 heap** (ADR 0040): at the default `memoryBudgetMb` (512) it
  demotes non-open files once heapUsed passes ~410 MB. A Roxen session (heap 70–190 MB, RSS ~400 MB)
  no longer triggers it; when it compared RSS it demoted mid-bench (#205). Benches should still check
  the `pike/log` notifications for "demoted", and global queries hold demotion while they run (ADR 0039).
- **Two agents in heavy steps at once get one of them killed** (seen 2026-12-26; the day before, one agent
  with 25 `pike` jobs at once was enough: `systemd-oomd` ends the session with the most processes when memory
  pressure in the user session passes 50 %). A serial
  `bun test` holds up to 190 Pike workers, and the rename sweeps start seven servers. When more than one agent
  works on this machine, each runs a suite, a sweep or a build as `flock ~/.cache/pls-scratch/heavy.lock <command>`,
  one step per lock, and commits before it starts one: what is not committed is all that a kill can cost.
- **Perf bench recipe**: `bun run build`, then `node tools/perf/session-probe.mjs . /tank/projects/roxen-6.1/server <scratch>`
  replays an editing session and prints CPU, RSS, heap, idle cost and latencies. `--cpu-prof <dir>` profiles the server,
  `--answers <file>` saves every answer so two builds can be compared. Alternate old and new builds, and compare CPU ms:
  wall time follows machine load. `node tools/perf/compare-builds.mjs <old repo> <new repo> corpus/files <scratch>` does that, as CI does.
  Server logs arrive as `pike/log` notifications, not `window/logMessage` (only mistakes in the settings do, ADR 0058).
  `library-requests.mjs` counts the CPU of completion and hover with Pike included; `worker-wait.ts` measures who
  waits for whom at the Pike worker (ADR 0051).

## Code Style

Adapted from [TigerStyle](https://github.com/tigerbeetle/tigerbeetle/blob/main/docs/TIGER_STYLE.md) — a style rooted in safety, performance, and developer experience, in that order.

Our design goals are safety, performance, and developer experience. In that order. All three are important. Good style advances these goals. Style is more than readability — readability is table stakes, a means to an end.

### Simplicity and Elegance

Simplicity is not a free pass. It is not a concession or a compromise. Simplicity is how we bring our design goals together, how we identify the "super idea" that solves the axes simultaneously.

Simplicity is not the first attempt but the hardest revision. It takes thought, multiple passes, many sketches. An hour or day of design is worth weeks or months in production.

### Technical Debt

What could go wrong? What's wrong? We prefer the former question, because code, like steel, is less expensive to change while it's hot. A problem solved in production is many times more expensive than a problem solved in implementation, or a problem solved in design.

We do not defer known defects. When we find showstoppers, we solve them. We may lack crucial features, but what we have meets our design goals. This is the only way to make steady incremental progress — knowing that the progress we have made is indeed progress.

### Safety

- Use **only very simple, explicit control flow**. Avoid deep nesting. Use **only a minimum of excellent abstractions** and only when they make the best sense of the domain. Every abstraction introduces the risk of a leaky abstraction.

- **Put a limit on everything.** All loops, queues, and buffers must have a fixed upper bound. Follow the fail-fast principle so violations are detected sooner rather than later.

- **Assertions detect programmer errors.** Unlike operating errors (which are expected and must be handled), assertion failures are unexpected. The only correct way to handle corrupt state is to crash. Assertions downgrade catastrophic correctness bugs into liveness bugs.
  - Assert function arguments, return values, preconditions, postconditions, and invariants. A function must not operate blindly on data it has not checked.
  - **Pair assertions.** For every property you enforce, find at least two code paths where an assertion can be added. For example, validate data right before writing it, and also immediately after reading it back.
  - Split compound assertions: prefer `assert(a); assert(b);` over `assert(a && b);`. The former is simpler to read and provides more precise failure information.
  - Use single-line `if` to assert an implication: `if (a) assert(b)`.
  - **Assert both the positive space** (what you expect) **and the negative space** (what you do not expect). Where data moves across the valid/invalid boundary is where interesting bugs are found.

- **Declare variables at the smallest possible scope** and minimize the number of variables in scope.

- **All errors must be handled.** An analysis of production failures in distributed systems found that 92% of catastrophic failures could have been prevented by correct handling of non-fatal errors. An unhandled error is a latent catastrophic failure.

- **Always motivate, always say why.** If you explain the rationale for a decision, it increases understanding, makes adherence more likely, and shares criteria for evaluating the decision.

- **Be explicit at call sites.** Pass options explicitly to library functions rather than relying on defaults. This avoids latent bugs if defaults change.

- Split compound conditions into simple conditions using nested `if/else`. Split complex `else if` chains into `else { if { } }` trees. Consider whether a single `if` needs a matching `else` branch to ensure both positive and negative spaces are handled.

- State invariants positively. Prefer `if (index < length)` over `if (index >= length)` — the positive form is easier to get right and understand.

### Performance

- Think about performance from the outset, in the design phase — precisely when you can't measure or profile. The best time to get 1000x wins is before code is written.
- Perform back-of-the-envelope sketches with respect to the resources involved (memory, CPU, I/O) and their characteristics (bandwidth, latency). Sketches are cheap. Use them to land within 90% of the global maximum.
- Amortize costs by batching. Give the runtime large enough chunks of work rather than forcing it to zig-zag.
- Be explicit. Minimize dependence on the runtime to do the right thing for you.

### Developer Experience

#### Naming

- **Get the nouns and verbs just right.** Great names capture what a thing is or does and provide a crisp mental model. Take time to find the right name.
- Do not abbreviate variable names. Use long form arguments in CLI: `--force`, not `-f`.
- Add units or qualifiers to variable names, and put them last, sorted by descending significance: `latencyMsMax` rather than `maxLatencyMs`. This groups related variables visually.
- Infuse names with meaning. `allocator: Allocator` is acceptable, but `gpa: Allocator` and `arena: Allocator` are excellent — they tell the reader whether `deinit` should be called.
- When choosing related names, try to find names with the same number of characters so related variables line up in the source.
- Think of how names will be used outside the code — in documentation, commit messages, and communication. A noun is often a better descriptor than a present participle because it composes more clearly for derived identifiers.
- Don't overload names with multiple context-dependent meanings.

#### Comments and Documentation

- Don't forget to say **why**. Code alone is not documentation. Use comments to explain why you wrote the code the way you did.
- Don't forget to say **how**. When writing a test, describe the goal and methodology at the top.
- Comments are sentences: capitalize, use punctuation. Inline comments after code can be phrases.
- Write descriptive commit messages that stand on their own in `git blame`. A PR description is not stored in git.

#### State and Scope

- Don't duplicate variables or take aliases to them. This reduces the probability that state gets out of sync.
- Calculate or check variables close to where they are used. Don't introduce variables before they are needed, don't leave them around where they are not. Most bugs come down to a semantic gap caused by distance in time or space.
- Use simpler function signatures and return types to reduce dimensionality at the call site. `void` trumps `boolean`, `boolean` trumps a complex object, a discriminated union trumps a nullable.

#### Off-By-One Errors

- The usual suspects are casual interactions between an **index**, a **count**, or a **length**. Treat them as distinct types with clear conversion rules: index (0-based) to count (1-based) requires +1; count to length/size requires multiplication by the unit. Including units and qualifiers in variable names makes this explicit.

### Function Shape

- There is a sharp discontinuity between a function fitting on a screen and having to scroll. For this physical reason, observe a **hard limit of 50 lines per function**.
- Centralize control flow. When splitting a large function, keep branching in the parent and move non-branchy logic to helpers. [Push `if`s up and `for`s down](https://matklad.github.io/2023/11/15/push-ifs-up-and-fors-down.html).
- Centralize state manipulation. Let the parent keep all relevant state in locals, use helpers to compute what needs to change. Keep leaf functions pure.
- Good function shape is often the inverse of an hourglass: a few parameters, a simple return type, and meaty logic in between.

### Module and File Size Guidelines

| Metric | Guideline | Action if exceeded |
|--------|-----------|-------------------|
| File length | 500 lines | Split into focused modules |
| Function/method length | 50 lines | Extract helpers |
| Module exports | 20 public symbols | Re-evaluate module boundary |
| Nesting depth | 4 levels | Flatten with early returns or extract |


## Project Structure

```
server/           # LSP server (TypeScript, vscode-languageserver-node)
client/          # VSCode extension that hosts the LSP server
server/pike/      # Pike runtime shipped with the server — worker.pike + Common.pike
tools/pike-oracle/ # Dev-only: invokes pike, captures ground truth, compares LSP output
tools/roxen-lab/  # Dev-only: Docker Roxen 6.1 environment and parse oracle
corpus/           # Pike files covering language features the LSP must handle
  files/          # Actual Pike source files
  manifest.md     # Inventory of files and what features each exercises
docs/             # Investigation results, interface documentation
  decisions/      # Architecture Decision Records
decisions/        # Root-level decision documents
```

## Testing

- All new features must include tests
- Bug fixes must include regression tests
- Run the full test suite before submitting a PR
- Tests must be deterministic: no reliance on external services, wall-clock time, or random state unless explicitly controlled
- Test expected output must come from `pike`, not from hand-written expectations (canary tests are the sole exception)
- Prefer integration tests over mocks — mocks invent behaviors that never happen in production

### Fixing a bug: prove, fix, pin

Three rules, in order. None is optional.

**1. Prove it with `pike` before you fix it.** A suspected bug is a hypothesis
until the real compiler rules on it. Write the minimal `.pike` file, run it, and
paste the output into the commit or PR:

```bash
$ cat fe.pike
int main() {
  array(string) items = ({ "a" });
  foreach(items; int idx; string val) { write(idx + ":" + val + "\n"); }
  return 0;
}
$ pike fe.pike
0:a          # compiles and runs -> the construct is valid, the LSP is wrong
```

This cuts both ways, and that is the point — it tells you *which side* is wrong.
`foreach(items; k; v)` with undeclared `k`/`v` gives `Undefined identifier k.`,
which proved the bare form assigns to existing variables and must NOT declare
them; a test asserting otherwise was encoding a bug. Never "fix" code to satisfy
a test whose expectation you have not verified against `pike`.

**2. Pin it with a regression test that you have seen fail.** A regression test
that has never failed proves nothing. Revert the fix, watch the test go red,
restore the fix, watch it go green — then keep it. State that you did this.
For a bug fixed in a dependency (grammar, wasm), the test lives on *both* sides:
the dependency pins the mechanism, this repo pins the user-visible behaviour,
because a bad artifact can be vendored here without the dependency noticing.

**3. Zero errors and zero warnings.** This includes pre-existing ones, and
includes warnings from the tools themselves (esbuild, tsc, quality-gates).
"It was already failing" is not a disposition — see Operating Principle 9 for
the three permitted outcomes. If a check is noisy because it is wrong, fix the
check and prove the fixed check still catches a real defect.

## Error Handling

- **Do not suppress errors.** Catching an exception and continuing silently is a bug.
- **Errors must be distinguishable from success.** A function that returns plausible-looking output when it has failed has broken its contract with every caller.
- **Fail at the boundary.** Validate inputs at system edges (user input, network responses, file I/O). Trust internal code.
- **Wrap, don't expose.** When wrapping an error from a dependency, add context.
- **No lying.** If an operation partially fails, do not return a success result with some fields silently missing. Return an error or a structured result that preserves the truth.

## CI/CD

CI uses separate workflow files, one concern per file. See [docs/ci.md](./docs/ci.md) for the full guide.

| Workflow | Purpose |
|----------|---------|
| `ci.yml` | Lint, typecheck, test — project-specific jobs |
| `commit-lint.yml` | Conventional commit enforcement |
| `changelog-check.yml` | Changelog structure |
| `blob-size-policy.yml` | Rejects oversized files (PRs only) |
| `branch-cleanup.yml` | Deletes merged feature branches |
| `limitations-pull-request.yml` | A PR that closes an issue of `docs/known-limitations.md` removes its line |
| `limitations-live.yml` | Daily and on `main`: the listed issues are still open |

## Agent Behavior

Agents can invoke the Hermes skill `pike-merge-to-main` to automate the PR lifecycle after completing feature work. To cut a release, follow [Releasing](#releasing).

When an AI agent is working in this repository:

1. **Always create PRs for changes.** Do not push directly to `main`.
2. **Run available validation before requesting review.** Execute lint, type-check, and test commands before declaring work complete.
3. **Read before editing.** Read the full file or section before making changes.
4. **Check references before renaming.** Use `grep` or language-server tools to find every consumer of a symbol before changing it.
5. **One concern per commit, one pull request per item.** A pull request addresses one issue, feature or backlog item, in commits of one concern each. Do not bundle unrelated refactors, and do not split one item into a stack of pull requests: every pull request costs a review, a CI run and a CHANGELOG conflict.
6. **Update documentation in the same change.** If code behavior changes, update comments, doc strings, and relevant docs in the same commit.
7. **Preserve invariants.** If the codebase has patterns, follow them. Do not introduce a new pattern without removing the old one.
8. **Clean up after yourself.** Remove unused imports, dead code, and temporary files.


## Operating Principles

1. **Tests are ground truth.** Pike is the oracle, and you ask it by running `pike`. Every test derives expected output from pike.
2. **No phase begins until the previous phase is 100% complete.** "Mostly working" is not done.
3. **Specific failures, not category labels.** Describe failures precisely: input X produces output Y at position Z, when it should produce W.
4. **The oracle tooling can be wrong.** Audit it. Canary tests catch tooling bugs.
5. **Decisions go in decisions/.** Write the decision document before committing.
6. **Run Pike code through `pike` before you rely on it.** Agent priors on Pike are unreliable; the compiler on this machine is not.
7. **Consult docs/lsp-references.md before designing an LSP architectural pattern.** Other LSPs have solved most hard problems; understand their solutions before inventing your own.
8. **File findings in dependency projects.** When work surfaces a bug or limitation in a dependency (tree-sitter-pike, pmp, pike-introspect, punit-tests), don't work around it silently. File an issue against the dependency. The issue must include: (a) a minimal reproduction, (b) expected vs actual behavior, (c) a link back to the LSP test or finding that surfaced it. Add a TODO in the LSP code or an entry in docs/known-limitations.md referencing the upstream issue URL. When the upstream fix lands, remove the workaround.
9. **No silently ignored pre-existing defects.** When a pre-existing issue is discovered during work, you MUST either (a) file it as a GitHub issue with context, (b) fix it if within scope of the current task, or (c) file it and add one line with the issue link to `docs/known-limitations.md`, when users should know about it. Never pass silently. Triggers include: `test.skip`/`test.skipIf` without documented reason, commented-out tests, workarounds missing upstream issue links, bare `// TODO`/`// FIXME` comments without linked issues. The `pike-no-ignored-defects` skill has detailed examples.

## Conventions

### Commits

Follow [Conventional Commits](https://www.conventionalcommits.org/):

```
<type>[optional scope]: <description>
```

Types: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`

### Branches

Follow [Conventional Branch](https://github.com/nickshanks347/conventional-branch) naming:

```
<type>/<short-description>
```

### Changelog

Follow [Keep a Changelog](https://keepachangelog.com/). Update `CHANGELOG.md` under `[Unreleased]` for every user-facing change.

### Releasing

The release version is recorded in **four** places that must stay in lock-step:
`.template-version`, the `README.md` `template-vX.Y.Z` badge, the `AGENTS.md`
"generated from … version **X.Y.Z**" line, and the `CHANGELOG.md` heading. **Do not edit these by
hand** — run the bump script, which updates all of them (and rolls
`[Unreleased]` → the new version) atomically:

```bash
scripts/bump-version.sh <X.Y.Z>          # e.g. scripts/bump-version.sh 0.8.38
```

It intentionally does **not** touch `package.json` (the extension/VSIX version
is decoupled). Then commit as `chore: cut vX.Y.Z`, merge to `main`, and
`gh release create vX.Y.Z --target main` (publishing the release triggers the
VSIX build + Marketplace publish via `release.yml`). The release is done only
when that run is green: its last jobs, "offered to users", run `scripts/check-published.ts`
and fail unless the Marketplace and npm offer the new version. Both use
trusted publishing (OIDC): no stored token, but each site's policy names `release.yml`.
A new npm policy expires unless a publish succeeds within 2 days: set it up, then publish at once.
Before a release that changes `release.yml`, do a dry run: `gh workflow run release.yml --ref <branch>`.

A release also carries `SHA256SUMS` and a signed build provenance attestation for
every file. A user checks a download with:

```bash
sha256sum --check --ignore-missing SHA256SUMS    # the file is complete
gh attestation verify <file> --repo TheSmuks/pike-language-server \
  --signer-workflow TheSmuks/pike-language-server/.github/workflows/release.yml \
  --source-ref refs/tags/vX.Y.Z                  # release.yml built it from that tag
```

Keep `--source-ref`: dry runs sign what they build too, from a branch. The npm package
has npm's own attestation (`npm audit signatures`).

## Template Version


This project was generated from `ai-project-template` version **0.10.2**. See [`.template-version`](./.template-version) for the current release. Agents can read this file to determine which conventions and files to expect. Bump it (and every other version marker) with [`scripts/bump-version.sh`](./scripts/bump-version.sh) — see [Releasing](#releasing).


<!-- SPECKIT START -->
For additional context about technologies to be used, project structure,
shell commands, and other important information, read the current plan:
`specs/002-tiger-style-enforcement/plan.md`
<!-- SPECKIT END -->

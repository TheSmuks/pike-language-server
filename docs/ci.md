# CI guide

One workflow file per concern, so one can be read, re-run or switched off
without the others. `tests/tooling/ciGuide.test.ts` fails when a workflow or a
job is missing here, or is listed here and does not exist.

## Workflows

| Workflow | Runs on | Purpose |
|---|---|---|
| `ci.yml` | pull request, push to `main`, by hand | Lint, typecheck, tests, installable artifacts |
| `commit-lint.yml` | pull request, push to `main` | Conventional commit messages |
| `changelog-check.yml` | pull request, push to `main` | Structure of `CHANGELOG.md` (`scripts/validate-changelog.js`) |
| `blob-size-policy.yml` | pull request | Rejects files over 1 MB, or over the repository variable `BLOB_SIZE_LIMIT` |
| `branch-cleanup.yml` | pull request closed | Deletes the branch of a merged pull request |
| `dep-update.yml` | Mondays, a change of `pike.json`, by hand | Opens a pull request with new pmp dependencies, then starts `ci.yml` on it |
| `limitations-pull-request.yml` | pull request | Fails a pull request that closes an issue of `docs/known-limitations.md` and keeps its line. Reads the pull request only, never the network |
| `limitations-live.yml` | daily, push to `main`, by hand | Asks GitHub whether the listed issues are still open. Never runs for a pull request |
| `release.yml` | release published, by hand (dry run) | Builds, checks and publishes every artifact |

Every workflow that runs on pull requests cancels its older run on the same
branch, except `limitations-pull-request.yml`: cancelling kept the run that had
read the old text of the pull request. Each declares the permissions it needs and no more.

Pull requests into any branch are checked, so a stacked one is checked like one
into `main`. `gh workflow run ci.yml --ref <branch>` starts a run by hand.

## Jobs of `ci.yml`

| Job | Pike | What it checks |
|---|---|---|
| `repository-guards` | no | ADR numbers are unique; every imported package is declared |
| `typecheck` | no | `bun run typecheck` on Linux, macOS and Windows |
| `pike-fmt` | no | The Pike sources are formatted |
| `unit-tests` | no | `bun run test:non-pike` on Linux, macOS and Windows |
| `quality-gates` | no | `scripts/quality-gates.sh --all`, and no regular expression in `server/src` takes longer than its text is long (`scripts/check-regexp-cost.ts`) |
| `smoke-test` | yes | The built server and the standalone bundle answer real requests |
| `distributions` | yes | Each artifact (`tarball`, `npm`, `binary`, `vsix`) serves LSP outside the checkout, and its `check` command finds a mistake |
| `release-binaries` | yes | All five release binaries can be built |
| `binary-starts` | no | Each release binary, on the system it is for (Linux and macOS on x64 and arm64, Windows on x64): initialize, an outline, shutdown and exit with code 0, and the version it names (`scripts/check-handshake.mjs`) |
| `vscode-integration` | yes | The extension in a real VS Code (`scripts/test-vscode.sh`) |
| `test` | yes | Once with Pike 8.0.1116 and once with 8.0.1956, the newest stable release: `bun run test` with `REQUIRE_PIKE=1`, then the Pike tests (`scripts/test-pike.sh`) |
| `performance` | yes | CPU time, peak heap, retained heap and peak memory of a session on the corpus, this build against its base (`tools/perf/compare-builds.mjs`) |
| `dispatched-status` | no | In a run started by hand only: posts the result as a commit status, because GitHub does not show such a run on the pull request |

## Jobs of `release.yml`

| Job | What it does |
|---|---|
| `verify-release` | Checks that the tag is on `main` and matches `.template-version`; every build needs it |
| `build-vsix` | Builds the VSIX, attaches it to the release and publishes it to the Marketplace |
| `build-binaries` | Builds the standalone binaries for five platforms and attaches them |
| `build-tarball` | Builds the standalone tarball and attaches it |
| `publish-npm` | Publishes the npm package |
| `checksums` | Writes `SHA256SUMS` over the VSIX, the binaries and the tarball, signs a build provenance attestation for each, and attaches the sums |
| `verify-published` | Asks the Marketplace and npm which version they offer |

A dry run builds, checks and attests everything and publishes nothing:
`gh workflow run release.yml --ref <branch>`. Each step that publishes has the
condition `github.event_name == 'release'`, and
`tests/tooling/releaseWorkflow.test.ts` fails when one does not. The
attestation itself is public and permanent, so a dry run leaves one behind.

The Marketplace and npm accept a release from the file name `release.yml`
only. Do not rename it. See "Releasing" in `AGENTS.md`.

## Pike in CI

The jobs marked "yes" use the action `.github/actions/setup-pike-introspect`.
It builds Pike from the source release (input `pike-version`, 8.0.1116 when not given), puts `pike` and `pmp` on
`PATH`, exports `PIKE_BINARY`, and installs the pmp modules `Introspect` and
`PUnit`.

- The build is cached. The key holds the Pike version and the runner image,
  because a Pike built on one image links against that image's libraries. The
  first run on a new image takes several minutes longer.
- The oracle snapshots come from 8.0.1116. Its parser says "syntax error,
  unexpected '('"; the parser of 8.0.1956 says "syntax error". The snapshot
  test ignores that one difference when the versions differ.
- The action fails when the `Image` or `Parser.HTML` module is missing. Pike's
  configure drops a module it cannot build without an error.
- `REQUIRE_PIKE=1` makes a missing Pike a failure. Without it, tests that need
  Pike skip.

## Adding a check

- A check of this project's code goes into `ci.yml`: a step when an existing
  job has what it needs, a job when it can fail for its own reasons.
- A policy that has nothing to do with the code gets its own workflow file.
- A step that downloads something retries: `curl --fail --location --retry 5
  --retry-all-errors --output <file> <url>`, or `bash scripts/retry.sh
  <command>` for everything else. `bun scripts/check-fetch-retries.ts` lists
  the steps and scripts that do not, and the test gate runs it.
- A new job goes into the table above and into the `needs` list of
  `dispatched-status`. Otherwise a run started by hand reports success without
  it.
- Show the check failing on a real defect before relying on it.

## Tests that need more than `bun test`

`bun test` runs everything under `tests/`, serially and in one process (see
"Build & Run" in `AGENTS.md` for the reason). Some groups are worth running
alone:

```bash
bun test tests/lsp/       # the server, in process
bun test tests/perf/      # work per request on generated workspaces, no Pike
bash scripts/test-pike.sh # the Pike worker, with PUnit
```

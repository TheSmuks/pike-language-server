# Debugging the Pike extension

This project has two very different debug surfaces:

1. **The LSP server** — TypeScript, runs headless, answers requests (hover,
   completion, semantic tokens, diagnostics, …). This is where most logic lives
   and where most bugs are.
2. **The VSCode client** — a thin extension that spawns the server and wires it
   to the editor (status bar, commands, TextMate grammar, semantic-token theme
   mapping).

Most "the extension is broken" reports are really "the server returned the wrong
thing" or "the manifest wired it up wrong." You can diagnose almost all of it
**without opening VSCode** using the headless probe below.

## Headless LSP probe — the fast loop

`scripts/lsp-probe.ts` boots the real server in-process (same code path as
production) and fires a single LSP request against a Pike file, printing a
decoded result. No VSIX, no install, no editor.

```bash
bun run probe tokens      corpus/files/basic-types.pike      # semantic tokens, decoded
bun run probe tokens      corpus/files/basic-types.pike --summary  # counts per token type
bun run probe hover       corpus/files/basic-types.pike 7:5  # hover at line 7, col 5 (1-based)
bun run probe complete    somefile.pike 12:3                 # completion
bun run probe define      somefile.pike 12:3                 # go-to-definition
bun run probe symbols     somefile.pike                      # document symbols
bun run probe diagnostics somefile.pike                      # waits for publishDiagnostics
bun run probe capabilities                                   # what the server advertises
bun run probe raw textDocument/foldingRange somefile.pike    # any method, escape hatch
```

Positions are **1-based** `line:col` (as the editor shows them); the probe
converts to LSP's 0-based coordinates.

### Reading the `tokens` output

Syntax highlighting comes from **two independent systems** — this is the single
most important thing to understand when highlighting looks wrong:

| Layer | Source | Covers |
|-------|--------|--------|
| TextMate grammar | `client/syntaxes/pike.tmLanguage.json` | keywords (`int`, `if`, `return`), strings, comments, numbers, operators |
| Semantic tokens | LSP server → `semanticTokenScopes` in `package.json` | identifiers: which name is a variable vs function vs method vs type |

`bun run probe tokens <file>` shows only the **semantic** layer. If you run it on
`basic-types.pike` you will see that `int`/`float`/`string` keywords produce **no
token** — that is correct; those are the TextMate grammar's job. So:

- **Identifier colored wrong** (a function name looks like a variable) → semantic
  tokens. Check the probe output and `semanticTokenScopes` in the manifest.
- **Keyword/string/comment not colored** → TextMate grammar, not the server. The
  probe cannot see this layer; test the grammar directly (below).

## Testing the TextMate grammar

The TextMate layer has its own tests — they do not involve the server:

```bash
bun test tests/tooling/tmLanguage.test.ts
bun test tests/tooling/tmLanguage-tokenization.test.ts
```

## Fast rebuild (watch mode)

```bash
bun run watch:server   # rebuilds server/dist/server.mjs on change (~1s)
bun run watch:client   # rebuilds client/dist/extension.cjs on change (~100ms)
```

These wrap esbuild in watch mode **and** replicate the post-processing that the
one-shot build scripts do (WASM asset copies for the server, the import-meta
polyfill site for the client), so the watched output is actually runnable — a
bare `esbuild --watch` would skip those and emit a subtly broken bundle.

## Interactive debugging inside VSCode (optional)

For breakpoint debugging in a live editor, `.vscode/launch.json` provides an
**"Extension + Server"** compound: press F5, and it opens an Extension
Development Host with the extension loaded from source, attaches to the client,
and attaches the Node debugger to the server subprocess (port 6009, which the
extension opens automatically in debug mode). Breakpoints in `client/*.ts` and
`server/src/**/*.ts` both hit.

## Two manifests, one source of truth

There are **two** extension manifests:

- `extension.package.json` — **the single source of truth for `contributes`**
  (grammars, languages, `semanticTokenScopes`, commands, the full config
  schema). Packaged into the VSIX (VSIX layout: grammar at `syntaxes/…`).
- `package.json` — the bun project manifest, which VSCode also reads when you
  F5-debug from source (dev layout: grammar at `client/syntaxes/…`).

**Edit `contributes` only in `extension.package.json`.** `package.json`'s
`contributes` is generated from it by `scripts/sync-manifest.ts`, which rewrites
the grammar/language-configuration paths to the `client/` dev layout. The sync
runs automatically at the start of `bun run build:extension`, and the
`manifest stays in sync` test (`tests/lsp/manifestSync.test.ts`) fails CI if the
two ever drift. Run it manually with `bun run manifest:sync`; check without
writing via `bun run manifest:check`.

These previously drifted by hand (different config descriptions, and
`extension.package.json` declared ~15 settings the root one omitted), which made
behavior differ between F5 and an installed VSIX. The generator removes that
whole class of bug.

## Known cleanup

`scripts/build-client.sh` (and the watch wrapper) contain a `sed`/replace of
`var import_meta = {}` that is now a **no-op** — esbuild ≥0.28 no longer emits
that form for CJS. Harmless today, but verify web-tree-sitter WASM resolution in
the client still works if you touch the client bundle format.

## Extension-host memory

`bun run --cwd tests/integration memory-probe` launches a real VSCode, activates
the extension, opens Pike's own stdlib largest-first, and reports memory from
*inside* the extension host, with the language-server child sampled from `/proc`
at the same instant.

It exists because the two are easy to confuse. VSCode's process explorer nests
the language server under the extension host, so the server's RSS reads as the
host's. They are separate processes with separate budgets, and the fixes are
different.

Measured 2026-07-30 (40 largest stdlib files, Pike 8.0.1116, node 22):

| | before activate | settled | growth |
|---|---|---|---|
| extension host RSS | 146–148 MB | 174–182 MB | **+28–34 MB** |
| extension host heap | 25–27 MB | 47–53 MB | +22–26 MB |
| language server RSS | — | 233–239 MB (peak ~340 MB) | — |

So roughly **147 MB of the extension host is VSCode's own floor**, before any of
our code runs. What this extension adds to the host is tens of megabytes, most
of it VSCode holding document text and symbols for open files. Forcing semantic
tokens (which are off by default) accounts for about 6 MB RSS of that across 40
large files — real, but not the story.

The number people actually notice is the server's, and that is the one
`memory.budgetMb`, the heap cap and the lazy cache exist to bound. See
`decisions/` and the perf work for that side. Read the server's settled figure
no sooner than 60s after load: the burst is a transient high-water mark that V8
returns (~340 MB → ~235 MB here).

`PIKE_PROBE_NO_TOKENS=1` skips the semantic-token requests to measure the
default path. `PIKE_PROBE_WORKSPACE` opens a real workspace (Pike's stdlib, a
Roxen checkout) instead of the in-repo corpus, and `PIKE_PROBE_FILES` sets how
many files to open.

### Where the multi-gigabyte figure comes from

Measured 2026-07-30 with Pike's stdlib as the workspace and 60 files open:

| | before our extension activates | settled |
|---|---|---|
| whole VSCode tree, summed RSS | 1411 MB | 1549 MB |
| whole VSCode tree, summed PSS | 859 MB | 925 MB |

Two things matter here.

**Most of it is VSCode.** Its floor with `--disable-extensions` and nothing open
is already ~1.4 GB RSS. At settle the largest processes are the renderer
(261 MB PSS), our language server (186 MB), the extension host (134 MB, of
which ~148 MB RSS was VSCode's own floor before we activated), the main process
(113 MB) and the GPU process (78 MB).

**Summed RSS double-counts.** Electron runs a dozen processes sharing one large
binary, and RSS charges those pages to every one of them. PSS divides each
shared page by the number of processes mapping it, and comes out ~40% lower.
Any figure obtained by adding up per-process RSS — including VSCode's own
process explorer — overstates the real footprint.

This extension's own share at settle is the language server (~186 MB PSS /
~248 MB RSS), the Pike worker (~23 MB PSS), and ~40 MB of extension-host growth.

### Comparing two server builds

`bun run scripts/measure-server-memory.ts <server.mjs> [--files N] [--settle S]`
drives a build directly over stdio, with no VSCode in the way, so two builds can
be compared with one variable. It uses the same heap cap the VSCode client
passes, and reports peak and settled separately.

Paired runs, 60 largest stdlib files, v0.8.49 (pre-Roxen) against current:

| run | current settled RSS | v0.8.49 settled RSS |
|---|---|---|
| 1 | 247 MB | 275 MB |
| 2 | 231 MB | 228 MB |
| 3 | 230 MB | 234 MB |

Within noise of each other — the Roxen work cost nothing measurable. Note the
first run of each is high: page cache is cold, and peak in particular swings
320–410 MB on GC timing alone. Always take at least three paired runs before
calling a difference real.

## Measuring Go to Definition the way a user clicks

`tools/lsp-audit/cold-click-sweep.ts` starts the built server over stdio with an
empty cache for every Pike file below a root, opens that one file, and asks for
the definition of every reference at once. Nothing is warmed up. This is the
number to quote for Ctrl+click; an in-process test or a sampled run is not.

```bash
bun run build     # the sweep runs server/dist; do not rebuild while it runs
bun tools/lsp-audit/cold-click-sweep.ts /path/to/roxen/server after.tsv --jobs 4
bun tools/lsp-audit/cold-click-diff.ts before.tsv after.tsv       # lost, moved and new answers
bun tools/lsp-audit/cold-click-classify.ts /path/to/roxen/server after.tsv  # why the rest is empty
```

To time two builds, run `--jobs 1` on a quiet machine, alternate them, and name each
with `--server`. A second checkout needs `server/dist`, `server/pike` and `modules/`:
without `modules/` the Pike worker cannot answer `resolve`, about 250 clicks turn
empty and the times mean nothing.

Use `--match base_server/` or `--every 10` while iterating. Verdicts:

| Verdict | Meaning |
|---|---|
| `ok` | the target line holds the name |
| `whole-file` | the target is a file: a module, a program, an inherit |
| `alias`, `self-reference`, `quoted-target` | right answers whose line does not hold the name: `add_constant("name", other)`, `this`, `inherit "file"` |
| `self-line` | the target is the clicked line: macro parameters, declarations |
| `empty` | no answer, cold or warm |
| `empty-then-answered` | nothing at first, an answer when asked again; must be 0 |
| `wrong:…` | the target line does not hold the name; must be 0 |

To compare two builds, run both at the same time, with `--server` naming the
other build's `server.mjs`: a result that depends on the machine's load then
shows up as a difference between two runs of the same build.

A Roxen sweep takes about ten minutes with four jobs. Latencies (column `ms`)
are only comparable between runs with the same `--jobs`.

## Checking rename and references

Four sweeps judge rename and Find References on a whole workspace. The test suite
runs them on `corpus/files` and on the small workspaces of `tests/fixtures/rename`
(`tests/tooling/rename-reference-sweeps.test.ts`), each time in three states: every
file open, one file open without a cache, and one file open on the cache that an
earlier session left.

```bash
bun run audit:rename                      # 2,054 names in three states
bun run audit:rename --fixtures tests/fixtures/rename   # 41 programs of their own
bun run audit:rename-used --sample 2000   # the same renames, to names in use
bun run audit:file-rename                 # every file of the corpus, to a new name
bun run audit:file-rename --fixtures tests/fixtures/file-rename
bun run audit:file-rename-programs        # 162 ways to name a file, about 30 s
bun run audit:references                  # 819 uses in three states
bun run audit:references --root /path/to/roxen/server --sample 400 --uses uses.json --missing missing.tsv
```

- **`audit:rename`** renames every name through the server, from declarations and
  from uses, applies the edits to a copy, and runs the programs with `pike` before
  and after. A program must exit with the same status and print the same output.
  Files that no program runs are compiled only, which sees less, and are counted
  apart; so are files that Pike rejects as they are. A refusal must have one of the
  reasons the server has, and a use must give the same answer as the declaration.
  Programs that print
  the time are found by running them twice, more than a second apart, and are not
  counted.
- **`audit:rename-used`** asks for the same renames again, with other names of the
  program as the new one. `broken` are edits that change a program; `needless` are
  refusals of edits that Pike says change nothing. Some of those are right all the
  same, because no program runs the place. The test suite takes a sample of both
  workspaces and allows no broken one. `--state` picks one of the three states.
- **`audit:file-rename`** renames every file as an editor does: it asks
  `workspace/willRenameFiles`, applies the answer to a copy, renames the file, and
  runs the programs with `pike` before and after. `broken` are programs that changed
  without a word from the server, and there may be none. `flagged` are renames whose
  message names places in doubt, with or without edits for the others; `declined` are
  those that got a reason and no edits. `--no-edits` shows what breaks without the server,
  `--used` takes names that the workspace has already. The test suite runs it in
  `tests/tooling/file-rename-sweep.test.ts`.
- **`audit:file-rename-programs`** does the same for the programs of
  `tests/fixtures/file-rename-programs/shapes.ts`. Each is one way to name a file, or
  one new name that is in use, with the outcome it must have. Add a shape there when a
  rename breaks something. A word after the command runs the programs whose name has it.
- **`audit:references`** asks for the definition of every identifier, and then
  checks that the references of each declaration contain its uses. On Roxen most
  of the time goes into the definitions; `--uses` keeps them for the next run and
  compares two builds on the same uses.

All of them run in process by default. `--server server/dist/server.mjs` tests a build.

What fails today is listed in `tools/lsp-audit/known-failures/`. The lists may only
get shorter: a new failure fails the test, and so does a listed one that passes.
Delete the entry in the change that fixes it. Of the renames, only `refused` has
entries: those that would break the program, or could.

## Editing files at random

`tools/edit-fuzz/cli.ts` starts a server, edits a file the way people do (typing,
cutting blocks, renaming, unbalanced brackets, several edits in one change), asks
for something after each edit, and gives the original text back. A run fails when
the server exits, logs an error, answers a request with an internal error or not
within 10 seconds, or when its answers for the original text still differ from
those of a server that never saw an edit.

```bash
bun run audit:edit-fuzz                                  # 50 seeds on corpus/files
bun run audit:edit-fuzz --seed 1000 --minutes 20         # as many as fit
bun run audit:edit-fuzz --root /path/to/roxen/server --server server/dist/server.mjs --minutes 20
bun run audit:edit-fuzz --seed 1236 --runs 1             # see one failure again
bun run audit:edit-fuzz --replay case.json               # the JSON after "replay:"
```

A seed fixes the file, the edits and the questions, not the timing: a failure that
needs a race may take a few tries. The report ends with the shortest script that
still fails. The files are read once and never written.

The test suite runs 24 fixed seeds (`tests/tooling/editFuzz.test.ts`) and checks
that a server that breaks a rule is found out. Fix what a run finds, or file an issue and
add it to `tools/edit-fuzz/known-failures.json`; it is then printed as `KNOWN` and
does not fail the run. `harmless` marks a log entry after which the run goes on.
Delete the entry in the change that fixes it.

## Measuring what completion lacks

`tools/lsp-audit/completion-parity-sweep.ts` visits `expr->name` and `expr.name`.
Where Go to Definition finds `name`, completion must offer it right after the
operator and after the first letter, in the finished file and with the rest of the
line not yet typed. The corpus runs in the test suite and must have no miss. For
Roxen, take the same sample of accesses with both builds (about a minute):

```bash
bun tools/lsp-audit/completion-parity-sweep.ts --root /path/to/roxen/server \
  --server server/dist/server.mjs --sample 2000 --seed 280 --jobs 8 --out after.jsonl
```

`tools/lsp-audit/flow-typing-sweep.ts` takes the same options. It visits the accesses
about whose receiver a statement of the same function says something: the last
assignment, a type check, or another use of the same mapping key (ADR 0067). It finds
those by rules of its own, shared with the server in nothing. For `o->name` after
`o = E;` it expects what the server answers for `E->name`.

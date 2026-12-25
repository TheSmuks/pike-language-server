# Installing the Pike Language Server for Helix

A complete, step-by-step setup for Helix — from nothing to a working Pike LSP
with syntax highlighting.

The language server steps were verified with **Helix 25.01.1** on Linux.
Highlighting (step 5) needs **Helix 25.07 or newer**: the Pike grammar uses
tree-sitter format 15, and Helix 25.01 reads formats up to 14. That is read from
Helix's source; the highlighting steps were not run on 25.07.

Helix needs two independent things, and they are configured separately:

| What | Gives you | Needs |
|------|-----------|-------|
| **Language server** | hover, completion, goto, references, rename, diagnostics | `[language-server.pike-lsp]` + `[[language]]` |
| **Tree-sitter grammar** | syntax highlighting | `[[grammar]]` + `hx --grammar build` + highlight queries |

Setting up only the first leaves you with a working LSP and **no highlighting**.
Steps 1–4 cover the LSP; step 5 covers highlighting.

---

## 1. Install Helix

Follow the official instructions: <https://docs.helix-editor.com/install.html>

Verify:

```bash
hx --version
```

## 2. Install the server

Pick **one**. Nothing here requires cloning or building.

[Pike](https://pike.lysator.liu.se/) 8.0+ on `PATH` is optional: compiler
errors and compiler-inferred types need it. Hover, completion, goto, references
and rename work without it.

### a. Native binary — no runtime at all (simplest)

One self-contained executable. No Node, no Bun.

```bash
# pick your platform: linux-x64, linux-arm64, darwin-x64, darwin-arm64, windows-x64.exe
curl -L -o pike-language-server \
  https://github.com/TheSmuks/pike-language-server/releases/latest/download/pike-language-server-linux-x64
chmod +x pike-language-server
sudo mv pike-language-server /usr/local/bin/
```

The binary embeds its own tree-sitter grammar and stdlib index, so it works from
anywhere. It is ~90MB — that is a whole JavaScript runtime inside.

### b. npm — needs Node 18+ (easiest to update)

```bash
npm install -g pike-language-server
```

### c. Tarball — needs Node 18+ or Bun

Download `pike-language-server-standalone-<version>.tar.gz` from the
[latest release](https://github.com/TheSmuks/pike-language-server/releases/latest), then:

```bash
tar xzf pike-language-server-standalone-*.tar.gz -C ~/.local/share
```

Extracts to `~/.local/share/pike-language-server/`. Keep the `.wasm` and `.json`
files next to `server.js` — they are resolved relative to it.

### Verify

```bash
pike-language-server --version    # binary or npm
node ~/.local/share/pike-language-server/server.js --version    # tarball
```

### d. From source

Only if you want to modify the server:

```bash
git clone https://github.com/TheSmuks/pike-language-server.git
cd pike-language-server
bun install
bun run build:standalone
bun run check:standalone   # asserts it really answers LSP
```

## 3. Configure Helix

Add to `~/.config/helix/languages.toml` (create the file if it does not exist).

If you installed the **binary** or the **npm package**, `command` is just the
executable name:

```toml
[language-server.pike-lsp]
command = "pike-language-server"
args = ["--stdio"]
# Optional — see step 6:
# config = { diagnosticMode = "realtime" }

[[language]]
name = "pike"
scope = "source.pike"
file-types = ["pike", "pmod", "mmod"]
comment-token = "//"
indent = { tab-width = 2, unit = "  " }
roots = ["pike.json", ".git"]
language-servers = ["pike-lsp"]
```

If you installed the **tarball** (or built from source), replace the first two
lines with the interpreter plus the path to `server.js` — everything else is
identical:

```toml
command = "node"                                    # or "bun"
args = ["/home/you/.local/share/pike-language-server/server.js", "--stdio"]
```

Helix ships no built-in Pike language, so you define it yourself. Two fields are
easy to omit and both are fatal:

- **`scope` is mandatory.** Without it Helix rejects the *entire* user language
  config — every language, not just Pike — and falls back to defaults.
- **`file-types` is what attaches Pike to your files.** Without it, Helix never
  recognises a `.pike` file and the server never starts.

## 4. Verify the language server

```bash
hx --health pike
```

You want a green check next to the command you configured, here
`pike-language-server`:

```
Configured language servers:
  ✓ pike-language-server: /home/you/.local/bin/pike-language-server
```

Then open a Pike file and confirm the server actually attached:

```bash
hx -v some-file.pike
```

`-v` logs LSP traffic to `~/.cache/helix/helix.log`. In another shell:

```bash
grep -c "pike-lsp" ~/.cache/helix/helix.log
```

A non-zero count means Helix and the server are talking. Inside the editor,
`gd` (goto definition), `K` (hover), and `<space>r` (rename) should now work.

At this point the LSP is fully working, but the file is **not highlighted**.

## 5. Syntax highlighting

Highlighting is tree-sitter, entirely separate from the LSP. It needs a
compiled grammar **and** highlight queries — one without the other gives you
nothing.

Add the grammar to the same `~/.config/helix/languages.toml`:

```toml
[[grammar]]
name = "pike"
source = { git = "https://github.com/TheSmuks/tree-sitter-pike", rev = "v1.5.1" }
```

Fetch and compile it, then install the queries of the same version:

```bash
hx --grammar fetch
hx --grammar build
mkdir -p ~/.config/helix/runtime/queries/pike/
curl -fL -o ~/.config/helix/runtime/queries/pike/highlights.scm \
  https://raw.githubusercontent.com/TheSmuks/tree-sitter-pike/v1.5.1/queries/highlights.scm
```

`hx --grammar fetch` and `build` operate on *every* grammar Helix knows about,
so they take a while and may report unrelated grammars failing — that is
expected and harmless. Only the Pike result matters:

```bash
hx --health pike
```

```
Tree-sitter parser: ✓
Highlight queries: ✓
Textobject queries: ✘
Indent queries: ✘
```

`Textobject` and `Indent` stay `✘`: these steps install the highlight queries only.

## 6. Optional configuration

Server settings go in a `config` key on the language-server block you already
created. Helix delivers it as `initializationOptions`, where the server reads
its options:

```toml
config = { diagnosticMode = "realtime" }  # "realtime" | "saveOnly" | "off"
```

Do **not** repeat the `[language-server.pike-lsp]` header a second time in the
file — duplicate TOML tables make Helix reject the whole config.

| Option | Values | Default |
|--------|--------|---------|
| `diagnosticMode` | `"realtime"`, `"saveOnly"`, `"off"` | `"realtime"` |
| `trust` | `"full"`, or `"syntaxOnly"` to never start Pike ([why](other-editors.md#trust)) | `"full"` |
| `diagnosticDebounceMs` | positive integer | `500` |
| `maxNumberOfProblems` | positive integer | `100` |
| `diagnosticSeverity` | [codes](diagnostics/README.md) and their severity, or `"off"`: `{ unused-parameter = "off" }` | `{}` |
| `strictTypesPreview` | `"off"`, or `"hint"` or `"warning"` to show what `#pragma strict_types` would report more | `"off"` |

## Troubleshooting

**`Language 'pike' not found`** — `file-types` is missing, or the config failed
to parse and Helix silently fell back to defaults. Run `hx --health pike` and
read the first line of output.

**`Error parsing user language config: missing field 'scope'`** — add
`scope = "source.pike"`. Until you do, *no* language config of yours loads.

**`Error parsing user language config: TOML parse error`** — you almost
certainly declared `[language-server.pike-lsp]` twice. Merge the blocks.

**`hx --health pike` shows `✘ pike-language-server`** — the program is not on
the `PATH` Helix sees. Use an absolute path in `command`.

**Server never attaches** — run the configured command with `--version` in the
same shell. If that prints a version, `~/.cache/helix/helix.log` has the reason.

**No highlighting, LSP works** — `hx --health pike` reports
`Tree-sitter parser: None`. Finish step 5; queries alone are not enough. With
Helix 25.01 the grammar cannot be loaded at all: use 25.07 or newer.

**No diagnostics, everything else works** — Pike is not on `PATH`. Check
`pike --version`.

**Nothing works after an upgrade** — Helix config errors are printed at startup
and scroll past instantly. `hx --health pike` reprints them.

## What works

Every feature below was exercised against Helix 25.01.1's own client
capabilities and confirmed to return real results (`bun run check:helix`
re-runs this):

- Document symbols, hover, goto-definition, find references
- Completion (trigger characters `.`, `>`, `:`, `!`) and signature help
- Rename and prepareRename
- Document highlight, selection range, workspace symbols
- Formatting, inlay hints, code actions
- Diagnostics (pushed by the server; requires Pike on `PATH`)

Helix 25.01 has no semantic-token support, so the server's semantic tokens are
unused there — highlighting comes from the tree-sitter grammar instead.

A rename edits every use or nothing. When it cannot be sure, it refuses and says
why; see [Other editors](other-editors.md).

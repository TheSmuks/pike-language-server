<div align="center">

<img src="icon.png" width="112" alt="Pike Language Server logo" />

# Pike Language Server

**Rich, IDE-grade language support for [Pike](https://pike.lysator.liu.se/)** — compiler diagnostics, completion, navigation, refactoring and formatting, in Visual Studio Code and any editor that speaks LSP.

<!-- template-v0.10.2 -->
[![VS Code Marketplace](https://img.shields.io/badge/VS%20Code-Marketplace-0066b8)](https://marketplace.visualstudio.com/items?itemName=thesmuks.pike-language-server)
[![Release](https://img.shields.io/github/v/release/TheSmuks/pike-language-server?label=release&color=0066b8)](https://github.com/TheSmuks/pike-language-server/releases/latest)
[![npm](https://img.shields.io/npm/v/pike-language-server?color=0066b8)](https://www.npmjs.com/package/pike-language-server)
[![CI](https://github.com/TheSmuks/pike-language-server/actions/workflows/ci.yml/badge.svg)](https://github.com/TheSmuks/pike-language-server/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](https://github.com/TheSmuks/pike-language-server/blob/main/LICENSE)

[Install](#install) · [Features](#features) · [Commands](#commands) · [Configuration](#configuration) · [Other editors](#other-editors) · [Troubleshooting](#troubleshooting) · [Contributing](./CONTRIBUTING.md)

</div>

---

## What it gives you

- **Pike's own errors, as you type.** Diagnostics come from the `pike` on your machine, so what the editor reports is what the compiler says.
- **Ctrl+click that follows Pike's rules.** Definitions resolve through `inherit`, `import` and `#include`, across files you have never opened.
- **Completion that knows the library.** Members of your classes and of Pike's modules, with signatures and documentation.
- **Roxen support built in.** Roxen 6.1 constants and APIs are recognized even when Roxen is not installed.
- **Nothing to set up.** Install it, open a Pike file, start working. The server ships inside the extension.

## Install

Get [Pike Language Server](https://marketplace.visualstudio.com/items?itemName=thesmuks.pike-language-server) from the VS Code Marketplace, or run:

```bash
code --install-extension thesmuks.pike-language-server
```

You need **VS Code 1.91 or newer**. For compiler diagnostics you also need **[Pike](https://pike.lysator.liu.se/download/) 8.0 or newer** on your `PATH`; most other features work without it.

Not using VS Code? See [Other editors](#other-editors).

## Quick start

Save this as `hello.pike` and open it:

```pike
class Greeter {
  string name = "world";
  string greet(string greeting) { return greeting + ", " + name; }
}

int main() {
  Greeter g = Greeter();
  write(g->greet("Hello") + "\n");
  return 0;
}
```

1. Hover over `greet` to see its signature.
2. Type `g->` on a new line to get `name` and `greet`.
3. Ctrl+click `Greeter` to jump to the class.
4. Misspell `write` and the compiler's error appears under it.
5. Run **Pike: Run File in Terminal** from the command palette. It prints `Hello, world`.

The same steps are in VS Code under **Help > Welcome**, as "Get started with Pike", with the ways to install Pike.

## Features

| | |
|---|---|
| **Diagnostics** | Compiler errors and warnings while you type, on save, or off. Unused names fade out, and unreachable code and missing returns are flagged. Each has a code that links to [its explanation](docs/diagnostics/README.md); switch a code off in the settings or with a comment. |
| **Navigation** | Go to definition, type definition and implementations. Find references, call hierarchy, type hierarchy, file outline and workspace symbol search. |
| **Completion** | Locals, class members, chained calls such as `getContainer()->getItem()->`, modules and built-ins, with auto-import suggestions. Typing `//!` above a function offers a documentation skeleton. |
| **Reading code** | Hover with types and AutoDoc, signature help, parameter-name hints, reference counts above functions, and clickable `inherit`, `import` and `#include` lines. |
| **Editing** | Rename across files (every use or a refusal that says why), renaming a file updates the lines that name it ([when](docs/other-editors.md#renaming-a-file)), formatting for a file or selection, extract to variable, organize imports, and getter and setter generation. |
| **Roxen** | Hover and completion for Roxen 6.1, switched on per file, so plain Pike files stay free of Roxen names. |

**Built for large codebases.** In version 0.10.0, on the slowest of eight large Roxen 6.1 files, hover took 79 ms and completion 319 ms. The [changelog](./CHANGELOG.md) has the full measurements.

<details>
<summary><strong>More about Roxen support</strong></summary>

A Roxen 6.1 index ships with the server: 212 constants and 1,694 API symbols. Hover and completion use it when Roxen is not installed.

If you have Roxen, the server also takes you to its source. It looks in this order:

1. the `pike.roxen.path` setting
2. a `roxen` path in `pike.json`
3. the folders above your workspace
4. `/usr/local/roxen*`

A file counts as Roxen code when it includes a Roxen header, inherits Roxen's `"module"` or sets `module_type` to a `MODULE_*` constant. Files beside it and in the folders below it get Roxen hover and completion too.

Roxen code cannot be checked by the Pike compiler outside a running Roxen. A file that is Roxen code by the rule above, or lies inside a Roxen installation, shows no compiler errors, and the status bar says "Roxen file: compiler checks off". Every other file is compiled. Where such a file uses a name that only Roxen provides, that line gets a note instead of errors.

Set `pike.roxen.mode` to `on` to treat every file as Roxen code, or to `off` to compile every file and show all errors.

</details>

The gaps we know about are listed in [Known limitations](./docs/known-limitations.md).

## Commands

In the command palette (Ctrl+Shift+P):

| Command | What it does |
|---|---|
| **Pike: Run File in Terminal** | Saves the file and runs it. Errors are also in the Problems panel |
| **Pike: Send Selection to Hilfe** | Runs the selection, or the line, in Pike's interactive prompt. The next one goes to the same prompt |
| **Pike: Check Workspace** | Finds the problems of every Pike file in all folders, open or not, and lists them in the Problems panel. Click its progress in the status bar to cancel |
| **Pike: Show Server Status** | Which Pike is used, where it looks for modules, Roxen, trust, the index, the cache and memory |
| **Pike: Restart Server** | Also when the server hangs |
| **Pike: Clear Cache and Restart Server** | Deletes the stored index of this workspace only |
| **Pike: Copy Report for an Issue** | The status and the versions, without your name and paths, for the clipboard |

To run a file with arguments, or as a build task, add a task of the type `pike` to `.vscode/tasks.json`:

```json
{ "type": "pike", "label": "server", "file": "${workspaceFolder}/server.pike", "args": ["--port", "8080"] }
```

A shell task that starts Pike, such as `make`, gets clickable errors with `"problemMatcher": "$pike"`.

Running code needs a trusted workspace. Without one, "Check Workspace" looks at the syntax only. Other editors can check the workspace, ask for the status and clear the cache too: see [Commands](./docs/other-editors.md#commands).

## Configuration

The defaults work for most projects. These are the settings people change most, under **Settings → Extensions → Pike Language Server**:

| Setting | Default | What it does |
|---|---|---|
| `pike.languageServer.path` | `"pike"` | The Pike binary to use |
| `pike.languageServer.modulePaths` | `[]` | Extra module folders, like `pike -M` |
| `pike.languageServer.includePaths` | `[]` | Extra include folders, like `pike -I` |
| `pike.languageServer.diagnosticMode` | `"realtime"` | `realtime`, `saveOnly` or `off` |
| `pike.languageServer.indexing.mode` | `"openFiles"` | `openFiles` starts fastest, `full` indexes up to 500 files at startup, `auto` does so only in a workspace of at most 500 files |
| `pike.roxen.mode` | `"auto"` | `auto`, `on` or `off` |
| `pike.roxen.path` | `""` | Your Roxen installation, if it is not found automatically |

**Using [pmp](https://github.com/TheSmuks/pmp)?** Add the full path of your project's `modules` folder to `modulePaths` so the compiler finds your packages.

<details>
<summary><strong>All other settings</strong></summary>

All names below start with `pike.languageServer.` The server says in its log when it cannot use a name or a value, and what it accepts.

| Setting | Default | What it does |
|---|---|---|
| `pikeHome` | `""` | Pike installation folder, if it is detected wrongly |
| `programPaths` | `[]` | Extra folders for resolving `inherit "file"` |
| `diagnosticDebounceMs` | `500` | Wait this long after a keystroke before checking (ms) |
| `maxNumberOfProblems` | `100` | Most problems shown per file, worst first; hints are not counted |
| `diagnosticSeverity` | `{}` | Severity of single [kinds of problem](docs/diagnostics/README.md), such as `{ "unused-parameter": "off" }`: `off`, `hint`, `information`, `warning` or `error` |
| `strictTypesPreview` | `"off"` | Show what Pike would report more with `#pragma strict_types`, in files that do not have it: `off`, `hint` or `warning` |
| `format.insertFinalNewline` | `true` | End formatted files with a newline |
| `format.operatorSpacing` | `false` | Add spaces around operators; [can damage `#define` lines](https://github.com/TheSmuks/pike-fmt/issues/30) |
| `indexing.ignoreGlobs` | `[]` | Files to leave out of the index |
| `indexing.maxFileSizeBytes` | `1048576` | Skip files larger than this when indexing |
| `indexing.fullScanFileLimit` | `500` | Most files that `full` indexes at startup, and the largest workspace that `auto` does |
| `indexing.dependencyClosureDepth` | `5` | Steps to follow `inherit`, `import` and `#include` from an open file |
| `indexing.dependencyClosureCount` | `200` | Most files to index for one open file that way |
| `backgroundIndex.enabled` | `true` | Allow background indexing at startup |
| `backgroundIndex.batchSize` | `8` | Files indexed at the same time |
| `memory.budgetMb` | `512` | Heap size at which the server starts dropping data it can rebuild (MB) |
| `worker.requestTimeoutMs` | `5000` | Longest wait for one compiler request (ms) |
| `worker.idleTimeoutMs` | `300000` | Idle time before the Pike process stops; `0` keeps it running (ms) |
| `worker.maxRequestsBeforeRestart` | `100` | Restart the Pike process after this many requests; `0` never |
| `worker.maxActiveMinutes` | `30` | Restart the Pike process after this many minutes; `0` never |
| `worker.niceValue` | `5` | CPU priority of the Pike process on Linux, `0` to `19` |
| `worker.ldLibraryPath` | `""` | Folder with shared libraries that Pike needs |
| `log.redactPaths` | `true` | Hide file paths in the log |
| `debug.telemetry` | `false` | Write extra detail to the local log; nothing is sent anywhere |
| `trace.server` | `"off"` | Log protocol messages: `off`, `messages` or `verbose` |

</details>

## Other editors

The same server runs in Neovim, Helix and any other LSP client. Install it from npm (Node.js 18 or newer):

```bash
npm install -g pike-language-server
```

No Node.js? Each [GitHub release](https://github.com/TheSmuks/pike-language-server/releases/latest) has standalone programs for Linux, macOS and Windows. `gh attestation verify <file> --repo TheSmuks/pike-language-server` shows which commit and workflow built the file you downloaded, and `SHA256SUMS` in the release has the checksums.

**Neovim 0.10 or newer** — add to `init.lua`:

```lua
vim.filetype.add({ extension = { pike = "pike", pmod = "pike", mmod = "pike" } })

vim.api.nvim_create_autocmd("FileType", {
  pattern = "pike",
  callback = function(args)
    vim.lsp.start({
      name = "pike",
      cmd = { "pike-language-server", "--stdio" },
      root_dir = vim.fs.root(args.buf, { "pike.json", ".git" }) or vim.fn.getcwd(),
    })
  end,
})
```

**Helix** — follow the [Helix guide](./docs/helix-installation.md), which also covers syntax highlighting.

**Anything else** — start `pike-language-server --stdio` for `.pike`, `.pmod` and `.mmod` files. See [Other editors](./docs/other-editors.md) for more.

## Command line and CI

`pike-language-server check --trust` prints the same problems for a whole project, as text, JSON or SARIF, and exits with 1 when there is an error. [The guide](./docs/check.md) has a pre-commit hook and a GitHub Actions workflow.

## Security

**Compiler diagnostics run code from the workspace.** Compiling a Pike file evaluates its compile-time assertions and loads the modules it refers to, so opening a file can run code, as build scripts do in other languages. Hover compiles too, without the bodies of the other functions, so it can reach an assertion that diagnostics do not reach because of an error above it. Leave this on only for code you trust.

- **VS Code** does it for you. In [Restricted Mode](https://code.visualstudio.com/docs/editor/workspace-trust) the extension does not start Pike, runs no file or selection, and ignores the workspace's path settings. The status bar says so. Trust the workspace to switch the compiler on.
- **Other editors**: start the server with the initialization option `trust` set to `"syntaxOnly"`. The default is `"full"`. See [Other editors](./docs/other-editors.md#trust) for examples.

Without Pike you keep outline, navigation, completion and syntax errors. You lose the compiler's errors and the types only it knows. `diagnosticMode: "off"` is not a substitute: hover and completion still ask the compiler.

## Troubleshooting

**No errors are shown.** Run `pike --version` in a terminal. If that fails, [install Pike](./client/walkthrough/install-pike.md) or set `pike.languageServer.path` to the binary. **Pike: Show Server Status** says which one is used. Also check that `diagnosticMode` is not `off`, and that the workspace is trusted (see [Security](#security)).

**A module you installed is reported as undefined.** Add its folder to `pike.languageServer.modulePaths`.

**The status bar shows a warning or error.** Click **Pike LSP** in the status bar to open the output panel and read the message.

**The extension stopped updating.** VS Code stops updating an extension that was installed from a `.vsix` file or at a fixed version. Tick **Auto Update** on the extension's page, or reinstall it:

```bash
code --uninstall-extension thesmuks.pike-language-server
code --install-extension thesmuks.pike-language-server
```

With Remote-SSH, WSL or containers, run this in the remote window's terminal, because the extension lives there.

**You use VSCodium, Cursor or another editor based on Open VSX.** The extension is not published there.

**Answers are old or wrong.** Run **Pike: Clear Cache and Restart Server** from the command palette.

Still stuck? Run **Pike: Copy Report for an Issue** and paste it into [an issue](https://github.com/TheSmuks/pike-language-server/issues). If we ask for more, set `pike.languageServer.trace.server` to `verbose` and add the output.

## How it works

Two parts share the work. [tree-sitter-pike](https://github.com/TheSmuks/tree-sitter-pike) parses your files, which keeps navigation and completion quick even while the code is half-written. The Pike compiler checks them, which keeps the diagnostics right. The server only indexes the files you open and what they depend on, and prepares the rest when a feature needs it.

The [architecture guide](./docs/architecture.md) has the details.

## Part of the Pike tooling family

| Project | What it does |
|---|---|
| [Pike Language Server](https://github.com/TheSmuks/pike-language-server) | Editor support for Pike in VS Code, Neovim, Helix and other LSP clients |
| [pike-fmt](https://github.com/TheSmuks/pike-fmt) | Code formatter for the command line and CI |
| [tree-sitter-pike](https://github.com/TheSmuks/tree-sitter-pike) | Fast, error-tolerant Pike parser |
| [pmp](https://github.com/TheSmuks/pmp) | Package manager for Pike modules |
| [PUnit](https://github.com/TheSmuks/punit-tests) | Unit-test framework |
| [pike-introspect](https://github.com/TheSmuks/pike-introspect) | Look up modules, classes and functions at runtime |

## Links

[Changelog](./CHANGELOG.md) · [Contributing](./CONTRIBUTING.md) · [Known limitations](./docs/known-limitations.md) · [Report an issue](https://github.com/TheSmuks/pike-language-server/issues) · [MIT License](./LICENSE)

# Using the Pike language server in other editors

The server speaks LSP over stdin and stdout, so any editor with an LSP client
can run it. For VS Code, use the
[extension](https://marketplace.visualstudio.com/items?itemName=thesmuks.pike-language-server).

[Install](#install) · [Neovim](#neovim) · [Helix](#helix) · [Emacs](#emacs-eglot) · [Kate](#kate) · [Sublime Text](#sublime-text) · [Any other client](#any-other-client) · [Options](#options) · [Trust](#trust) · [Features](#features) · [Commands](#commands) · [Troubleshooting](#troubleshooting)

## Install

With Node.js 18 or newer:

```bash
npm install -g pike-language-server
```

Without Node.js, download the program for your system from the
[latest release](https://github.com/TheSmuks/pike-language-server/releases/latest)
(`linux-x64`, `linux-arm64`, `darwin-x64`, `darwin-arm64` or `windows-x64.exe`)
and put it on `PATH` as `pike-language-server`:

```bash
curl -fL -o pike-language-server \
  https://github.com/TheSmuks/pike-language-server/releases/latest/download/pike-language-server-linux-x64
chmod +x pike-language-server
```

Check it:

```bash
pike-language-server --version
```

Compiler errors and compiler-inferred types also need
[Pike](https://pike.lysator.liu.se/) 8.0 or newer on `PATH`.

The same program checks a project without an editor:
[`pike-language-server check`](check.md).

## Neovim

Run with Neovim 0.10.4: the 0.10 block, the highlighting steps with the extra
command for 0.10, and the [reference count command](#reference-counts-code-lens).
The 0.11 block follows Neovim's manual (`:help lsp-quickstart`) and was not run.

**Neovim 0.11 or newer**, in `init.lua`:

```lua
vim.lsp.config("pike", {
  cmd = { "pike-language-server", "--stdio" },
  filetypes = { "pike" },
  root_markers = { "pike.json", ".git" },
  -- init_options = { diagnosticMode = "saveOnly" },
})
vim.lsp.enable("pike")
```

`:checkhealth vim.lsp` shows whether the server is attached.

**Neovim 0.10**, in `init.lua`:

```lua
vim.api.nvim_create_autocmd("FileType", {
  pattern = "pike",
  callback = function(args)
    vim.lsp.start({
      name = "pike",
      cmd = { "pike-language-server", "--stdio" },
      root_dir = vim.fs.root(args.buf, { "pike.json", ".git" }) or vim.fn.getcwd(),
      -- init_options = { diagnosticMode = "saveOnly" },
    })
  end,
})
```

Options go in `init_options`, or in `settings` under `pike`:
`settings = { pike = { languageServer = { diagnosticMode = "saveOnly" } } }`.
After a change to `settings`, `client.notify("workspace/didChangeConfiguration", { settings = client.settings })`
applies it without a restart.

### Files changed outside Neovim

The server asks the editor to report changes on disk: a `git checkout`, or a
header edited in another program. On Linux, Neovim leaves this off, and answers
about such a file stay old until you edit the file that uses it. To turn it on,
pass this to `vim.lsp.start` (checked with Neovim 0.10.4; it watches with
`inotifywait` when that is installed):

```lua
local capabilities = vim.lsp.protocol.make_client_capabilities()
capabilities.workspace.didChangeWatchedFiles.dynamicRegistration = true
-- vim.lsp.start({ ..., capabilities = capabilities })
```

### Highlighting with tree-sitter (optional)

Neovim highlights Pike without it: it ships a syntax file, and the server adds
semantic highlighting. nvim-treesitter has no Pike parser, so
`ensure_installed` cannot install one. To use tree-sitter, build the parser and
copy its queries. This needs `git` and a C compiler. The parser is in format 15,
which Neovim 0.11 and newer load:

```bash
git clone --depth 1 --branch v1.5.1 https://github.com/TheSmuks/tree-sitter-pike
cd tree-sitter-pike
# Neovim 0.10 only: rebuild the parser in the older format (needs the tree-sitter CLI)
# tree-sitter generate --abi 14 src/grammar.json
site="${XDG_DATA_HOME:-$HOME/.local/share}/nvim/site"
mkdir -p "$site/parser" "$site/queries/pike"
cc -shared -fPIC -O2 -I src src/parser.c src/scanner.c -o "$site/parser/pike.so"
cp queries/highlights.scm "$site/queries/pike/"
```

Then start it for Pike files:

```lua
vim.api.nvim_create_autocmd("FileType", {
  pattern = "pike",
  callback = function() vim.treesitter.start() end,
})
```

## Helix

The [Helix guide](helix-installation.md) has every step, including syntax
highlighting and troubleshooting. In short, in `~/.config/helix/languages.toml`:

```toml
[language-server.pike-lsp]
command = "pike-language-server"
args = ["--stdio"]
# config = { diagnosticMode = "saveOnly" }

[[language]]
name = "pike"
scope = "source.pike"
file-types = ["pike", "pmod"]
comment-token = "//"
indent = { tab-width = 2, unit = "  " }
roots = ["pike.json", ".git"]
language-servers = ["pike-lsp"]
```

`hx --health pike` shows whether Helix finds the server. The guide's server
steps were verified with Helix 25.01.1. This block was checked against the Helix
manual and not run again.

## Emacs (eglot)

Emacs 29 and newer include eglot, and `pike-mode` is part of Emacs. Written
from the eglot manual, not run:

```elisp
(with-eval-after-load 'eglot
  (add-to-list 'eglot-server-programs
               '(pike-mode . ("pike-language-server" "--stdio"))))
(add-hook 'pike-mode-hook #'eglot-ensure)
```

Options go after the command:
`("pike-language-server" "--stdio" :initializationOptions (:diagnosticMode "saveOnly"))`.

## Kate

Switch on the *LSP Client* plugin, then paste this into its *User Server
Settings*. Written from the Kate handbook, not run:

```json
{
  "servers": {
    "pike": {
      "command": ["pike-language-server", "--stdio"],
      "highlightingModeRegex": "^Pike$",
      "rootIndicationFileNames": ["pike.json", ".git"],
      "initializationOptions": { "diagnosticMode": "realtime" }
    }
  }
}
```

Kate's Pike mode covers `*.pike` only. Add `*.pmod` to it under
*Open/Save > Modes & Filetypes*. Keep `rootIndicationFileNames`: without a
project or a root file, Kate names your home directory as the workspace.

## Sublime Text

Install the [LSP](https://packagecontrol.io/packages/LSP) package and a Pike
syntax that uses the scope `source.pike`, such as
[pike-for-sublime](https://github.com/poppa/pike-for-sublime). Then run
*Preferences: LSP Server Configurations* from the command palette and add this.
Written from the LSP package's manual, not run:

```json
{
  "pike": {
    "enabled": true,
    "command": ["pike-language-server", "--stdio"],
    "selector": "source.pike",
    "initialization_options": { "diagnosticMode": "realtime" }
  }
}
```

## Any other client

- **Command:** `pike-language-server --stdio`
- **Files:** `.pike` and `.pmod`
- **Workspace folders:** each folder with `pike.json` or `.git`, sent as
  `workspaceFolders`, or one as `rootUri` or `rootPath`. Every folder is searched
  and on Pike's module, include and program paths, up to 32 of them. One without
  a path on this machine is left out, with a line in the log. A client that
  announces `workspace.workspaceFolders` can add and remove folders while the
  server runs, with `workspace/didChangeWorkspaceFolders`. A relative path in
  `modulePaths`, `includePaths` or `programPaths` is looked for in each folder
- **Diagnostics:** pushed. A client that announces `textDocument.diagnostic` and
  `workspace.diagnostics.refreshSupport` can ask for those of an open file
  instead: from its first request on they are no longer pushed, until the file is
  closed. No file has them twice. Without the second one the client is not
  offered the request, because it would miss what changes in other files
- **Files to watch:** the server registers `**/*.pike`, `**/*.pmod`, `**/*.h` and
  `**/*.inc` when the client announces
  `workspace.didChangeWatchedFiles.dynamicRegistration`. A client that takes them
  from its own settings needs the same list
- **Options:** `initializationOptions` or settings, below

## Options

The server reads its options from three places, all in the same way:

- `initializationOptions`, when it starts.
- `workspace/configuration`: a client that announces it is asked for the section
  `pike`, once the server has started and again after
  `workspace/didChangeConfiguration`.
- `workspace/didChangeConfiguration`: from any other client, the `pike` part of
  the settings it pushes.

What the client's own settings say stands above `initializationOptions`. Each
name can be the option or the setting: `{ "diagnosticMode": "off" }` and
`{ "pike": { "languageServer": { "diagnosticMode": "off" } } }` are the same. A
change takes effect at once. One that decides what is indexed, such as
`modulePaths`, makes a new index.

A name the server does not have, or a value it cannot use, is written once to the
client's log (`window/logMessage`) with what is accepted. A number out of range
becomes the nearest one in range.

<!-- settings:begin (generated by scripts/settings-table.ts) -->
| Option | Setting, below `pike.` | Accepted | Default | What it does |
|---|---|---|---|---|
| `pikeBinaryPath` | `languageServer.path` | a string | `"pike"` | Path to the Pike binary. Must be Pike 8.0 or newer. |
| `pikeHome` | `languageServer.pikeHome` | a string | `""` | Pike installation root directory (e.g., /usr/local/pike/8.0.1116). When set, overrides auto-detected pikeHome. Leave empty to auto-detect from `pike --show-paths`. |
| `modulePaths` | `languageServer.modulePaths` | a list of strings | `[]` | Additional module search paths (-M). Prepended to auto-detected paths. The workspace root is always included automatically. |
| `includePaths` | `languageServer.includePaths` | a list of strings | `[]` | Additional include search paths (-I). Prepended to auto-detected paths. The workspace root is always included automatically. |
| `programPaths` | `languageServer.programPaths` | a list of strings | `[]` | Additional program search paths (for inherit string resolution). Prepended to auto-detected paths. The workspace root is always included automatically. |
| `diagnosticMode` | `languageServer.diagnosticMode` | "realtime", "saveOnly", "off" | `"realtime"` | Controls when diagnostics are reported. |
| `diagnosticDebounceMs` | `languageServer.diagnosticDebounceMs` | a number from 1 to 5000 | `500` | Debounce interval (ms) for realtime diagnostics. |
| `maxNumberOfProblems` | `languageServer.maxNumberOfProblems` | a number from 1 to 1000 | `100` | Maximum number of errors, warnings and infos reported per file, most severe first. Hints are not counted. |
| `diagnosticSeverity` | `languageServer.diagnosticSeverity` | codes with "off", "hint", "information", "warning" or "error" | `{}` | Severity of single kinds of problem, by [code](https://github.com/TheSmuks/pike-language-server/blob/main/docs/diagnostics/README.md): `off`, `hint`, `information`, `warning` or `error`. Example: `{ "unused-parameter": "off" }`. The code stands beside each message in the Problems panel. |
| `strictTypesPreview` | `languageServer.strictTypesPreview` | "off", "hint", "warning" | `"off"` | Show what Pike would report more if the file had `#pragma strict_types`, without adding the pragma. Each message begins with `With strict_types:`. When there is nothing more to report, the Source Action "Insert #pragma strict_types" adds the pragma. A file without the pragma is then compiled twice. |
| `logPathRedactionEnabled` | `languageServer.log.redactPaths` | true or false | `true` | Redact absolute file paths and file:// URIs in Pike language server log output. |
| `debugTelemetry` | `languageServer.debug.telemetry` | true or false | `false` | Log extra diagnostic-lifecycle detail (e.g. why a diagnostic publish was dropped) to the Pike Language Server output channel. Local logging only — this sends nothing over the network and reports nothing to anyone. |
| `backgroundIndexEnabled` | `languageServer.backgroundIndex.enabled` | true or false | `true` | Enable background workspace indexing on startup. Disabling speeds up startup but cross-file features (go-to-definition, hover on inherited symbols) won't work until you open the files manually. |
| `backgroundIndexBatchSize` | `languageServer.backgroundIndex.batchSize` | a number from 1 to 32 | `8` | Number of files indexed concurrently during background indexing. Higher values use more memory but finish faster. Lower values reduce memory pressure on constrained machines. |
| `workerRequestTimeoutMs` | `languageServer.worker.requestTimeoutMs` | a number from 1000 to 60000 | `5000` | Timeout (ms) for individual Pike worker requests. Increase for complex codebases that hit timeouts. |
| `workerIdleTimeoutMs` | `languageServer.worker.idleTimeoutMs` | a number from 0 to 3600000 | `300000` | Idle timeout (ms) before the Pike worker subprocess is killed. Set to 0 to keep it alive indefinitely. |
| `workerMaxRequestsBeforeRestart` | `languageServer.worker.maxRequestsBeforeRestart` | a number from 0 to 10000 | `100` | Force-restart the Pike worker after this many requests, to mitigate memory leaks. Set to 0 to disable. |
| `workerMaxActiveMinutes` | `languageServer.worker.maxActiveMinutes` | a number from 0 to 1440 | `30` | Force-restart the Pike worker after this many minutes of activity. Set to 0 to disable. |
| `workerNiceValue` | `languageServer.worker.niceValue` | a number from 0 to 19 | `5` | CPU niceness for the Pike worker on Linux (0–19). Set to 0 to disable. Higher values reduce CPU contention on shared machines. |
| `workerLdLibraryPath` | `languageServer.worker.ldLibraryPath` | a string | `""` | Directory to add to LD_LIBRARY_PATH when spawning the Pike worker (e.g. /usr/lib/x86_64-linux-gnu). Set this if the worker logs "Failed to load library" for a shared library — it names the directory that library lives in. Leave empty to auto-detect from the Pike installation (<pike home>/lib). |
| `formatInsertFinalNewline` | `languageServer.format.insertFinalNewline` | true or false | `true` | Insert a final newline when formatting. |
| `formatOperatorSpacing` | `languageServer.format.operatorSpacing` | true or false | `false` | Add spaces around operators when formatting. |
| `indexingMode` | `languageServer.indexing.mode` | "openFiles", "full", "auto" | `"openFiles"` | Startup indexing strategy. 'openFiles' gives the fastest startup; 'full' provides immediate global features. |
| `indexIgnoreGlobs` | `languageServer.indexing.ignoreGlobs` | a list of strings | `[]` | Glob patterns for files to exclude from workspace indexing (e.g. ["**/vendor/**", "**/.git/**"]). |
| `indexMaxFileSizeBytes` | `languageServer.indexing.maxFileSizeBytes` | a number from 1024 to 52428800 | `1048576` | Maximum file size in bytes for indexing. Files larger than this are skipped. |
| `indexDependencyClosureDepth` | `languageServer.indexing.dependencyClosureDepth` | a number from 0 to 20 | `5` | How many steps the server follows inherit, import and #include from an open file. |
| `indexDependencyClosureCount` | `languageServer.indexing.dependencyClosureCount` | a number from 0 to 10000 | `200` | Most files the server indexes for one open file by following inherit, import and #include. |
| `indexFullScanFileLimit` | `languageServer.indexing.fullScanFileLimit` | a number from 0 to 50000 | `500` | Most files that 'full' indexes on startup, and the largest workspace that 'auto' indexes on startup. |
| `memoryBudgetMb` | `languageServer.memory.budgetMb` | a number from 64 to 8192 | `512` | Maximum heap in MB before the server enters degraded mode and demotes non-essential index entries. |
| `roxenMode` | `roxen.mode` | "auto", "on", "off" | `"auto"` | Controls which files get Roxen includes, symbols, and completions, and which are not compiled because they are Roxen code. |
| `roxenPath` | `roxen.path` | a string | `""` | Path to a Roxen installation (the directory containing server/). Leave empty to detect one from pike.json, the workspace's ancestors, or /usr/local/roxen*. Roxen symbols work without an installation; a detected one adds go-to-definition into real sources. |
<!-- settings:end -->

These four are read from `initializationOptions` only:

| Option | Accepted | Default |
|---|---|---|
| `trust` | `"full"`, or `"syntaxOnly"` to [never start Pike](#trust) | `"full"` |
| `showReferencesCommand` | `true` if the client can [list references](#reference-counts-code-lens) | `false` |
| `compilerChecksNotification` | `true` if the client shows [files that are not compiled](#files-that-are-not-compiled) itself | `false` |
| `pikeNotFoundNotification` | `true` if the client says [that there is no Pike](#when-there-is-no-pike) itself | `false` |

## Trust

Compiling a Pike file can run code from the workspace: its compile-time
assertions, and the modules it loads. Diagnostics compile the whole file. Hover
compiles it without the bodies of the other functions, so it can reach an
assertion that diagnostics do not reach because of an error above it. With the initialization
option `trust` set to `"syntaxOnly"` the server never starts Pike: outline,
navigation, completion and syntax errors keep working, compiler errors and
compiler-inferred types are off. The default is `"full"`. The option is read at
start-up, so restart the server after changing it.

In this mode Pike's own modules are found only in the usual install directories.
If yours is elsewhere, name its folders in the `modulePaths` and `includePaths`
options, for example `["/my/pike/lib/modules"]` and `["/my/pike/lib/include"]`.

## Reference counts (code lens)

Above each function the server shows a lens such as "2 references". LSP has no
command that opens a list of references, so by default the lens is a title
without a command, and a click does nothing.

A client that can open the list says so with the initialization option
`showReferencesCommand: true`. A lens that counts at least one then carries the
command `pike.showReferences` with two arguments: the document URI and the position of
the function's name. The client has to provide that command. In Neovim, with
`init_options = { showReferencesCommand = true }`, this one puts the references
into the quickfix list when you run `vim.lsp.codelens.run()` on the line:

```lua
vim.lsp.commands["pike.showReferences"] = function(command, ctx)
  local uri, position = unpack(command.arguments)
  local params = { textDocument = { uri = uri }, position = position, context = { includeDeclaration = false } }
  vim.lsp.buf_request(ctx.bufnr, "textDocument/references", params, function(err, result)
    if err then return vim.notify(err.message, vim.log.levels.ERROR) end
    local items = vim.lsp.util.locations_to_items(result or {}, "utf-16")
    vim.fn.setqflist({}, " ", { title = command.title, items = items })
    vim.cmd.copen()
  end)
end
```

## Files that are not compiled

Pike cannot compile Roxen code outside a running Roxen. A file that includes a
Roxen header, inherits Roxen's `"module"`, sets `module_type` to a `MODULE_*`
constant or lies in a Roxen installation therefore shows no compiler errors. The
server says so: one `window/logMessage` for each such file, and one
`window/showMessage` for the first in a session. To compile these files anyway,
start the server with the initialization option `roxenMode: "off"`.

A client that wants to show the state itself, in a status bar for example, sets
`compilerChecksNotification: true`. In place of the two messages it then gets the
notification `pike/compilerChecks` with `{ "uri": string, "off": boolean }`:
`off` is `true` when the server stops compiling an open document, and `false`
when it compiles it again or the document is closed.

In any other file, a line that uses a name only Roxen provides gets one
Information diagnostic (source `pike-lsp`, code `roxen-name`) instead of errors.

## When there is no Pike

Without Pike the server runs, and warns once that compiler errors and inferred
types are missing. A client that announces `window.showDocument` and
`window.showMessage.messageActionItem` gets the button "How to install", which
opens [the guide](../client/walkthrough/install-pike.md) in the browser. Any
other client gets its address in the message. If Pike is installed and only not
on the editor's `PATH`, set `pikeBinaryPath`.

A client that wants to show this itself, for example to open its settings, sets
`pikeNotFoundNotification: true`. In place of the message it then gets the
notification `pike/pikeNotFound` with `{ "message": string }`.

## Features

What the server announces. An editor shows the ones it supports.

The server sends only what the editor announced when it started: snippets,
markdown, an outline with levels, progress. If completion inserts plain names
where you expect placeholders, announce `snippetSupport`. In Neovim, a snippet or
completion plugin gives you `capabilities` to pass to the client.

<!-- capabilities:begin (generated by scripts/capability-table.ts) -->
| Feature | LSP method | Details |
|---|---|---|
| Document updates | `textDocument/didChange` | changed parts only |
| Hover: type and documentation | `textDocument/hover` |  |
| Completion | `textDocument/completion` | after `.` `>` `:` `!` `"` |
| Parameter hints | `textDocument/signatureHelp` | after `(` `,` |
| Go to Definition | `textDocument/definition` |  |
| Go to Declaration | `textDocument/declaration` |  |
| Go to Type Definition | `textDocument/typeDefinition` |  |
| Go to Implementation | `textDocument/implementation` |  |
| Find References | `textDocument/references` |  |
| Rename | `textDocument/rename` | with `prepareRename` |
| Highlight other uses in the file | `textDocument/documentHighlight` |  |
| Outline | `textDocument/documentSymbol` |  |
| Workspace symbol search | `workspace/symbol` |  |
| Call hierarchy | `textDocument/prepareCallHierarchy` |  |
| Type hierarchy | `textDocument/prepareTypeHierarchy` |  |
| Quick fixes and refactorings | `textDocument/codeAction` | `quickfix`, `source.fixAll`, `source.organizeImports`, `source.insertStrictTypes`, `refactor.extract.variable`, `refactor.rewrite` |
| [Reference counts](#reference-counts-code-lens) | `textDocument/codeLens` |  |
| Inlay hints: parameter names in calls | `textDocument/inlayHint` |  |
| Semantic highlighting | `textDocument/semanticTokens` | whole file or changes only, or a range |
| Folding | `textDocument/foldingRange` |  |
| Expand selection | `textDocument/selectionRange` |  |
| Links in `#include`, `inherit` and `import` | `textDocument/documentLink` |  |
| Format the file | `textDocument/formatting` |  |
| Format the selection | `textDocument/rangeFormatting` |  |
| Errors, warnings and lint of an open file, when the client asks | `textDocument/diagnostic` | for clients that have `workspace/diagnostic/refresh`, which is sent when another file changes them |
| [Commands](#commands) | `workspace/executeCommand` | `pike.serverStatus`, `pike.clearCache`, `pike.checkWorkspace` |
| Format while typing | `textDocument/onTypeFormatting` | after `}` `;` |
| Search every folder of the workspace, and the ones added later | `workspace/didChangeWorkspaceFolders` |  |
| [Renaming a file](#renaming-a-file) updates the lines that name it | `workspace/willRenameFiles` |  |
| Keep the index current when a file is renamed | `workspace/didRenameFiles` |  |
| Errors, warnings and lint | `textDocument/publishDiagnostics` | sent by the server for every file that the client does not ask about. `code` names the problem, `codeDescription.href` [explains it](diagnostics/README.md) |
<!-- capabilities:end -->

Go to Definition on a symbol that Pike implements in C (`sizeof`, `Gmp.mpz`) opens a generated Markdown file in the cache directory, `pike-lsp/c-symbols/`, with a link to Pike's source. The file is read-only, and changes to it are not kept.

## Commands

The server runs three commands with `workspace/executeCommand`:

| Command | Argument | Answer |
|---|---|---|
| `pike.serverStatus` | optional `{ "redactPaths": true }` | a text: the versions of the server and of Pike, the paths in use, Roxen, trust, the index, the cache directory and memory. With `redactPaths` it has no home directory, user name or workspace name, for a report |
| `pike.clearCache` | none | `{ "directory": string }`: what was deleted, or `null` without a workspace. Only the cache of this workspace is deleted. The server then writes none until it is restarted, so restart it next |
| `pike.checkWorkspace` | none | finds the problems of every `.pike` and `.pmod` file in all folders, open or not, and pushes those of the files that are not open. Answers when it is done: `{ "text", "isComplete", "files", "checked", "problems", "notChecked" }`. The text is also shown with `window/showMessage` |

With [`trust: "syntaxOnly"`](#trust) the status is given without starting Pike,
and a check looks at the syntax only, and says so.

### Check the workspace

`pike.checkWorkspace` compiles what is saved on disk, in a process of its own, so
the editor stays quick. It is the [`check`](check.md) of the command line with the
settings of the editor, and finds the same.

- **Progress:** with `window.workDoneProgress` the client shows how far it is,
  and `window/workDoneProgress/cancel` stops it. `$/cancelRequest` does too.
  What was found until then stays.
- **What stays listed is true.** Every listed file is checked again when any Pike
  file is saved, changes on disk, appears or disappears, and when a setting
  changes. Files with errors come first. In a big project this takes a few
  seconds in the background. When Pike gives no answer for a file, what it
  had found there is not listed any more, and a message says so.
  Changes outside the editor need `workspace/didChangeWatchedFiles`. A text file
  that is taken in with `#include` or `#string` is watched by no editor: it is
  seen with the next change to a Pike file.
- **What is new needs the command.** A file that had no problem is looked at
  again by the next `pike.checkWorkspace`, not after every save.
- **Limits:** 10,000 files, 15 minutes and 10,000 listed problems. The message
  says when one was reached, and which files were not looked at in full: too
  large, Roxen code, or without an answer from Pike. The log names them.
In Neovim (run with 0.10.4), `:PikeStatus` prints the status and
`:PikeClearCache` deletes the cache. `:PikeCheckWorkspace` lists the problems
of all files in the quickfix window:

```lua
local function pike_command(command, show)
  local client = vim.lsp.get_clients({ name = "pike" })[1]
  if not client then return vim.notify("The Pike server is not running") end
  client.request("workspace/executeCommand", { command = command }, function(err, result)
    vim.notify(err and err.message or show(result))
  end)
end
vim.api.nvim_create_user_command("PikeStatus", function()
  pike_command("pike.serverStatus", function(status) return status end)
end, {})
vim.api.nvim_create_user_command("PikeCheckWorkspace", function()
  pike_command("pike.checkWorkspace", function(answer)
    vim.diagnostic.setqflist()
    return answer.text
  end)
end, {})
vim.api.nvim_create_user_command("PikeClearCache", function()
  pike_command("pike.clearCache", function(cleared) return "Deleted " .. tostring(cleared.directory) .. ". Restart the server." end)
end, {})
```

## Renaming a file

An editor that renames a file asks the server first (`workspace/willRenameFiles`).
The server answers with the edits for every line that names the file, the editor
applies them, and then it renames the file. Pike files, module files (`.pmod`) and
headers count, and so do these ways to name one:

| In the program | Edited when it leads to the renamed file |
|---|---|
| `inherit "dog.pike";`, `inherit "dog";`, `(program)"dog.pike"` | the name in the path |
| `#include "defs.h"`, `#include <defs.h>`, `#string "defs.h"` | the name in the path |
| `inherit Dog;`, `inherit .Dog;`, `import Shapes;`, `import .Shapes;` | the name |
| `Shapes.count()`, `.Shapes.count()`, `Dog()`, `program p = Dog;`, `Shapes.Box b;` | the name |

The server looks where each name leads, as Go to Definition does. A string or a
comment that only contains the name stays as it is.

**The places in doubt are named.** Some lines can name the file only when the
program runs: `compile_file(dir + "/dog.pike")`, `load("dog")`, `resolv("Dog")`, or
an undeclared `Dog` in `#if constant(Dog)`. The server edits the lines that it is
sure of and shows one message with `window/showMessage`: "Lines that may name
dog.pike too were not updated.", with file and line of the first ten places. Look at
them by hand. A name without its extension counts only when the workspace makes
programs of strings somewhere. What is only printed, and comments, never count.

**Some names are missed, without a message.** These are known defects. After the
rename of a file that a program loads in one of these ways, search for its name:

- the name is looked up or put together while the program runs: `registry["dog"]`,
  filled from `get_dir()`; `Stdio.read_file("plugins/" + n + ".pike")`; one string
  with several names, `"cow dog"`; `low_cast_to_program("dog")`;
  `master()->root_module["Dog"]`;
- the file is in a module folder that is a link to a folder outside the workspace;
- a macro joins the name from three parts, `D##X##g`, or from two arguments that are
  not next to each other;
- `write("dog.pike")`, where `write` is an inherited function of your own that loads it.

**No edits at all** when the new name, or the kind of rename, is the problem: "The lines
that name dog.pike were not updated." and the reason. The editor renames the file all
the same, because a server cannot stop it. Undo the rename, or change the lines by
hand. That happens when something names the file, and

- it moves to another folder, gets another extension, or several files are renamed at once;
- it is a module folder (`Foo.pmod/`) or its `module.pmod`;
- the new name is taken, by a file beside it, a module on the module path or one of
  Pike's own, or means something else at a place that would get it;
- a line asks for the new name already, and would find the renamed file;
- code names the file, and the new name is no Pike identifier or is a builtin of Pike;
- the new name has letters outside ASCII, quotes, `\`, `<`, `>` or control characters,
  or ends in `.pike.pike` or `.so.pike`, which Pike does not find in every such line;
- two folders of the workspace have a module of that name, and programs mean both;
- the line is in an open file outside the workspace, or in an open one that
  `indexIgnoreGlobs` leaves out. Such files are not searched while they are closed;
- the search takes longer than 15 seconds. On a project of 460 files it takes about
  half a second, and up to 6 seconds as the first request after a start without a cache.

A new name that hides a module of the module path, such as `Gmp.pmod`, is reported
also when nothing names the file: "Renaming My.pmod can break programs."

The editor has to announce `workspace.fileOperations.willRename`. VS Code does, for
renames in the Explorer. No other editor was tried. Without it nothing changes: the
lines stay as they are, and a rename of the name itself is refused.

## Troubleshooting

**The server does not start.** Run `pike-language-server --version` in the
environment the editor starts from. An editor started from the desktop may have
a shorter `PATH` than your shell. If so, use the full path of the program.

**No compiler errors.** They need Pike 8.0 or newer on `PATH`: check
`pike --version`. They are also off with [`trust: "syntaxOnly"`](#trust) and
with `diagnosticMode: "off"`. Roxen code is not compiled, because Pike cannot
compile it outside a running Roxen: set `roxenMode` to `"off"` to compile it
anyway.

**An option has no effect.** Check that it is in `initializationOptions`, and
restart the server after a change.

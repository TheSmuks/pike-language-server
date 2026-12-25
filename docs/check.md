# Checking a tree from the command line

`pike-language-server check` prints the problems an editor shows, for a whole
project: the compiler's errors and warnings and the server's own, with the same
[codes](diagnostics/README.md), places and severities.

```bash
npm install -g pike-language-server
cd my-project
pike-language-server check --trust
```

```
src/main.pike:12:10: error: Undefined identifier cofig. [undefined-identifier]
src/main.pike:30:7: warning: Unused local variable count. [unused-local]
```

The command is in the npm package and in the downloads of the
[latest release](https://github.com/TheSmuks/pike-language-server/releases/latest).
It needs [Pike](https://pike.lysator.liu.se/) 8.0 on `PATH`, or its path in
`PIKE_BINARY`.

[Trust](#trust) · [What is checked](#what-is-checked) · [Options](#options) · [Exit status](#exit-status) · [Settings](#settings) · [Outputs](#outputs) · [pre-commit](#pre-commit) · [GitHub Actions](#github-actions) · [Limits](#limits) · [What `check` cannot see](#what-check-cannot-see)

## Trust

Compiling Pike code runs parts of it: compile-time assertions, and the modules
that a file uses. So `check` refuses to run without `--trust`, with exit status
2, and starts no Pike.

Give `--trust` where you would run the project's own build or tests. A pull
request from a stranger is code you do not trust: check it on a machine without
secrets, such as a GitHub Actions job for the `pull_request` event.

There is no check without Pike. It would find syntax errors only, and a green
result would say more than it knows.

## What is checked

Without names, the `.pike` and `.pmod` files in the current folder and below.
Names of files and folders replace that. In a folder, `check` leaves out:

- files and folders whose name starts with a dot
- what the setting `pike.languageServer.indexing.ignoreGlobs` matches, relative
  to the root
- symbolic links to Pike code or to a folder, and pipes, sockets and devices
  with the name of Pike code. The report [names each](#not-checked).

A file that you name is always checked. That is the way to check one with
another ending. It must be a regular file, or a link to one.

Pike compiles the bytes on disk, not the text an editor makes of them. So a byte
order mark, which editors hide, is an error here, as it is for `pike`.

`--root` is the folder you would open in the editor. Pike looks for modules
there, so give it when you start the command in a subfolder.

## Options

| Option | Meaning |
|--------|---------|
| `--trust` | You trust the code: Pike may compile it |
| `--format <format>` | `text` (default), `json` or `sarif`, on stdout |
| `--fail-on <level>` | `error` (default), `warning`, `information` or `hint`: exit with 1 when there is one of this level or worse |
| `--settings <file>` | A JSON file with the [settings](#settings) of the editor |
| `--root <folder>` | The project's folder. Default: the current folder |
| `--max-files <n>` | Check nothing when there are more files. Default: 10000 |
| `--allow-roxen` | Roxen modules, which Pike cannot compile, do not fail the check |
| `--require-all` | Exit with 2 when anything was not checked, also symbolic links and files that a `#require` switches off |

After `--` there are only names of files.

## Exit status

| Status | Meaning |
|--------|---------|
| 0 | There is nothing of the level of `--fail-on`, and nothing that makes the status 2 |
| 1 | There is something of that level or worse, and nothing that makes the status 2 |
| 2 | A wrong command, no Pike, or a file that could not be checked |

What was found is printed with status 2 too.

### Not checked

Every report has a list of what was not checked, or not whole, with the reason.
Such a file does not count as checked.

| Kind in the JSON | What it is | Status 2 |
|------------------|------------|----------|
| `failed` | Pike crashed or did not finish in time, also with the [strict types preview](#settings), or the file cannot be read | always |
| `too-large` | A file over the [limit](#limits) | always |
| `roxen` | A Roxen module, which Pike cannot compile outside a running Roxen | not with `--allow-roxen` |
| `roxen-lines` | A file with lines that use a name only Roxen provides, such as `RXML`. The errors of those lines are not shown | not with `--allow-roxen` |
| `require` | A `#require` in the file is not met, so Pike compiles nothing of it | with `--require-all` |
| `link`, `not-a-file` | A symbolic link, or a pipe, socket or device, in a folder | with `--require-all` |

`#require` is how a module says that it needs something this machine may not
have, and `pike` refuses to run such a file. Give `--require-all` where
everything must be there. In a project that has nothing to do with Roxen, the
setting `"pike.roxen.mode": "off"` has every line checked.

## Settings

`check` reads no settings by itself, so its result does not depend on who runs
it. To use a project's settings, name the file:

```bash
pike-language-server check --trust --settings .vscode/settings.json
```

```json
{
  "pike.languageServer.modulePaths": ["/opt/pike/lib"],
  "pike.languageServer.diagnosticSeverity": {
    "unused-parameter": "off",
    "unused-local": "error"
  }
}
```

The file holds the [settings of the extension](../README.md#configuration). A relative
path in `modulePaths`, `includePaths` or `programPaths` starts at the root that is
checked. Settings of other extensions in the file are ignored. It must be plain JSON, without comments.
A `pike` setting or a code that does not exist, or a value out of range, is an
error: a misspelt severity would let through what the check is there to stop.

[Comments that suppress a problem](diagnostics/README.md) work as in the editor.
So does the preview of `#pragma strict_types`: with
`"pike.languageServer.strictTypesPreview": "warning"` or `"hint"`, its messages
begin with `With strict_types: ` and count for `--fail-on` with that severity.

Two values differ from the editor's when the file does not set them: Pike may
take 30 seconds for an answer instead of 5, and runs at normal priority.

## Outputs

**Text** has a line for each problem, `file:line:column: severity: message
[code]`, counted from 1. Lines that belong to it are indented. Then comes a line
`file: not checked: reason` for each of those. Paths start at the current folder.

**JSON** has the diagnostics as the Language Server Protocol defines them:
lines and columns count from 0, columns in UTF-16 units, and the severities are
1 (error) to 4 (hint). Every file that was opened is in `files`, also without
problems. `hidden` says how many problems of a file are over the limit and not in
its list; `summary` counts those too.

```json
{
  "version": 1,
  "serverVersion": "…",
  "pikeVersion": "8.0.1956",
  "root": "/home/me/my-project",
  "exitStatus": 2,
  "summary": { "files": 2, "checked": 1, "notChecked": 2, "error": 1, "warning": 0, "information": 0, "hint": 0 },
  "notChecked": [
    { "path": "src/slow.pike", "kind": "failed", "reason": "Pike did not finish in time", "isFailure": true },
    { "path": "vendor", "kind": "link", "reason": "a symbolic link, which is not followed", "isFailure": false }
  ],
  "files": [
    { "path": "src/main.pike", "uri": "file:///…", "diagnostics": [ … ] },
    { "path": "src/slow.pike", "uri": "file:///…", "diagnostics": [ … ] }
  ]
}
```

`version` changes when a field goes away or gets another meaning.

**SARIF** 2.1.0 is for code scanning services. Hints and information are of
level `note`. What was not checked is in the notifications of the run: an `error`
where the status is 2 for it, or a `warning`. `executionSuccessful` is `false`
with status 2.

The report goes to stdout. On stderr is a summary, and with JSON and SARIF the
list of what was not checked again.

## pre-commit

With [pre-commit](https://pre-commit.com), in `.pre-commit-config.yaml`:

```yaml
repos:
  - repo: local
    hooks:
      - id: pike-check
        name: pike check
        entry: pike-language-server check --trust
        language: system
        files: \.(pike|pmod)$
        require_serial: true
```

pre-commit names the changed files, and only those are checked. A change can
also break a file that uses the changed one: let CI check the whole tree.

## GitHub Actions

This shows the problems in the pull request and under *Security → Code
scanning*, and fails the job when there is an error. Code scanning is free for
public repositories.

```yaml
name: Pike
on:
  push:
    branches: [main]
  pull_request:

permissions:
  contents: read
  security-events: write

jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - run: sudo apt-get update && sudo apt-get install -y pike8.0
      - run: npm install -g pike-language-server
      - run: pike-language-server check --trust --format sarif > pike.sarif
      - uses: github/codeql-action/upload-sarif@v4
        # Status 1 means that there is something to show.
        if: success() || failure()
        with:
          sarif_file: pike.sarif
```

Without code scanning, leave out the last step, `security-events` and
`--format sarif > pike.sarif`.

## Limits

Each limit stops the check, or that file, with a message and status 2.

| Limit | Value | Changed by |
|-------|-------|------------|
| Files, and links and pipes in the folders | 10,000 | `--max-files` |
| Size of a file | 1 MB | `pike.languageServer.indexing.maxFileSizeBytes` |
| Time for one answer of Pike | 30 s | `pike.languageServer.worker.requestTimeoutMs`, up to 60 s |
| Time for one file | three times that | the same |

Two more limit only what is shown of a file, as in the editor: 100 problems, the
worst first (`pike.languageServer.maxNumberOfProblems`), and 1,000 hints. The
report says how many more there are. The counts and the exit status include them.

`check` does not use the editor's index cache. It neither reads nor changes it,
so it can run while the project is open.

## What `check` cannot see

`check` compiles as the editor does: one Pike process for many files. These
differ from `pike file.pike`:

- **Names of the server's own modules.** `Introspect` and `Common` resolve in
  your code, also where your project does not have them.
- **What another file left behind.** A module that calls `add_constant()` when it
  is loaded gives that name to the files checked after it. With modules that use
  each other in a circle, the result can depend on which file came first.
- **A finding on the line of a compiler error whose code is `off`.** With
  `undefined-identifier` off, an unused parameter on that line is not reported.
- **Broken neighbours.** A file that uses a good part of a module with a broken
  part is green when only that file is named. Check the whole tree.
- **Paths.** The root is also an include and program path, so
  `inherit "lib/util"` is found from every folder below it.
- **Some valid code is reported.** The server's parser finds syntax errors in a
  few files that `pike` accepts, among them some with names outside ASCII.
  A `// pike-lsp: ignore-next-line` comment silences one.
- **`#charset` of an encoding the server cannot read**, `utf-7` and `utf-32`
  among them, gives status 2, also when Pike compiles the file. So does a file
  whose name is not valid UTF-8.
- **Thousands of `/*` below a comment that is not closed** keep the server busy
  longer than the time limit. It ends with status 2, and only then after a signal.
- **A class that inherits its own name through its module**, such as
  `class Simple { inherit Lib.Simple; }` in `Lib.pmod`, can keep the server busy
  for ever, in the editor too. No time limit ends that, and only SIGKILL stops
  it: give a CI job a time limit of its own.
- A file name with a line break breaks its line in the text report. JSON and
  SARIF have it whole.

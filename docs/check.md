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

[Trust](#trust) · [What is checked](#what-is-checked) · [Options](#options) · [Exit status](#exit-status) · [Settings](#settings) · [Outputs](#outputs) · [pre-commit](#pre-commit) · [GitHub Actions](#github-actions) · [Limits](#limits)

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
- symbolic links. The summary says how many.

A file that you name is always checked. That is the way to check one with
another ending.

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

After `--` there are only names of files.

## Exit status

| Status | Meaning |
|--------|---------|
| 0 | Every file was checked, and there is nothing of the level of `--fail-on` |
| 1 | Every file was checked, and there is something of that level or worse |
| 2 | A wrong command, no Pike, or a file that could not be checked |

A file could not be checked when Pike crashed on it, did not finish in time, or
cannot compile it, as with Roxen modules. The summary on stderr names each one
and the reason. What was found in the other files is printed all the same.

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

The file holds the [settings of the extension](../README.md#configuration). Settings
of other extensions in it are ignored. It must be plain JSON, without comments.
A `pike` setting or a code that does not exist, or a value out of range, is an
error: a misspelt severity would let through what the check is there to stop.

[Comments that suppress a problem](diagnostics/README.md) work as in the editor.

Two values differ from the editor's when the file does not set them: Pike may
take 30 seconds for an answer instead of 5, and runs at normal priority.

## Outputs

**Text** has a line for each problem, `file:line:column: severity: message
[code]`, counted from 1. Lines that belong to it are indented. Paths start at
the current folder.

**JSON** has the diagnostics as the Language Server Protocol defines them:
lines and columns count from 0, columns in UTF-16 units, and the severities are
1 (error) to 4 (hint). Every checked file is listed, also without problems.

```json
{
  "version": 1,
  "serverVersion": "…",
  "pikeVersion": "8.0.1956",
  "root": "/home/me/my-project",
  "exitStatus": 1,
  "summary": { "files": 2, "notChecked": 1, "error": 1, "warning": 0, "information": 0, "hint": 0 },
  "files": [
    { "path": "src/main.pike", "uri": "file:///…", "diagnostics": [ … ] },
    { "path": "src/slow.pike", "uri": "file:///…", "diagnostics": [ … ], "notChecked": "Pike did not finish in time" }
  ]
}
```

`version` changes when a field goes away or gets another meaning.

**SARIF** 2.1.0 is for code scanning services. Hints and information are of
level `note`. Files that were not checked are notifications of the run, and
`executionSuccessful` is `false` then.

The report goes to stdout, and everything else to stderr.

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
| Files | 10,000 | `--max-files` |
| Size of a file | 1 MB | `pike.languageServer.indexing.maxFileSizeBytes` |
| Time for one answer of Pike | 30 s | `pike.languageServer.worker.requestTimeoutMs`, up to 60 s |
| Time for one file | three times that | the same |
| Problems shown for a file | 100, the worst first, and a line that says so | `pike.languageServer.maxNumberOfProblems` |

The last one does not change the exit status.

`check` does not use the editor's index cache. It neither reads nor changes it,
so it can run while the project is open.

# Integration tests in a real VS Code

These tests start VS Code with the built extension, through
`@vscode/test-electron`, and check what only an editor shows: activation, the
commands of the palette, tasks, a changed setting, several folders, the
reference lens and "Check Workspace".

`tests/lsp/` checks the answers of the server over the protocol, without an
editor. This folder checks the extension around it.

## What is here

| File | What it holds |
|---|---|
| `suite/index.ts` | The suite: activation, diagnostics, hover, semantic tokens, navigation, completion, the reference lens, several folders, settings. It loads the two files below. |
| `suite/commands.ts` | The commands of the palette, each run and checked by what it leaves: a process, a directory, a file. |
| `suite/checkWorkspace.ts` | "Check Workspace" and the Problems list. |
| `run-tests.ts` | Downloads VS Code, and starts it with the extension and the suite. |
| `suite/memory-probe.ts`, `run-memory-probe.ts` | Not a test: opens Pike's library and prints the memory of the extension host. `bun run memory-probe` in this folder. |
| `p2-verification.test.ts` | Not a VS Code test: it runs with `bun test` against a server in the same process. |

## Running

From the root of the repository:

```sh
bash scripts/test-vscode.sh
```

It builds the extension, compiles the suite and runs it under `xvfb-run`. It
needs `pike`, the modules of `pmp install`, and on Linux `xvfb`.

The window's own logs are in
`tests/integration/.vscode-test/user-data/logs/<time>/window1/exthost/`: the
output channel as `…/Pike Language Server.log`, and `exthost.log` for errors of
the extension host. The suite's output on the terminal has neither.

## When it runs

CI runs it for every pull request, as the job `vscode-integration`.

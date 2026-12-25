# ADR 0063: Commands ask the server, and start Pike without a shell

**Date**: 2026-12-25
**Status**: Accepted

---

## Context

The palette had three commands, two of them for moving lines. When something was wrong, a user could not see which Pike was in use, restart the server or empty its cache. Without Pike there was a warning and no way on. A Pike program could not be run from the editor, and its errors in a terminal were text.

## Decision

**What the server knows, the server says.** `pike.serverStatus` and `pike.clearCache` are commands of the server (`workspace/executeCommand`), and the VS Code commands call them. So Neovim and Helix have them too, and there is one implementation. The status is a text, as in rust-analyzer, because any client can show one. The ids differ from those in the palette: the language client registers every announced id as a command of VS Code, and an id can be registered once.

**The server redacts, not the client.** Only the server knows all the paths it names. With `redactPaths` it leaves out the home directory, the user name and the names of the workspace folders. The name of the cache directory contains the workspace's name, so that goes too.

**The status starts no Pike under `trust: "syntaxOnly"`**, and asks Pike for its version for two seconds at most.

**Clearing deletes one directory** and checks its name and its parent first: `<name>-<16 hex digits>` in `pike-lsp`. The server then writes no cache until it ends. Otherwise its shutdown would write back what it has just deleted.

**"Pike not found" is shown by whoever can lead on.** LSP can open a page (`window/showDocument`). It has no message for "open this setting". So:

| Client | Gets |
|---|---|
| sets `pikeNotFoundNotification` (VS Code) | the notification `pike/pikeNotFound`; it shows "Set path" and "How to install" itself |
| announces message actions and `showDocument` | `window/showMessageRequest` with "How to install", which opens the guide in the browser |
| any other | the address of the guide in `window/showMessage` |

This is what `compilerChecksNotification` does for files that are not compiled.

**A file is run as a task.** A terminal made for a program closes when the program ends with 0, and its output is gone. A task keeps it, and its errors go through the matcher `$pike` to the Problems list.

**No shell anywhere.** A task is a `ProcessExecution` with a list of arguments, and Hilfe is a terminal whose program is Pike. The selection is text sent to it. The variables of VS Code are the one thing left that acts on a name: it replaces `${...}` in every task, and `${command:...}` runs a command. A file with `${` in its path is refused.

**Both wait for trust**, like the compiler ([0046](0046-trust-gate-for-the-compiler.md)). In a workspace that is not trusted, "Run File" and "Send Selection" say why they do nothing, and no task is offered.

**The matcher needs an extension in the file name** that begins with a letter. Pike prints `file:line:message` for an error, with nothing before it, and `12:30:45 started` looks the same. The price is a script without an extension: its errors stay text. The lines of a backtrace are not problems; the terminal makes links of them. It leaves out files that are open (`applyTo: closedDocuments`, as `$tsc` does): the server shows their errors already, and takes them away when they are fixed.

**Our own tasks set `LONG_PIKE_ERRORS=1`.** Pike then prints whole paths. By default it shortens those below its working directory, and a matcher would have to know that directory.

**Hilfe gets 1024 NUL characters behind each selection.** Its line editor calls `Stdio.FILE.read(1024, 1)`, and that waits for more input while the buffer holds fewer than 1024 bytes, in 8.0.1116 and 8.0.1956. The end of a longer text stayed there until the next key. The editor ignores NUL, so now only NULs can stay. This needs no guess about time: of 32 combinations of length, chunk size and start, all pass on both versions; without it, every single write above 1024 bytes stopped.

## Consequences

- A server that hangs can be replaced: a request to it has a limit of five seconds, and a restart no longer needs its answer.
- An editor other than VS Code cannot restart a server through the server. Its own command does that.
- In a window without a folder a program runs in the home directory, because VS Code starts a terminal nowhere else there.

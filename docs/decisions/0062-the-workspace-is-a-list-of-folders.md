# ADR 0062: The workspace is a list of folders, and a file sees its own first

**Date**: 2026-12-25
**Status**: Accepted

---

## Context

A client sends the folders it has open as `workspaceFolders`, and says when one is added or removed. The server read `workspaceFolders[0]` and nothing after it (#291). A name from the second folder did not resolve, was reported as undefined, and was missing from workspace symbols, references and renames.

## Decision

**One list.** `index.workspaceRoot` is the folder, or all of them in the client's order. The search paths, the scans, the cache, Roxen detection and the worker take it from there (`util/workspaceFolders.ts`). There is no "main" folder, and no second property beside the list.

**Every folder is on the module, include and program paths, as `pike -M ws -M ws2 -I …` has it, and a file sees the paths of its own folder first.** The rest follow in the client's order. The compiler gets the paths in the same order for that file. Two unrelated projects open side by side may each have a `Util.pmod`; with one order for all files, one of the two would mean the other's, in the editor only. The worker can change the order from request to request: `prepare_environment` puts the paths of a request in front, and with Pike 8.0.1116 and 8.0.1956 the first path wins each time.

**A Pike process compiles for one folder.** Pike keeps every module it has compiled until the process ends. With a `Util.pmod` in `a` and `b`, and a `Foo.pmod` that uses `Util`, `Foo` stayed what it was for the first file that asked: after a file of `b`, a right program of `a` had an error and a wrong one had none. So the worker starts a fresh process when the next compile is for a file of another folder. That costs about 110 ms each time (119 ms from an edit to the answer, instead of 9 ms), and only when the user goes from one folder to another. With one folder it never happens.

**A rename is refused where a name means another file for the other folder's programs.** The index looks a name up as the folder of the file it is written in does; Pike looks it up on the paths of the program that runs. The `Util` in `a/Foo.pmod` is `a/Util.pmod` for a program in `a`, and `b/Util.pmod` for a program in `b` that uses `Foo`. No set of edits is right for both, so the rename says which files are to blame and changes nothing (`meaningByFolder.ts`). It is refused when the old or the new name is spelled both in what the two meanings lead to and in a file that can meet them. This reads the text, not the types, so it can refuse a rename that would have been right. Two projects that do not use each other are not affected.

**A path belongs to the innermost folder that holds it.** With `W/sub` and `W` both open, in either order, the paths in `W/sub` are not `W`'s own. Paths are compared by whole names: `/x/ws2` is not in `/x/ws`.

**Of several folders, a link is the folder it leads to.** The index names files by their real path. A folder kept under the link's name gave a file two names, and a rename edited the uses of one. One folder alone stayed as the client writes it until [ADR 0068](0068-one-real-name-inside-the-clients-name-outside.md).

**A folder without a path is left out**, with a line in the log: `file://host/share` on Linux, or `vscode-vfs:`.

**Parts of a module folder are joined.** With `Net.pmod/Client.pmod` in one folder and `Net.pmod/Server.pmod` in the other, Pike has one module `Net` with both, and so has the server. This looks at the paths in the workspace's folders, and only when there are several.

**A change of the list makes a new index** over the new list, like a change of `modulePaths` does. What a name means depends on every folder, so what the old index resolved cannot be kept. The Pike process is replaced too, because it only adds paths and never drops one. Requests that arrive after the change wait for the new index. The client is asked anew to watch the files, because some clients watch the folders they had when they were asked.

**An open file of a removed folder** loses its diagnostics at once. It is then checked again as any open file outside the workspace is, which is what a new session would show. Its folder's other files leave the index.

**The cache belongs to the list.** One folder has the cache directory it always had, so nobody starts cold after an update. Several have a directory named after a hash of the whole list in its order. A session with `ws` alone never starts from a cache written with `ws` and `ws2`, nor the other way round: the cache holds which file each name led to. A change of the list during the session starts from an empty index and does not load the cache of the new list. What the new index holds at the end of the session is written to that cache.

**Limits.** 32 folders are searched, the first ones of the client's list. Each is three more paths in every request to Pike, and one more place to look for every name. A client that has more is told in a message, and the next folder moves up when one is removed. `indexing.fullScanFileLimit` and the other limits hold for all folders together, and a folder that lies in another one is counted once.

**Relative paths in `modulePaths`, `includePaths` and `programPaths` are looked for in every folder.** Settings per folder would need `workspace/configuration` with a scope for each file, another shape of the settings, and an index for each folder. That is a step of its own. Before this change a relative path was left to the working directory of each process. The server's is the folder in VS Code and any other in another editor; Pike's is the directory the server is installed in. So Go to Definition could follow `"lib"` while the compiler reported the same name as undefined (seen with `check` on 3c624ac). Both get the folder now, also when there is only one. This is the one change on purpose for a workspace of one folder, and for `check`, whose one folder is the root it checks.

**Roxen is one installation for a session, and a decision for each folder.** The installation comes from the setting, then from the `pike.json` of any folder, then from the directories above any folder. Its paths are behind those of all folders. Whether a file is Roxen code is decided inside its own folder: a Roxen module in `ws2` says nothing about `ws`. A `module.pike` in any folder is the project's own, because Pike finds it, so `inherit "module";` is then no sign of Roxen.

**Trust is for the session.** With `trust: "syntaxOnly"` nothing starts Pike, whatever folders come and go.

## Alternatives

- **An index and a worker for each folder.** Each folder would keep its settings, cache and Pike process. But a name would never lead from one folder to the other, which is what #291 asks for, and every global search would have to merge the answers of several indexes.
- **One order of the paths for all files.** Simpler, and wrong for the second of two projects with a module of the same name.
- **Only new entries for the folder that was added.** Names that led nowhere, and names that led to a later folder, would all have to be found and dropped. The new index is what a restart would build.

## Consequences

- The answers about a file with a name that both folders have (definition, hover, references) are those for the programs of the file's own folder.
- A rename with several folders reads every file of the workspace to see what it names. With Roxen 6.1 and a second folder that is about 3 s more for each rename.
- With one folder, or none, the paths, the cache and the answers are those from before, except for the relative paths above.
- A name in the `module.pmod` of a module folder that two workspace folders both have (`Net.pmod/module.pmod` in each) is found in the file's own folder only, while Pike has both. A rename that would miss such a use is refused.
- Two workspace folders whose modules have the same name are not told apart in messages by more than the folder's name: `ws2/src/a.pike:4:12`.

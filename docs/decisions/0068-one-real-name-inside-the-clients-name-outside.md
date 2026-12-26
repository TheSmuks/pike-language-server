# ADR 0068: A file has its real name inside the server and the client's name outside

**Date**: 2026-12-26
**Status**: Accepted. Replaces one paragraph of [ADR 0062](0062-the-workspace-is-a-list-of-folders.md), "One folder alone stays as the client writes it".

---

## Context

An editor names a file by the path it was opened by. That path can go through a symbolic link: `~/work/app` may lead to `/data/app`. The index knows each file by its real path, and everything that asked a path of the module resolver, the document list or the folder list got the other one. With the workspace opened through a link (#407), a rename of a module's function edited the file under the cursor and left the uses out, without a message: the declaration that `Util.only()` leads to was `link/Util.pmod`, the uses in the index belonged to `real/Util.pmod`, and those are two declarations. Text that was not saved was read from the disk, because the open document was looked up by the real path.

The same happens below the root. A module folder that is linked into the project (`w/m.pmod` leads to `../outside`) was not walked, so the uses in it were never seen.

## Decision

**One place translates.** `clientNames.ts` wraps the connection once, in `createPikeServer`. Every message that comes in has its file URIs replaced by the real ones, and every answer, request and notification that goes out has the client's. Nothing behind it sees a path through a link, so no comparison of two paths has to think of one.

- An open document has the client's own URI, letter for letter. Another file has the client's name of the folder it is in.
- When the client has a folder open by both names, the real one is used.
- When it opens one file by two names, those are two texts, and the second one keeps its own name inside. This is as before.
- In `didChangeWatchedFiles` and in `oldUri` and `newUri` a link keeps its own last name: renaming a link is not renaming what it leads to (ADR 0066).
- Without a link nothing that goes out is read or copied.

**The folders of the workspace are real paths**, one alone too. The module resolver answers with real folders; the last name stays, since a line that names a file by a link must be known as one that does. Where two declarations are compared, their files are compared by the real path (`keyOf`).

**The index cache keeps its directory.** It is named after the folder as the client writes it (`cachedFolders`). Naming it after the real path would have given a session through a link another cache without a word, and left the old one behind.

**Links inside the workspace are followed**, folders and files. Each folder is walked once. A link that leads to a place the walk reaches anyway, or to a folder around the workspace, is not followed. `indexing.ignoreGlobs` is asked with the name of the link.

## Consequences

- The nine programs of #407: 5 broken before, 0 now. `tests/fixtures/rename/linked-workspace` and `linked-below-root`: 11 renames that change a program before, 0 now.
- `inherit "../x.pike"` in a file of a linked folder is looked for from the real folder. Pike looks from the path the program was started by. The two differ only for a path that leaves the linked folder.
- An `X.pmod` that is a link to a folder with another name: its files do not see the names of its `module.pmod` without a path to it, because by its real path the folder is no module.
- A link to a folder with a great many files makes the first search longer. The setting `indexing.ignoreGlobs` leaves it out.

## Alternatives

- **Compare by the real path wherever two names meet.** The resolver, the documents, the folder list, the overrides and the file rename each do; the next one that is forgotten fails without a message again.
- **Keep the client's name inside.** Files that the client never named, such as those the resolver finds, have only a real name, and a link below the root gives one file two names again.
- **Refuse a rename when the workspace is a link.** It says no to something that can be done right.

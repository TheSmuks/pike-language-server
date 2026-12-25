# ADR 0064: Go to Definition on a C symbol opens a generated page

**Date**: 2026-12-25
**Status**: Accepted

---

## Context

`_Stdio.Fd`, `Gmp.mpz` and `sizeof` have no Pike source. Hover describes them, and Go to Definition answered `null` (#228). Their sources are on GitHub, and users do not have them.

Two things had to be decided: how a page that no file holds reaches the editor, and where the position in the C sources comes from. The answer has to work in an editor that knows nothing about this server, and without Pike (`trust: "syntaxOnly"`, ADR 0046).

## Decision 1: the page is a Markdown file in the cache directory

The server writes `<cache>/pike-lsp/c-symbols/<Pike version>/<symbol>.md` and answers with its `file:` URI.

- **Every editor can open it.** It is an ordinary location.
- **It is Markdown, not Pike.** An editor does not send it to this server. So it has no diagnostics, is not indexed, is never a rename target, and is in no reference list. No code has to exclude it.
- **It is read-only.** The file has no write permission. VS Code does not look at that by default, so the extension sets the default of `files.readonlyInclude` for these files. An integration test types into a page, and fails without the setting.
- **It is written once.** The server compares the text first. An edit by hand is put back on the next request.
- **The signature is the one of hover.** `describeCSymbol` gives both their text, from the bundled indexes and by the symbol alone. The page is not made from the hover at the position asked for: that can be the compiler's type of an expression, or missing without Pike, and the page would be written again each time. Hover showed the global `time()` for the `time` of a `HTTPAccept.LogEntry`, and the type `scope(0,function(string : int) | …` for the `write` of a `_Stdio.Fd`; both now have their own signature and documentation.
- **The name is looked up as Pike does**: in what the classes and the file around it inherit, then in what is imported, then among the global functions. In a class that inherits `_Stdio.Fd`, `write` is the file's.
- It is beside the caches of the workspaces, not in one: a page is the same for all of them, and "Clear index cache" does not delete a page that is open.

### Alternatives considered

- **`workspace/textDocumentContent` (LSP 3.18).** The client asks the server for the text of a URI with a scheme of the server, and treats it as read-only. It needs the client's support, so the file is needed as well, and there would be two ways to test. When the editors have it, the page's text can be served that way without a change to it.
- **A scheme with a content provider in the VS Code client.** Eclipse JDT LS (`jdt:`) and clojure-lsp (`jar:`, with the request `clojure/dependencyContents`) do this. Each editor then needs a plugin that knows the scheme. clojure-lsp has a setting for the scheme for that reason.
- **A generated file.** Lua's language server does this for Lua's built-in library: it writes the files for the configured version and language to a directory, compares before it writes, and answers with their paths. This is the choice.
- **A generated `.pike` file.** It would have highlighting, and everything the server does with a Pike file would need an exception.

## Decision 2: the positions are an index in the package

`scripts/build-c-symbols-index.ts` builds the index from the sources of the Pike releases that CI tests (8.0.1116 and 8.0.1956). It is committed as two files, read through `server/src/bundledData.ts` (ADR 0059):

- `c-symbols.json`: file and line for each release, and the declared type.
- `c-symbols-autodoc.json`: the documentation from the C sources.

A symbol comes from two places:

- **Pike's own AutoDoc extractor** gives path, position, signature and documentation of what is documented.
- **Pike itself** names what it reaches without a Pike source, also undocumented (`Image.Image()->blur`). A scan of the sources finds where such a name is registered (`ADD_FUNCTION("blur", …)`, `PIKEFUN`, `PIKECLASS`, `DECLARE_ERROR`, the list `errnos.list`).

**A line is recorded only if the name is on it** in that release's source. For a module, the line is its `PIKE_MODULE_INIT`. For a class with two names it can have the other one: `Array.Iterator` is `PIKECLASS array_iterator`, at the line Pike gives for the class. Otherwise the index has the file alone, and the page says so. The position that Pike reports at run time is not used as a line: for `Nettle.AES` it is a line of a template that `cipher.cmod` includes, and for `Image.Image` it is the end of a loop over all classes.

For a release that is not in the index, the page links the file in that release without a line, and the line in the nearest release it knows.

The files are read for a request and not kept: a definition or hover asks for them only when no Pike source has the name, and reading takes some 10 ms.

### Alternatives considered

- **Extract on demand from an installed Pike.** Installations have no C sources.
- **Ask the running Pike for the position.** It reports a class, not its functions, and with the errors above. Without trust it cannot be asked.

## What is not covered

- GTK: its sources are generated by a tool of its own, and AutoDoc does not read them.
- For 53 of some 6,300 symbols not even the file is known. Their page links the file of the module.
- For 548 more the line is not known, for example the members that Nettle's macros make. Their page says so and links the file.
- `Regexp.PCRE._pcre` is in the index from the sources, but neither Pike at hand has that module, so no test asks for it.

## How it is checked

`bun tools/lsp-audit/c-symbols-sweep.ts --sources <clone of pikelang/Pike at the tag>` lets Pike choose symbols it has no Pike source for, asks for hover and definition on each, and looks up every link in the clone, with rules of its own and not with the index. The test gate runs it on 50 symbols without the clone, which CI does not have.

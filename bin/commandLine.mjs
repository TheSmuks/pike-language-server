/**
 * What `--help` and `--version` print, for every way to start the server:
 * bin/pike-language-server, `node server.mjs` and the standalone binaries.
 *
 * Plain JavaScript, because the npm launcher runs unbundled. Types are in
 * commandLine.d.mts.
 */

const USAGE = `pike-language-server — Tier-3 LSP implementation for Pike

Usage:
  pike-language-server [--stdio]   Start the server (stdio transport; default)
  pike-language-server check       Check files as an editor does (see check --help)
  pike-language-server --version   Print the version and exit
  pike-language-server --help      Print this message and exit
`;

const CHECK_USAGE = `pike-language-server check — the editor's diagnostics for a tree

Usage:
  pike-language-server check --trust [options] [file or folder ...]

Checks the files, and the .pike and .pmod files in the folders. Default: the
current folder. Compiling Pike code runs parts of it, so nothing is checked
without --trust.

Options:
  --trust             You trust the code: Pike may compile it
  --format <format>   text (default), json or sarif, on stdout
  --fail-on <level>   error (default), warning, information or hint: exit with 1
                      when there is one of this level or worse
  --settings <file>   A JSON file with the settings of the editor, such as
                      .vscode/settings.json
  --root <folder>     The project's folder, as opened in the editor. Default: the
                      current folder
  --max-files <n>     Check nothing when there are more (default 10000)
  --allow-roxen       Roxen modules, which Pike cannot compile, do not fail the check
  --require-all       Fail with 2 when anything was not checked, also symbolic
                      links and files that a #require switches off

Exit status:
  0  nothing of the level of --fail-on
  1  something of that level or worse
  2  a wrong command, no Pike, or a file that could not be checked

Guide: https://github.com/TheSmuks/pike-language-server/blob/main/docs/check.md
`;

/** The text to print instead of starting the server, or null to start it. */
export function commandLineAnswer(args, version) {
  if (args[0] === "check") {
    // After "--" there are only files.
    const end = args.indexOf("--");
    const options = end < 0 ? args : args.slice(0, end);
    return options.includes("--help") || options.includes("-h") ? CHECK_USAGE : null;
  }
  if (args.includes("--version") || args.includes("-v")) return `pike-language-server ${version}\n`;
  if (args.includes("--help") || args.includes("-h")) return USAGE;
  return null;
}

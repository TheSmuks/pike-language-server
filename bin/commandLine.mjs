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
  pike-language-server --version   Print the version and exit
  pike-language-server --help      Print this message and exit
`;

/** The text to print instead of starting the server, or null to start it. */
export function commandLineAnswer(args, version) {
  if (args.includes("--version") || args.includes("-v")) return `pike-language-server ${version}\n`;
  if (args.includes("--help") || args.includes("-h")) return USAGE;
  return null;
}

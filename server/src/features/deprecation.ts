/**
 * What is deprecated: a declaration with the modifier `__deprecated__`, one
 * whose `//!` lines hold `@deprecated`, and what the documentation of Pike's
 * own library calls so. Pike warns about the first only.
 */

import type { Declaration, SymbolTable } from "./symbolTable";
import stdlibAutodoc from "../data/stdlib-autodoc.json";

/** Set `deprecated` on the declarations of a file that are. */
export function markDeprecated(table: SymbolTable, source: string): void {
  if (!source.includes("deprecated")) return;
  const lines = source.split("\n");
  for (const decl of table.declarations) {
    if (decl.modifiers?.includes("__deprecated__") || isDocumentedSo(lines, decl)) decl.deprecated = true;
  }
}

/**
 * The comment lines directly above belong to the declaration that starts the
 * next line, as in Pike's own documentation: after an empty line they are about
 * something else, and a parameter or a one-line class's member is not meant.
 */
function isDocumentedSo(lines: string[], { range: { start } }: Declaration): boolean {
  if (!/^[\w\s]*$/.test((lines[start.line] ?? "").slice(0, start.character))) return false;
  for (let row = start.line - 1; row >= 0 && /^\s*\/\//.test(lines[row]); row--) {
    if (/^\s*\/\/!\s*@deprecated\b/.test(lines[row])) return true;
  }
  return false;
}

/** The index writes the modifier as `"deprecated"int size()`. */
export function isDeprecatedEntry({ signature, markdown }: { signature: string; markdown: string }): boolean {
  return /^(?:"deprecated"|__deprecated__\()/.test(signature) || markdown.includes("**Deprecated:**");
}

let libraryPaths: ReadonlySet<string> | undefined;

/** `Protocols.HTTP.unentity`: a deprecated name of Pike's library, with its modules. */
export function isDeprecatedLibraryPath(path: string): boolean {
  libraryPaths ??= new Set(Object.entries(stdlibAutodoc)
    .filter(([, entry]) => isDeprecatedEntry(entry))
    .map(([key]) => key.replace(/^predef\./, "")));
  return libraryPaths.has(path);
}

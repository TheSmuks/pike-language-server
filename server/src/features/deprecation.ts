/**
 * What is deprecated: a declaration with the modifier `__deprecated__`, one
 * whose `//!` lines hold `@deprecated`, and what the documentation of Pike's
 * own library calls so. Pike warns about the first only.
 */

import { CompletionItemTag, SymbolTag, type ClientCapabilities } from "vscode-languageserver/node";
import type { Declaration, SymbolTable } from "./symbolTable";
import stdlibAutodoc from "../data/stdlib-autodoc.json";

/** Who says that something is deprecated. Pike reads the modifier only. */
export type DeprecatedBy = "modifier" | "documentation";

/** Set `deprecated` on the declarations of a file that are. */
export function markDeprecated(table: SymbolTable, source: string): void {
  if (!source.includes("deprecated")) return;
  const lines = source.split("\n");
  for (const decl of table.declarations) {
    if (decl.modifiers?.includes("__deprecated__")) decl.deprecated = "modifier";
    else if (isDocumentedSo(lines, decl)) decl.deprecated = "documentation";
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
export function entryDeprecatedBy({ signature, markdown }: { signature: string; markdown: string }): DeprecatedBy | undefined {
  if (/^(?:"deprecated"|__deprecated__\()/.test(signature)) return "modifier";
  return markdown.includes("**Deprecated:**") ? "documentation" : undefined;
}

let libraryPaths: ReadonlyMap<string, DeprecatedBy> | undefined;

/** For `Protocols.HTTP.unentity`, a name of Pike's library with its modules. */
export function libraryDeprecatedBy(path: string): DeprecatedBy | undefined {
  libraryPaths ??= new Map(Object.entries(stdlibAutodoc).flatMap(([key, entry]) => {
    const by = entryDeprecatedBy(entry);
    return by ? [[key.replace(/^predef\./, ""), by] as const] : [];
  }));
  return libraryPaths.get(path);
}

/** The fields of a symbol or a completion item that say "deprecated". */
export interface DeprecatedFields { tags?: [1]; deprecated?: true }
/** Those that the client reads, per kind of answer. */
export interface DeprecatedFieldsRead { completion: DeprecatedFields; documentSymbol: DeprecatedFields; workspaceSymbol: DeprecatedFields }

/**
 * A client announces that it reads `tags`. The older `deprecated` it announces
 * for completion only; in a symbol it needs no announcement.
 */
export function deprecatedFieldsRead(capabilities: ClientCapabilities | undefined): DeprecatedFieldsRead {
  const item = capabilities?.textDocument?.completion?.completionItem;
  const forSymbols = (tagSupport: { valueSet: SymbolTag[] } | undefined): DeprecatedFields =>
    tagSupport?.valueSet?.includes(SymbolTag.Deprecated) ? { tags: [SymbolTag.Deprecated] } : { deprecated: true };
  const olderItem: DeprecatedFields = item?.deprecatedSupport ? { deprecated: true } : {};
  return {
    completion: item?.tagSupport?.valueSet?.includes(CompletionItemTag.Deprecated) ? { tags: [CompletionItemTag.Deprecated] } : olderItem,
    documentSymbol: forSymbols(capabilities?.textDocument?.documentSymbol?.tagSupport),
    workspaceSymbol: forSymbols(capabilities?.workspace?.symbol?.tagSupport),
  };
}

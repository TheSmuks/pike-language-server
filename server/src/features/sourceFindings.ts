/**
 * What the server finds in a document without the compiler: parse errors and
 * lint. A rule that fails is logged and finds nothing.
 */

import type { Connection, Diagnostic } from "vscode-languageserver/node";
import { getParseDiagnostics } from "./diagnostics";
import { buildUnparsedDiagnostic } from "./diagnosticUtils";
import { runLintRules } from "./lintRules";
import { parse, UnreadableText, type Tree } from "../parser";
import { buildSymbolTable, type SymbolTable } from "./symbolTable";
import type { WorkspaceIndex } from "./workspaceIndex";
import { logError, ErrorCategory } from "../util/errorLog.js";

/** Parse the source and extract parse diagnostics. Returns both to avoid double-parsing.
 *  When uri is provided, the parser cache is used instead of re-parsing from scratch.
 *  Of a text that cannot be parsed, a diagnostic says so: without one the file looks clean. */
export function safeParse(
  connection: Connection, source: string, uri?: string,
): { tree: Tree | null; diagnostics: Diagnostic[]; lines: string[] } {
  const lines = source.split('\n');
  try {
    const tree = parse(source, uri);
    return { tree, diagnostics: getParseDiagnostics(tree), lines };
  } catch (err) {
    if (!(err instanceof UnreadableText)) logError(connection, ErrorCategory.Parse, `safeParse(${uri ?? "unknown"})`, err);
    return { tree: null, diagnostics: [buildUnparsedDiagnostic(err)], lines };
  }
}

/** Lint diagnostics (unused vars, unreachable code). Returns [] on parse failure. */
export function safeLintDiagnostics(
  connection: Connection, index: WorkspaceIndex, tree: Tree | null, uri: string, version: number, source: string,
): Diagnostic[] {
  if (tree === null) return [];
  try {
    // Reuse the symbol table the workspace index already built for this exact
    // version instead of rebuilding it — buildSymbolTable is the single most
    // expensive step of the diagnose path (~5x a parse). The index builds a
    // table on every upsert (i.e. every didChange), so by the time the
    // debounced diagnose fires, a matching table is almost always present.
    const table = getIndexedSymbolTable(index, uri, version)
      ?? buildSymbolTable(tree, uri, version, undefined, source);
    return runLintRules(tree, table, source);
  } catch (err) {
    logError(connection, ErrorCategory.Diagnostics, `safeLintDiagnostics(${uri})`, err);
    return [];
  }
}

/**
 * Return the index's cached symbol table for `uri` only when it matches the
 * requested version and is not stale; otherwise null so the caller rebuilds.
 * Guards against serving a table that predates the content being linted.
 */
function getIndexedSymbolTable(index: WorkspaceIndex, uri: string, version: number): SymbolTable | null {
  const entry = index.getFile(uri);
  if (!entry) return null;
  if (entry.stale) return null;
  if (entry.version !== version) return null;
  return entry.symbolTable;
}

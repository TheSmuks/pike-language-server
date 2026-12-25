/**
 * Uses of what another file declares deprecated.
 *
 * A file's own table does not hold the names it inherits or imports, so each
 * is looked up the way Go to Definition does it. Only names that some indexed
 * file deprecates are, which leaves nothing to do in most files.
 */

import type { Diagnostic } from "vscode-languageserver-types";
import type { TextDocuments } from "vscode-languageserver/node";
import type { TextDocument } from "vscode-languageserver-textdocument";
import type { Reference, SymbolTable } from "./symbolTable";
import type { WorkspaceIndex } from "./workspaceIndex";
import { resolveAccessCore } from "./accessResolver";
import { parse, withBorrowedTree } from "../parser";
import { deprecatedUse } from "./lintRules/deprecatedUses";

/** Bound on the lookups for one file. Pike's own library has 97 deprecated declarations in all. */
const LOOKUPS_MAX = 200;

const deprecatedIn = new WeakMap<SymbolTable, readonly string[]>();

function deprecatedNames(index: WorkspaceIndex): Set<string> {
  const names = new Set<string>();
  for (const { symbolTable } of index.getAllEntries()) {
    if (!symbolTable) continue;
    let own = deprecatedIn.get(symbolTable);
    if (!own) {
      own = symbolTable.declarations.filter(decl => decl.deprecated).map(({ name }) => name);
      deprecatedIn.set(symbolTable, own);
    }
    for (const name of own) names.add(name);
  }
  return names;
}

/** The names this file does not declare that may be a deprecated one of another file. */
export function possibleUses(index: WorkspaceIndex, table: SymbolTable): Reference[] {
  const names = deprecatedNames(index);
  if (names.size === 0) return [];
  return table.references.filter(({ name, resolvesTo }) => resolvesTo === null && names.has(name));
}

export async function deprecatedUsesElsewhere(
  index: WorkspaceIndex, documents: TextDocuments<TextDocument>, uri: string, table: SymbolTable,
): Promise<{ uses: Diagnostic[]; /** How many names were not looked up. */ skipped: number }> {
  const text = documents.get(uri)?.getText() ?? "";
  // The resolver reads the tree after it has read other files.
  const memberAt = (line: number, character: number) => withBorrowedTree(parse(text, uri), tree =>
    resolveAccessCore({ index, documents, stdlibIndex: {} }, table, uri, line, character, tree));
  const uses: Diagnostic[] = [];
  const possible = possibleUses(index, table);
  for (const ref of possible.slice(0, LOOKUPS_MAX)) {
    const { line, character } = ref.loc;
    // `make()->old()` has a receiver without a name.
    const isMember = ref.lhsName !== undefined || ref.kind === "arrow_access" || ref.kind === "dot_access";
    const target = isMember ? await memberAt(line, character) : await index.resolveCrossFileDefinition(uri, line, character);
    if (target) uses.push(...deprecatedUse(ref, target.decl));
  }
  return { uses, skipped: Math.max(0, possible.length - LOOKUPS_MAX) };
}

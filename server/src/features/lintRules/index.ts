/**
 * Lint pipeline — orchestrates all fast tree-sitter lint rules.
 *
 * Decision 0028: The lint layer runs synchronously on every parse (<5ms total).
 * Each rule is a pure function that takes the parse tree and symbol table and
 * returns diagnostics. This module runs all rules and merges the results.
 *
 * Rules are ordered by typical output count (cheapest first):
 * 1. Unused symbols (few diagnostics, uses symbol table)
 * 2. Unreachable code (rare, pure AST walk)
 * 3. Missing return (only non-void functions)
 * 4. Unused imports (few, uses symbol table + text scan)
 * 5. Deprecated uses (few, uses symbol table)
 */

import type { Tree } from "web-tree-sitter";
import type { SymbolTable } from "../symbolTable";
import type { Diagnostic } from "vscode-languageserver-types";
import { detectUnusedSymbols, type LintOptions } from "./unusedSymbols";
import { detectUnreachableCode } from "./unreachableCode";
import { detectMissingReturn } from "./missingReturn";
import { detectUnusedImports } from "./unusedImports";
import { detectDeprecatedUses } from "./deprecatedUses";

export { detectUnusedSymbols } from "./unusedSymbols";
export { detectUnreachableCode } from "./unreachableCode";
export { detectMissingReturn } from "./missingReturn";
export { detectUnusedImports } from "./unusedImports";
export { CODE_UNUSED_VARIABLE, CODE_UNUSED_PRIVATE, CODE_UNUSED_PARAMETER } from "./unusedSymbols";
export { CODE_UNREACHABLE } from "./unreachableCode";
export { CODE_MISSING_RETURN } from "./missingReturn";

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export interface AllLintOptions extends LintOptions {
  /** Enable/disable individual rules. Default: all enabled. */
  unusedSymbols?: boolean;
  unreachableCode?: boolean;
  missingReturn?: boolean;
  unusedImports?: boolean;
  deprecatedUses?: boolean;
}

/**
 * Run all lint rules and return merged diagnostics.
 *
 * This is the entry point called by DiagnosticManager on every parse.
 * Returns diagnostics from all enabled rules, in order.
 *
 * Performance budget: <5ms for a 500-line file.
 */
export function runLintRules(
  tree: Tree,
  table: SymbolTable,
  source: string,
  options?: AllLintOptions,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  if (options?.unusedSymbols !== false) {
    diagnostics.push(...detectUnusedSymbols(tree, table, source, options));
  }

  if (options?.unreachableCode !== false) {
    diagnostics.push(...detectUnreachableCode(tree, table.uri));
  }

  if (options?.missingReturn !== false) {
    diagnostics.push(...detectMissingReturn(tree, table, source));
  }

  if (options?.unusedImports !== false) {
    diagnostics.push(...detectUnusedImports(tree, table, source));
  }

  if (options?.deprecatedUses !== false) {
    diagnostics.push(...detectDeprecatedUses(table, source));
  }

  return diagnostics;
}

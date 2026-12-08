/**
 * Unused symbol lint rule — detects declarations with zero references.
 *
 * Decision 0028: Fast tree-sitter lint layer. This rule examines the symbol
 * table for local variables and parameters that are declared but never
 * referenced. It runs synchronously on every parse (<1ms).
 *
 * Scope: variables (DeclKind.Variable) and parameters (DeclKind.Parameter)
 * in program, function/method, block, and class scopes.
 *
 * Exclusions:
 * - Variables/params prefixed with `_` (Pike convention for intentionally unused)
 * - The bare `_` identifier (wildcard)
 */

import {
  type SymbolTable,
  type Declaration,
} from "../symbolTable";
import { isWrittenInFile } from "../query";
import { Diagnostic, DiagnosticSeverity, DiagnosticTag, Range } from "../diagnostics";

// ---------------------------------------------------------------------------
// Lint rule codes (P3xxx range, per decision 0028)
// ---------------------------------------------------------------------------

export const CODE_UNUSED_VARIABLE = "P3001";
export const CODE_UNUSED_PARAMETER = "P3002";

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export interface LintOptions {
  /** Emit diagnostics for unused parameters. Default: true. */
  checkParameters?: boolean;
}

/**
 * Detect unused local variables and parameters.
 *
 * A declaration is "unused" if:
 * 1. Its scope is not file-level (file-scope symbols may be exported)
 * 2. No reference in the symbol table resolves to its declaration ID
 * 3. Its name is not prefixed with `_` (convention for intentionally unused)
 *
 * Returns diagnostics with severity Warning so VSCode renders a visible squiggle
 * instead of the subtle dotted Hint underline.
 */
export function detectUnusedSymbols(
  table: SymbolTable,
  options?: LintOptions,
): Diagnostic[] {
  const checkParams = options?.checkParameters ?? true;
  const diagnostics: Diagnostic[] = [];

  for (const decl of table.declarations) {
    if (!isLintable(decl, table, checkParams)) continue;

    // Count references that resolve to this declaration.
    const refCount = countReferencesTo(table, decl.id);
    if (refCount > 0) continue;

    const isParam = decl.kind === "parameter";
    const diag = Diagnostic.create(
      nameRange(decl),
      isParam
        ? `Parameter '${decl.name}' is unused`
        : `Variable '${decl.name}' is unused`,
      DiagnosticSeverity.Warning,
      isParam ? CODE_UNUSED_PARAMETER : CODE_UNUSED_VARIABLE,
      "pike-lsp-lint",
    );
    // Unnecessary tag fades the identifier grey in the editor, matching how
    // modern language servers render dead declarations.
    diag.tags = [DiagnosticTag.Unnecessary];
    diagnostics.push(diag);
  }

  return diagnostics;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Check if a declaration should be linted for unused status. */
function isLintable(
  decl: Declaration,
  table: SymbolTable,
  checkParams: boolean,
): boolean {
  // Only variables and parameters.
  if (decl.kind !== "variable" && decl.kind !== "parameter") return false;

  // Skip parameters if not checking them.
  if (decl.kind === "parameter" && !checkParams) return false;

  // Members merged in from an inherited or included file carry that file's
  // coordinates; flagging them here put the warning on an unrelated line.
  if (!isWrittenInFile(table, decl)) return false;

  // Skip `_`-prefixed names (Pike convention for intentionally unused).
  if (decl.name.startsWith("_")) return false;

  const scope = table.scopeById.get(decl.scopeId);
  if (!scope) return false;

  // File-scope (program-scope) variables can be the file's external API: in Pike
  // a public/protected/unmarked top-level variable is an object/module member
  // reachable by inheritors (`inherit`), importers (`import`, `Module.var`), or
  // `->` from other files. Linting a single file can't see those cross-file uses,
  // so flagging such a variable as "unused" is a false positive that pollutes any
  // library/module/header opened on its own. Only a `private` file-scope variable
  // is provably file-local (not inherited, not externally reachable) and thus
  // safe to flag. Locals inside functions/blocks are always lintable.
  if (scope.kind === "file") {
    if (isHeaderFragment(table.uri)) return false;
    if (!(decl.modifiers?.includes("private") ?? false)) return false;
  }

  return true;
}

/**
 * Pike include fragments: `.h` and `.inc` files are pure headers, never
 * compiled as standalone programs. `.pike`/`.pmod` are real programs/modules
 * and keep normal file-scope linting.
 */
function isHeaderFragment(uri: string): boolean {
  const lower = uri.toLowerCase();
  return lower.endsWith(".h") || lower.endsWith(".inc");
}

/** Count references that resolve to a given declaration ID. */
function countReferencesTo(table: SymbolTable, declId: number): number {
  let count = 0;
  for (const ref of table.references) {
    if (ref.resolvesTo === declId) {
      count++;
    }
  }
  return count;
}

/** Extract the name range from a declaration as an LSP Range. */
function nameRange(decl: Declaration): Range {
  return Range.create(
    { line: decl.nameRange.start.line, character: decl.nameRange.start.character },
    { line: decl.nameRange.end.line, character: decl.nameRange.end.character },
  );
}

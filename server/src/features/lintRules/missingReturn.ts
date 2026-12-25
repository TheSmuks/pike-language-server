/**
 * Missing return lint rule — detects non-void functions with zero return statements.
 *
 * Decision 0028: Part of the fast tree-sitter lint layer. This rule examines
 * function declarations that declare a non-void, non-mixed return type and
 * checks whether the function body contains any return_statement nodes.
 *
 * Pike functions that declare a return type are expected to return a value.
 * A function like `int getAge() { write("oops"); }` would be flagged because
 * it declares `int` return type but never returns anything.
 *
 * Exclusions:
 * - Functions with `void` return type (nothing to return)
 * - Functions with `mixed` return type (may or may not return)
 * - Functions with no declared return type (untyped)
 * - Constructors (`create` method) — Pike constructors return void implicitly
 * - Prototypes (`int f(int x);`) — there is no body to return from
 * - Functions merged in from an inherited or included file — their ranges are
 *   that file's coordinates
 */

import type { Tree, Node } from "web-tree-sitter";
import type { Diagnostic } from "vscode-languageserver-types";
import { DiagnosticSeverity } from "vscode-languageserver-types";
import type { SymbolTable, Declaration } from "../symbolTable";
import type { ServerCode } from "../diagnosticCodes";
import { isWrittenInFile } from "../query";
import { firstIndexAtOrAfter } from "../../util/sortedSearch";

/** Diagnostic code for missing return. */
export const CODE_MISSING_RETURN = "missing-return" satisfies ServerCode;

/** `return` as a statement, or as a macro argument the expansion completes. */
const RETURN_TYPES = ["return_statement", "macro_argument_tail_stmt"];

/** Return types that don't require an explicit return. */
const IMPLICIT_VOID_TYPES = new Set(["void", "mixed"]);

/**
 * Detect functions that declare a non-void return type but have zero
 * return statements in their body.
 *
 * @param tree - tree-sitter parse tree
 * @param table - symbol table with declarations and scopes
 * @returns diagnostics for functions missing return statements
 */
// `source` is unused now that tree-sitter columns and LSP characters are both
// UTF-16 code units — kept on the signature so existing callers don't need
// to change.
export function detectMissingReturn(
  tree: Tree,
  table: SymbolTable,
  source: string,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const returnStarts = tree.rootNode
    .descendantsOfType(RETURN_TYPES)
    .map((node) => node.startIndex);

  // Walk all function declarations with a declared return type
  for (const decl of table.declarations) {
    if (decl.kind !== "function") continue;
    if (!decl.declaredType) continue;
    if (IMPLICIT_VOID_TYPES.has(decl.declaredType)) continue;
    if (!isWrittenInFile(table, decl)) continue;

    // Skip constructors
    if (decl.name === "create") continue;

    // decl.range and tree-sitter columns are both UTF-16 code units.
    const funcNode = tree.rootNode.descendantForPosition({
      row: decl.range.start.line,
      column: decl.range.start.character,
    });
    if (!funcNode) continue;

    // Walk up to the actual function_definition or function_declaration
    const funcDef = findFunctionDefinition(funcNode, decl);
    if (!funcDef) continue;
    if (!funcDef.children.some((child) => child?.type === "block")) continue;

    // Check if the function body contains any return_statement
    if (hasReturnStatement(funcDef, returnStarts)) continue;

    // Flag it
    diagnostics.push({
      severity: DiagnosticSeverity.Hint,
      range: decl.nameRange ?? decl.range,
      message: `Function '${decl.name}' declares return type '${decl.declaredType}' but contains no return statement`,
      source: "pike-lint",
      code: CODE_MISSING_RETURN,
    });
  }

  return diagnostics;
}

/**
 * Find the function_definition or function_declaration node for a declaration.
 * The node at the declaration's start position may be an identifier inside
 * the function. Walk up to find the enclosing function node.
 */
function findFunctionDefinition(node: Node, decl: Declaration): Node | null {
  let current: Node | null = node;
  while (current) {
    if (
      current.type === "function_definition" ||
      current.type === "function_declaration" ||
      current.type === "function_decl"
    ) {
      // Verify this function overlaps with the declaration range
      if (
        current.startPosition.row <= decl.range.start.line &&
        current.endPosition.row >= decl.range.end.line
      ) {
        return current;
      }
    }
    current = current.parent;
  }
  return null;
}

/**
 * Check whether a function node contains any return_statement.
 *
 * Ranges are enough: nodes nest, so a return that starts inside the function
 * belongs to it or to a function inside it.
 */
function hasReturnStatement(funcNode: Node, returnStarts: readonly number[]): boolean {
  const first = firstIndexAtOrAfter(returnStarts, funcNode.startIndex);
  return first < returnStarts.length && returnStarts[first] < funcNode.endIndex;
}

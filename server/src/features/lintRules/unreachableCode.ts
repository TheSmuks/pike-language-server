/**
 * Unreachable code lint rule — detects statements after return/break/continue.
 *
 * Decision 0028: Fast tree-sitter lint layer. This rule walks each block
 * scope in the AST and flags statements that follow a return, break, or
 * continue statement. It runs synchronously on every parse (<1ms).
 *
 * Scope: only within the same block. Does NOT track:
 * - Unreachable code across if/else branches (requires data flow)
 * - Code after throw (Pike uses error() function, not a keyword)
 * - Complex dead paths (if-false branches, always-throwing functions)
 */

import { Tree } from "web-tree-sitter";
import type { ServerCode } from "../diagnosticCodes";
import { Diagnostic, DiagnosticSeverity, DiagnosticTag, Range } from "../diagnostics";

// ---------------------------------------------------------------------------
// Lint rule code (ADR 0052)
// ---------------------------------------------------------------------------

export const CODE_UNREACHABLE = "unreachable-code" satisfies ServerCode;

// ---------------------------------------------------------------------------
// Statement types that terminate control flow
// ---------------------------------------------------------------------------

const TERMINATOR_TYPES = new Set([
  "return_statement",
  "break_statement",
  "continue_statement",
]);

// Node types that are not executable code and should never be flagged.
const COMMENT_TYPES = new Set([
  "line_comment",
  "block_comment",
  "autodoc_comment",
]);

// Conditional-compilation branches are alternate source streams. A return in
// one arm cannot make the next arm unreachable in the configuration being
// analysed.
const PREPROCESSOR_BOUNDARY_TYPES = new Set([
  "preproc_if",
  "preproc_branch",
  "preproc_endif",
]);

// Directives that do not execute and do not switch source streams.
const PREPROCESSOR_INERT_TYPES = new Set([
  "preproc_define",
  "preproc_undef",
  "preproc_include",
  "preprocessor_directive",
]);

// A case or default label is its own control-flow entry point.
const CASE_ENTRY_TYPES = new Set(["case_clause", "default_clause"]);

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Detect unreachable code — statements after return/break/continue.
 *
 * Walks every block in the tree. When a terminator statement (return, break,
 * continue) is found, all subsequent sibling statements in the same block
 * are flagged as unreachable.
 *
 * Returns diagnostics with severity Warning.
 */
export function detectUnreachableCode(tree: Tree, uri: string): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  walkBlocks(tree.rootNode, diagnostics, uri);
  return diagnostics;
}

// ---------------------------------------------------------------------------
// Internal: tree walk
// ---------------------------------------------------------------------------

/**
 * Check every block in the tree, in document order.
 *
 * The native search returns only the blocks; visiting every node from JS
 * costs several WASM round trips each, and fewer than 1% of them are blocks.
 */
function walkBlocks(root: import("web-tree-sitter").Node, diagnostics: Diagnostic[], uri: string): void {
  for (const block of root.descendantsOfType("block")) checkBlock(block, diagnostics, uri);
}

/**
 * Check a single block for unreachable code.
 *
 * Scans named children in order. After a terminator (return/break/continue),
 * every statement is flagged until control can enter again: at a case label, or
 * where a preprocessor conditional switches to another source stream.
 */
function checkBlock(
  block: import("web-tree-sitter").Node,
  diagnostics: Diagnostic[],
  uri: string,
): void {
  const isSwitchBody = block.parent?.type === "switch_statement";
  let terminator: import("web-tree-sitter").Node | null = null;

  for (const child of namedChildren(block)) {
    if (COMMENT_TYPES.has(child.type)) continue;
    if (PREPROCESSOR_INERT_TYPES.has(child.type)) continue;
    if (PREPROCESSOR_BOUNDARY_TYPES.has(child.type) || CASE_ENTRY_TYPES.has(child.type)) {
      terminator = null;
      continue;
    }

    if (terminator) {
      // `return x; break;` is a common defensive pattern in a switch.
      if (isSwitchBody && child.type === "break_statement") continue;
      diagnostics.push(makeUnreachableDiagnostic(child, terminator, uri));
    } else if (TERMINATOR_TYPES.has(child.type)) {
      terminator = child;
    }
  }
}

/** Build an LSP Range spanning a tree-sitter node. */
function nodeRange(node: import("web-tree-sitter").Node): Range {
  return Range.create(
    { line: node.startPosition.row, character: node.startPosition.column },
    { line: node.endPosition.row, character: node.endPosition.column },
  );
}

/**
 * Build an "Unreachable code" diagnostic tagged Unnecessary so the editor
 * fades the dead statement grey (matching how modern language servers render
 * unreachable code), with related information pointing at the terminator
 * (return/break/continue) that makes the statement unreachable.
 */
function makeUnreachableDiagnostic(
  child: import("web-tree-sitter").Node,
  terminator: import("web-tree-sitter").Node,
  uri: string,
): Diagnostic {
  const diag = Diagnostic.create(
    nodeRange(child),
    "Unreachable code",
    DiagnosticSeverity.Warning,
    CODE_UNREACHABLE,
    "pike-lsp-lint",
  );
  diag.tags = [DiagnosticTag.Unnecessary];
  diag.relatedInformation = [{
    location: { uri, range: nodeRange(terminator) },
    message: `Any code below this ${terminatorLabel(terminator.type)} is never executed`,
  }];
  return diag;
}

/** Human-readable label for a control-flow terminator node type. */
function terminatorLabel(nodeType: string): string {
  switch (nodeType) {
    case "return_statement": return "return";
    case "break_statement": return "break";
    case "continue_statement": return "continue";
    default: return "statement";
  }
}

/** Get named children of a node (skip anonymous tokens like `{`, `}`). */
function namedChildren(node: import("web-tree-sitter").Node): import("web-tree-sitter").Node[] {
  const result: import("web-tree-sitter").Node[] = [];
  for (let i = 0; i < node.childCount; i++) {
    const child = node.child(i);
    if (child && child.isNamed) {
      result.push(child);
    }
  }
  return result;
}

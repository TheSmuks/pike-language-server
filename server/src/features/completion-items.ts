/**
 * Completion item construction and snippet helpers for Pike LSP.
 *
 * Extracted from completionTrigger.ts: functions that convert declarations
 * to LSP CompletionItems, generate snippet placeholders, and process
 * type signatures.
 *
 * Snippet helpers are in completion-snippets.ts and re-exported here.
 */

import { Tree, type Node } from "web-tree-sitter";
import {
  CompletionItem,
  CompletionItemKind,
  CompletionItemTag,
  InsertTextFormat,
} from "vscode-languageserver/node";
import {
  type SymbolTable,
  type Declaration,
  type DeclKind,
  getSymbolsInScope,
  PRIMITIVE_TYPES,
} from "./symbolTable";
import {
  extractParamsFromType,
  extractParamsFromDecl,
  extractConstructorParams,
  extractParamsFromPredefType,
  extractParamsFromStdlibSignature,
  cleanPredefSignature,
} from "./completion-snippets";

// Re-export snippet helpers for backward compatibility
export {
  extractParamsFromType,
  extractParamsFromDecl,
  extractConstructorParams,
  extractParamsFromPredefType,
  extractParamsFromStdlibSignature,
  cleanPredefSignature,
} from "./completion-snippets";

// ---------------------------------------------------------------------------
// Declaration → CompletionItem
// ---------------------------------------------------------------------------

const DECL_KIND_TO_COMPLETION_KIND: Record<DeclKind, CompletionItemKind> = {
  function: CompletionItemKind.Function,
  method: CompletionItemKind.Method,
  class: CompletionItemKind.Class,
  variable: CompletionItemKind.Variable,
  constant: CompletionItemKind.Constant,
  enum: CompletionItemKind.Enum,
  enum_member: CompletionItemKind.EnumMember,
  typedef: CompletionItemKind.TypeParameter,
  parameter: CompletionItemKind.Variable,
  macro_parameter: CompletionItemKind.Variable,
  inherit: CompletionItemKind.Class,
  import: CompletionItemKind.Module,
  include: CompletionItemKind.File,
  macro: CompletionItemKind.Constant,
};


export function declToCompletionItem(decl: Declaration, priority: number, table?: SymbolTable): CompletionItem {
  const isFunction = decl.kind === "function" || decl.kind === "method";
  const item: CompletionItem = {
    label: decl.name,
    kind: DECL_KIND_TO_COMPLETION_KIND[decl.kind] ?? CompletionItemKind.Text,
    sortText: padSortKey(priority) + decl.name,
    // filterText ensures the client matches against the plain identifier,
    // even if the label were to change (e.g., adding signature suffix).
    filterText: decl.name,
    // Add detail for function/method/variable declarations when available.
    // Type information helps the user pick the right completion without
    // needing to resolve or hover.
    detail: decl.declaredType ?? undefined,
    ...(decl.deprecated ? { tags: [CompletionItemTag.Deprecated] } : {}),
  };

  // Function-like macros (`#define SQ(x) ...`) read as functions, not constants.
  if (decl.kind === "macro" && decl.functionLike) {
    item.kind = CompletionItemKind.Function;
  }

  // For functions/methods, add snippet support with parameter placeholders.
  // The snippet looks like: functionName(${1:param1}, ${2:param2})
  if (isFunction && decl.declaredType) {
    const params = extractParamsFromType(decl.declaredType);
    if (params !== null) {
      item.insertTextFormat = InsertTextFormat.Snippet;
      item.insertText = decl.name + "(" + params + ")";
    }
  }

  // For classes, generate a constructor snippet from the create() method's
  // parameters. This gives the user tab-to-fill when constructing: ClassName(${1:arg1}).
  if (decl.kind === "class" && table) {
    const createParams = extractConstructorParams(decl, table);
    if (createParams !== null) {
      item.insertTextFormat = InsertTextFormat.Snippet;
      item.insertText = decl.name + "(" + createParams + ")";
    }
  }

  // Commit characters: typing these after selecting a completion item
  // commits the item and inserts the character, triggering the next
  // action (dot-access completion or function-call parens).
  const commitChars = computeCommitCharacters(decl, isFunction);
  if (commitChars.length > 0) {
    item.commitCharacters = commitChars;
  }

  return item;
}

/**
 * Determine commit characters for a completion item.
 *
 * - Functions/methods: no commit characters — the snippet already includes
 *   the opening paren, so adding '(' as a commit char would double it.
 * - Classes: "." triggers dot completion. "(" is NOT included because
 *   constructor snippets already include it.
 * - Variables/parameters/inherit with a non-primitive type: "." triggers
 *   dot completion on the instance.
 */
function computeCommitCharacters(decl: Declaration, isFunction: boolean): string[] {
  if (isFunction) {
    // The snippet insertText already includes '(' — adding it as a commit
    // character causes double parens: name(${1:arg})( instead of name(arg).
    return [];
  }

  if (decl.kind === "class") {
    // Classes can be dot-accessed for static members.
    // '(' omitted for the same reason as functions (constructor snippet).
    return ["."];
  }

  // Variables, parameters, and inherit aliases with a known class type
  // get dot-commit so the user can chain into member access.
  const hasClassType = decl.kind === "variable"
    || decl.kind === "parameter"
    || decl.kind === "inherit";

  if (hasClassType && hasNonPrimitiveType(decl)) {
    return ["."];
  }

  return [];
}

/**
 * Check if a declaration has a declared or assigned type that is a class
 * (non-primitive) type. Primitive types like "string", "int", "mixed" etc.
 * never have members, so dot-access would not be useful.
 */
function hasNonPrimitiveType(decl: Declaration): boolean {
  const typeStr = decl.declaredType ?? decl.assignedType;
  if (!typeStr) return false;
  // The type string may contain qualifiers or whitespace — trim before
  // checking against the primitive set.
  return !PRIMITIVE_TYPES.has(typeStr.trim());
}

export function padSortKey(n: number): string {
  return String(n).padStart(4, "0");
}

// ---------------------------------------------------------------------------
// Declaration lookup
// ---------------------------------------------------------------------------

/**
 * Find the declaration for a name at a given position.
 * Walks scope chain to find the innermost declaration matching the name.
 */
export function findDeclarationForName(
  table: SymbolTable,
  name: string,
  line: number,
  character: number,
): Declaration | null {
  // Look for a reference at this position matching the name
  for (const ref of table.references) {
    if (ref.name === name && ref.resolvesTo !== null) {
      const decl = table.declById.get(ref.resolvesTo);
      if (decl) return decl;
    }
  }

  // Look for a declaration with this name in scope
  const symbols = getSymbolsInScope(table, line, character);
  return symbols.find(d => d.name === name) ?? null;
}

// ---------------------------------------------------------------------------
// Identifier prefix range detection for textEdit
// ---------------------------------------------------------------------------

/**
 * Find the range of the identifier prefix the user has typed.
 * Used to generate textEdit ranges for completion items.
 *
 * Walks the tree-sitter node at the cursor position. If the cursor is
 * inside an identifier node, returns the range from the identifier start
 * to the cursor. For dot/arrow/scope access, returns only the trailing
 * identifier part (after the dot/arrow/scope).
 *
 * Returns null if no identifier prefix is found (e.g., completion
 * triggered right after a dot with nothing typed yet).
 *
 * @param tree Parse tree
 * @param line Cursor line (0-based)
 * @param character Cursor character (0-based UTF-16, same units as tree-sitter columns)
 */
export function findIdentifierPrefixRange(
  tree: Tree,
  line: number,
  character: number,
): { start: { line: number; character: number }; end: { line: number; character: number } } | null {
  const root = tree.rootNode;
  if (!root) return null;
  const pos = { row: line, column: character };

  // Try to find a node at this position. Use namedDescendantForPosition
  // to skip anonymous nodes (punctuation, whitespace).
  let node = root.namedDescendantForPosition(pos);
  if (!node) return null;

  // If the cursor is at the end of an identifier, use its range.
  // If the cursor is inside an identifier, use from start to cursor.
  if (node.type === "identifier" &&
      node.startPosition.row === line &&
      node.startPosition.column <= character) {
    return {
      start: {
        line: node.startPosition.row,
        character: node.startPosition.column,
      },
      end: { line, character },
    };
  }

  // For error nodes (common during typing), look for an identifier child.
  if (node.type === "ERROR") {
    return prefixRangeInErrorNode(node, line, character);
  }

  // No identifier prefix found — completion was triggered at a structural
  // boundary (e.g., right after a dot with nothing typed yet).
  return null;
}

/**
 * The typed prefix inside an ERROR node, or null.
 *
 * The identifier must be the one the cursor is in or at the end of, ON the
 * cursor's line. The old test — `endPosition.row >= line` with a column
 * compared across lines — accepted an identifier from a LATER line: while a
 * statement was unfinished the ERROR node swallowed the next line too, and the
 * `return` on it became the "prefix". Every completion item then carried a
 * backwards two-line range, and accepting one deleted the line break and the
 * start of the following line.
 */
function prefixRangeInErrorNode(
  node: Node,
  line: number,
  character: number,
): { start: { line: number; character: number }; end: { line: number; character: number } } | null {
  for (let i = 0; i < node.childCount; i++) {
    const child = node.child(i);
    if (!child || child.type !== "identifier") continue;
    if (child.startPosition.row !== line || child.endPosition.row !== line) continue;
    if (child.startPosition.column > character) continue;
    if (child.endPosition.column < character) continue;
    return {
      start: {
        line: child.startPosition.row,
        character: child.startPosition.column,
      },
      end: { line, character },
    };
  }
  return null;
}

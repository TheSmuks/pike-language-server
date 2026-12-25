/**
 * Parse diagnostics — converts tree-sitter ERROR nodes to LSP Diagnostics.
 *
 * Uses canonical LSP types from vscode-languageserver (decision 0018).
 */

import {
  Diagnostic,
  DiagnosticSeverity,
  DiagnosticTag,
  Range,
  Position,
} from 'vscode-languageserver/node';
import { Tree, Node, Point } from 'web-tree-sitter';
import { uncompiledRegions } from './uncompiledRegions';

export { Diagnostic, DiagnosticSeverity, DiagnosticTag, Range, Position };

// LSP characters and tree-sitter columns are both UTF-16 code units.
function toPosition(point: Point): Position {
  return Position.create(point.row, point.column);
}

/**
 * The outermost ERROR nodes under `node`, in document order.
 *
 * tree-sitter marks every subtree that contains an error, so the search enters
 * only those: a clean file costs one check instead of a walk over every node,
 * on every keystroke.
 */
function findErrorNodes(node: Node): Node[] {
  if (!node.hasError) return [];
  // Don't recurse into ERROR nodes — the children are recovery artifacts.
  if (node.isError) return [node];
  return node.children.flatMap(findErrorNodes);
}

/**
 * Narrow the range to the specific problematic token.
 *
 * Tree-sitter ERROR nodes span the entire recovery region, which can
 * cover multiple lines if the parser resynchronizes. This function
 * narrows the range to the first "meaningful" token within the ERROR node.
 *
 * - Single child: use the child's range (the unexpected token).
 * - Multiple children: use the first child that isn't whitespace/newline.
 */
function narrowErrorRange(node: Node): Range {
  const childCount = node.childCount;

  // Single child: use just that child's range.
  if (childCount === 1) {
    const child = node.child(0);
    if (!child) return Range.create(toPosition(node.startPosition), toPosition(node.endPosition));
    return Range.create(toPosition(child.startPosition), toPosition(child.endPosition));
  }

  // Multiple children: find the first non-padding token.
  for (let i = 0; i < childCount; i++) {
    const child = node.child(i);
    if (!child) continue;
    const type = child.type;
    // Skip whitespace-only and padding nodes.
    if (type === 'ERROR') continue; // Don't nest.
    if (type === 'missing') continue;
    if (child.text.trim().length > 0) {
      return Range.create(toPosition(child.startPosition), toPosition(child.endPosition));
    }
  }

  // Fallback: look at the first token that has content.
  for (let i = 0; i < childCount; i++) {
    const child = node.child(i);
    if (!child) continue;
    if (child.type !== 'ERROR' && child.type !== 'missing') {
      return Range.create(toPosition(child.startPosition), toPosition(child.endPosition));
    }
  }

  // Absolute fallback: just the first byte of the ERROR node.
  return Range.create(
    toPosition(node.startPosition),
    Position.create(node.startPosition.row, node.startPosition.column + 1),
  );
}

/**
 * Check parent context for common structural errors (missing braces).
 */
function describeErrorFromContext(node: Node): string | undefined {
  const parent = node.parent;
  if (!parent) return;

  const parentType = parent.type;
  if (parentType === 'class_declaration' || parentType === 'class_body') {
    const classKeyword = parent.childForFieldName('class');
    if (classKeyword && classKeyword.endPosition.row === node.startPosition.row) {
      return `Expected '{' after class declaration`;
    }
  }
  if (parentType === 'block') {
    return `Expected '}' to close block`;
  }
  if (parentType === 'function_definition' || parentType === 'function_declaration') {
    const nameNode = parent.childForFieldName('name');
    if (nameNode && nameNode.endPosition.row === node.startPosition.row) {
      return `Expected '{' after function declaration`;
    }
  }
}

/**
 * Generate a descriptive error message based on the ERROR node's context.
 *
 * Examines the ERROR node's children and parent to infer what went wrong.
 * Falls back to a generic message for unrecognized patterns.
 */
function describeError(node: Node, unexpected: string): string {
  const ctxMsg = describeErrorFromContext(node);
  if (ctxMsg) return ctxMsg;

  // Specific token-based messages.
  switch (unexpected) {
    case ')':
      const hasOpenParen = node.children.some((c) => c.type === '(' || c.type === 'expression_list');
      return hasOpenParen ? `Parse error: unexpected ')'` : `Unexpected ')', no matching open parenthesis`;
    case '}': return `Parse error: unexpected '}'`;
    case ';':
      return node.childCount > 0 && node.children[0].type === ';'
        ? `Unexpected ';', expected expression or declaration`
        : `Parse error: unexpected ';'`;
    case '(': return `Unexpected '(', expected expression`;
    case ']': return `Unexpected ']', expected expression`;
    default:  return `Parse error: unexpected '${unexpected}'`;
  }
}

/**
 * When recovery fails outright the root itself is an ERROR spanning the file.
 * Its children are then the file's own declarations, not recovery artifacts,
 * and reporting the root put the squiggle on line 1 (usually a comment). Use
 * the nested errors, which sit where the parser actually gave up.
 */
function findReportableErrors(root: Node): Node[] {
  if (!root.isError) return findErrorNodes(root);
  const nested = root.children.flatMap(findErrorNodes);
  return nested.length > 0 ? nested : [root];
}

export function getParseDiagnostics(tree: Tree): Diagnostic[] {
  const errorNodes = findReportableErrors(tree.rootNode);
  if (errorNodes.length === 0) return [];

  const uncompiled = uncompiledRegions(tree.rootNode);
  return errorNodes.flatMap((node) => {
    const diagnostic = parseDiagnostic(tree, node);
    const row = diagnostic.range.start.line;
    const region = uncompiled.find((r) => row > r.startRow && row < r.endRow);
    if (!region) return [diagnostic];
    if (region.macro === null) return []; // `#if 0`
    diagnostic.severity = DiagnosticSeverity.Warning;
    diagnostic.message += ` (compiled only when ${region.macro} is defined)`;
    return [diagnostic];
  });
}

/** The first token of `node` as the file spells it; node types mean nothing to a user. */
function tokenText(node: Node): string {
  let leaf = node;
  while (leaf.firstChild) leaf = leaf.firstChild;
  const firstLine = leaf.text.split("\n", 1)[0].trim();
  return firstLine || node.type;
}

/** The parser finds the mistakes Pike has codes for, and says them in its own words. */
function parseErrorCode(message: string): string {
  if (message.startsWith("Expected '")) return 'missing-token';
  return message === 'Unexpected end of file' ? 'unexpected-end-of-file' : 'syntax-error';
}

function parseDiagnostic(tree: Tree, node: Node): Diagnostic {
  const child = node.lastChild;
  const unexpected = child ? tokenText(child) : undefined;
  let message: string;
  if (unexpected) {
    message = describeError(node, unexpected);
  } else {
    // Check if we're at EOF.
    const next = node.nextSibling;
    if (!next && node.endPosition.row === tree.rootNode.endPosition.row) {
      message = 'Unexpected end of file';
    } else {
      message = 'Parse error: unexpected token';
    }
  }
  return Diagnostic.create(
    narrowErrorRange(node),
    message,
    DiagnosticSeverity.Error,
    parseErrorCode(message),
    'pike-lsp',
  );
}

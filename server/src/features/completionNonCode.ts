import { Node } from "web-tree-sitter";

const NON_CODE: ReadonlySet<string> = new Set(["string_literal", "line_comment", "block_comment", "autodoc_comment"]);

/**
 * Completion must not replace prose in comments or string literal contents.
 * They have no nodes inside, so what is around the node is not looked at: the
 * parser finds each parent from the root, and 600 open brackets took 1.2 s.
 */
export function isNonCodePosition(node: Node): boolean {
  return NON_CODE.has(node.type);
}

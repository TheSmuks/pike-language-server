import type { Node } from "web-tree-sitter";

/** A node with its type, read once: every `node.type` is a WASM round trip. */
export interface TypedNode {
  node: Node;
  type: string;
}

/**
 * The nodes of the given types under `root`, in document order and parents
 * before children.
 *
 * One walk inside WASM. Stepping a cursor from JS instead costs several round
 * trips per node, and a 14,000-line file has 250,000 nodes of which about a
 * tenth matter to the symbol table.
 */
export function typedDescendants(root: Node, types: Iterable<string>): TypedNode[] {
  const names = root.tree.language.types;
  return root
    .descendantsOfType([...types])
    .map((node) => ({ node, type: names[node.typeId] ?? "" }));
}

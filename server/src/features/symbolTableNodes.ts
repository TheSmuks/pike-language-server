import type { Tree } from "web-tree-sitter";
import { DISPATCHED_DECL_TYPES } from "./declarationCollector";
import { REFERENCE_NODE_TYPES } from "./referenceCollector";
import { typedDescendants, type TypedNode } from "./typedDescendants";

/** Both passes of a build read one list, so the tree is walked once. */
const SYMBOL_TABLE_NODE_TYPES = new Set([...DISPATCHED_DECL_TYPES, ...REFERENCE_NODE_TYPES]);

/** Every node a symbol table is built from, inherit/import/include among them. */
export function listSymbolTableNodes(tree: Tree): TypedNode[] {
  return typedDescendants(tree.rootNode, SYMBOL_TABLE_NODE_TYPES);
}

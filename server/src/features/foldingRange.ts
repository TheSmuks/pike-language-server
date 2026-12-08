/**
 * Folding range production from tree-sitter parse tree (US-016).
 *
 * Walks the tree-sitter AST to find foldable ranges:
 * - class_body
 * - block (function bodies, if/for/foreach/while blocks)
 * - switch case groups (case/default clauses + their body statements)
 * - Comment groups (consecutive line_comment nodes)
 * - AutoDoc groups (consecutive //! comment nodes)
 */

import { Query, type Language, type Node, type Tree } from "web-tree-sitter";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface FoldingRange {
  startLine: number;
  endLine: number;
  startCharacter?: number;
  endCharacter?: number;
  kind?: string;
}

// ---------------------------------------------------------------------------
// Node types that produce foldable ranges
// ---------------------------------------------------------------------------

/** Label nodes that start a new case group inside a switch body. */
const CASE_LABEL_TYPES = new Set(["case_clause", "default_clause"]);

// ---------------------------------------------------------------------------
// Foldable range production
// ---------------------------------------------------------------------------

/**
 * Produce folding ranges from a tree-sitter parse tree.
 *
 * class_body and block nodes fold, as do switch case groups and runs of
 * consecutive comments at any depth (Pike AutoDoc lives mostly on class
 * members).
 *
 * A native tree-sitter query finds the ~1% of nodes that matter. Walking
 * the tree from JS marshals every node across the WASM boundary: the old
 * Node walk took ~150 ms per request on an 8k-line file.
 * Ranges come back in document order, not grouped by kind.
 */
export function produceFoldingRanges(tree: Tree): FoldingRange[] {
  const ranges: FoldingRange[] = [];
  let group: { first: Node; last: Node } | null = null;
  const flushComments = (): void => {
    if (!group) return;
    const startLine = group.first.startPosition.row;
    const endLine = group.last.endPosition.row;
    if (endLine > startLine) ranges.push({ startLine, endLine, kind: "comment" });
    group = null;
  };

  for (const { name, node } of foldQuery(tree.language).captures(tree.rootNode)) {
    if (name === "comment") {
      // A run is consecutive siblings of the same comment kind: `//!` AutoDoc
      // and `//` comments group separately.
      if (group && group.last.type === node.type && group.last.nextSibling?.id === node.id) {
        group.last = node;
      } else {
        flushComments();
        group = { first: node, last: node };
      }
    } else if (name === "fold") {
      const startLine = node.startPosition.row;
      const endLine = node.endPosition.row;
      if (endLine > startLine) ranges.push({ startLine, endLine, kind: "region" });
    } else {
      collectCaseGroups(node, ranges);
    }
  }
  flushComments();
  return ranges;
}

let cachedQuery: { language: Language; query: Query } | null = null;
function foldQuery(language: Language): Query {
  if (cachedQuery?.language !== language) {
    cachedQuery = {
      language,
      query: new Query(language, `
        [(class_body) (block)] @fold
        (switch_statement body: (block) @switch)
        [(line_comment) (autodoc_comment)] @comment`),
    };
  }
  return cachedQuery.query;
}

/**
 * Group the children of a switch body block into foldable case groups.
 *
 * In tree-sitter-pike, case_clause and default_clause are flat siblings of
 * the statements inside the switch's block — they are not containers. Each
 * group starts at a label and extends to just before the next label (or the
 * closing brace). Consecutive labels (fall-through: "case 2: case 3: body")
 * merge into one group starting at the first label. A group folds if it
 * spans more than one line.
 */
function collectCaseGroups(block: Node, ranges: FoldingRange[]): void {
  const children = block.children;
  let groupStart: { idx: number; line: number } | null = null;

  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (CASE_LABEL_TYPES.has(child.type)) {
      if (groupStart !== null) {
        // A label directly after a label is fall-through: extend the group.
        if (groupStart.idx === i - 1) continue;
        emitCaseGroup(children, groupStart, i - 1, ranges);
      }
      groupStart = { idx: i, line: child.startPosition.row };
    }
  }

  // The final group extends to the last child before the closing `}`.
  if (groupStart !== null) {
    const lastIdx = children.length - 1;
    const endIdx = children[lastIdx].type === "}" ? lastIdx - 1 : lastIdx;
    emitCaseGroup(children, groupStart, endIdx, ranges);
  }
}

function emitCaseGroup(
  children: Node[],
  start: { idx: number; line: number },
  endIdx: number,
  ranges: FoldingRange[],
): void {
  // The group must include at least one statement after the label.
  if (endIdx <= start.idx) return;
  const endLine = children[endIdx].endPosition.row;
  if (endLine > start.line) ranges.push({ startLine: start.line, endLine, kind: "region" });
}

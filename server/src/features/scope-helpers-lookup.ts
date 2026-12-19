/**
 * Scope lookup helpers — binary search and position-based lookup.
 *
 * Extracted from scope-helpers.ts to keep each file under 500 lines.
 * Contains the O(log S) binary search for findScopeForNode and helpers.
 */
import type { Node } from 'web-tree-sitter';
import type { BuildState, Range, Scope } from './symbolTable';

/** Compute a rough size metric for a range (used to pick innermost scope). */
export function rangeSize(range: Range): number {
  return (range.end.line - range.start.line) * 10000 +
         (range.end.character - range.start.character);
}

/**
 * Compare a position (line, char) to a range start (line, char).
 * Returns negative if pos < rangeStart, 0 if equal, positive if pos > rangeStart.
 */
function comparePositionToRangeStart(
  posLine: number, posChar: number,
  rangeLine: number, rangeChar: number,
): number {
  const lineDiff = posLine - rangeLine;
  if (lineDiff !== 0) return lineDiff;
  return posChar - rangeChar;
}

/**
 * Check whether a scope's end position is at or after the given position.
 */
function scopeEndsAfterOrAt(scope: Scope, endRow: number, endChar: number): boolean {
  return (
    scope.range.end.line > endRow ||
    (scope.range.end.line === endRow && scope.range.end.character >= endChar)
  );
}

/**
 * Find the index of the last scope whose start is ≤ the node's start position.
 * Uses binary search on sorted scopes (sorted by start position).
 */
function binarySearchLastCandidate(
  sorted: Scope[],
  nodeStartRow: number,
  nodeStartChar: number,
): number {
  let lo = 0;
  let hi = sorted.length - 1;
  let lastCandidateIdx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const scope = sorted[mid]!;
    const cmp = comparePositionToRangeStart(
      nodeStartRow, nodeStartChar,
      scope.range.start.line, scope.range.start.character,
    );
    if (cmp >= 0) {
      lastCandidateIdx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return lastCandidateIdx;
}

/**
 * The innermost scope containing a position range, starting from the last
 * scope that starts at or before it.
 *
 * Scopes nest like the syntax tree does, so every scope that contains the
 * range is either that candidate or one of its ancestors. Climbing `parentId`
 * visits only those; scanning every earlier scope, as this once did, made the
 * reference pass O(references × scopes).
 */
function climbToContainingScope(
  candidate: Scope,
  state: BuildState,
  nodeEndRow: number,
  nodeEndChar: number,
): number | null {
  let scope: Scope | undefined = candidate;
  // Bounded: each iteration moves to the parent in a finite scope tree.
  while (scope) {
    if (scopeEndsAfterOrAt(scope, nodeEndRow, nodeEndChar)) return scope.id;
    if (scope.parentId === null) return null;
    scope = state.scopeMap.get(scope.parentId);
  }
  return null;
}

/**
 * Find the innermost scope that contains a given node.
 *
 * Binary search over `sortedScopes` finds the last scope that starts at or
 * before the node, then the climb visits its ancestors: O(log S + depth).
 */
export function findScopeForNode(node: Node, state: BuildState): number | null {
  const sorted = state.sortedScopes;
  const start = node.startPosition;
  const candidateIndex = binarySearchLastCandidate(sorted, start.row, start.column);
  if (candidateIndex === -1) return null;
  const end = node.endPosition;
  return climbToContainingScope(sorted[candidateIndex]!, state, end.row, end.column);
}

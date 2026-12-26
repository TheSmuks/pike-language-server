/** A part of server/src/features/completion.ts at e95e981: 5 s below 40,000 open brackets. */

interface Node { type: string; childCount: number; child(index: number): Node | null; endPosition: { row: number } }

export function findInheritInsertLine(root: Node): number {
  let lastInheritLine = -1;
  for (let i = 0; i < root.childCount; i++) {
    const child = root.child(i);
    if (child?.type === "declaration") lastInheritLine = child.endPosition.row;
  }
  return lastInheritLine + 1;
}

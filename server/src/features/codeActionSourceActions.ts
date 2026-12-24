/**
 * Code action source actions — organize imports and combining edits.
 *
 * Extracted from codeAction.ts to keep it under 500 lines.
 */

import type { TextEdit } from "vscode-languageserver/node";

// ---------------------------------------------------------------------------
// Source action: organize imports
// ---------------------------------------------------------------------------

/**
 * Organize imports: sort alphabetically and remove duplicates.
 * Returns TextEdits or empty array if no changes needed.
 */
export function organizeImports(text: string): TextEdit[] {
  const lines = text.split("\n");
  const importLines: { line: number; text: string }[] = [];
  let firstImport = -1;
  let lastImport = -1;

  // Collect all import lines and their positions
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed.startsWith("import ")) {
      if (firstImport === -1) firstImport = i;
      lastImport = i;
      importLines.push({ line: i, text: trimmed });
    }
    // Stop at first non-directive, non-comment, non-blank after imports start
    if (firstImport !== -1 && i > lastImport &&
        trimmed !== "" && !trimmed.startsWith("//") && !trimmed.startsWith("/*") &&
        !trimmed.startsWith("import ") && !trimmed.startsWith("inherit ") &&
        !trimmed.startsWith("#pike")) {
      break;
    }
  }

  if (importLines.length <= 1) return [];

  // Sort and deduplicate
  const sorted = [...new Set(importLines.map(i => i.text))].sort();

  // Check if already sorted and deduplicated
  const original = importLines.map(i => i.text);
  if (original.length === sorted.length && original.every((v, i) => v === sorted[i])) {
    return [];
  }

  return rewriteImportLines(lines, importLines, sorted);
}

/**
 * Write the sorted imports back onto the import lines themselves.
 *
 * Replacing the whole span from the first import to the last is what destroyed
 * everything between them: an `inherit` clause, a comment, a blank line. Those
 * lines are not imports and this action has no business touching them — losing
 * an inherit stops the file compiling. Each import line is rewritten in place,
 * and any line left over after deduplication is removed on its own.
 */
function rewriteImportLines(
  lines: string[],
  importLines: { line: number; text: string }[],
  sorted: string[],
): TextEdit[] {
  const edits: TextEdit[] = [];
  for (let i = 0; i < importLines.length; i++) {
    const { line } = importLines[i];
    if (i < sorted.length) {
      const indent = lines[line].slice(0, lines[line].length - lines[line].trimStart().length);
      edits.push({
        range: { start: { line, character: 0 }, end: { line, character: lines[line].length } },
        newText: indent + sorted[i],
      });
      continue;
    }
    // A duplicate: the line goes away entirely, newline included.
    edits.push(
      line + 1 < lines.length
        ? { range: { start: { line, character: 0 }, end: { line: line + 1, character: 0 } }, newText: "" }
        : {
            range: {
              start: { line: line - 1, character: lines[line - 1]?.length ?? 0 },
              end: { line, character: lines[line].length },
            },
            newText: "",
          },
    );
  }
  return edits;
}

/** Does `a` start before `b` ends and end after `b` starts? */
function overlaps(a: TextEdit, b: TextEdit): boolean {
  const before = (p: TextEdit["range"]["start"], q: TextEdit["range"]["start"]) =>
    p.line < q.line || (p.line === q.line && p.character <= q.character);
  return before(a.range.start, b.range.end) && before(b.range.start, a.range.end);
}

/**
 * Keep the first of any group of overlapping edits, and drop exact duplicates.
 *
 * Order-independent: edits are considered in document order so the surviving
 * set does not depend on which diagnostic happened to be produced first.
 */
export function withoutOverlaps(edits: TextEdit[]): TextEdit[] {
  const ordered = [...edits].sort(
    (a, b) => a.range.start.line - b.range.start.line ||
      a.range.start.character - b.range.start.character,
  );
  const kept: TextEdit[] = [];
  for (const edit of ordered) {
    if (kept.some(k => overlaps(k, edit))) continue;
    kept.push(edit);
  }
  return kept;
}

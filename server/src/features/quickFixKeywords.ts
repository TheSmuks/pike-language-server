/** Quick fix for the modifiers Pike 8 renamed: `static` and `nomask`. */

import type { Diagnostic } from "vscode-languageserver/node";
import { messageText } from "./codeActionUnusedVariable";
import type { QuickFixCandidate, QuickFixContext } from "./quickFixTypes";

const DEPRECATED_RE = /^Keyword (\w+) is deprecated in favour of '(\w+)'\./;

/** Replaces the keyword everywhere on the line: Pike does not say which one it means. */
export function deprecatedKeywordCandidates(diag: Diagnostic, ctx: QuickFixContext): QuickFixCandidate[] {
  const match = DEPRECATED_RE.exec(messageText(diag));
  if (!match) return [];
  const [, keyword, replacement] = match;
  const row = diag.range.start.line;
  const edits = ctx.tree.rootNode
    .descendantsOfType("modifier", { row, column: 0 }, { row: row + 1, column: 0 })
    .filter(node => node.startPosition.row === row && node.text === keyword)
    .map(node => ({
      range: {
        start: { line: row, character: node.startPosition.column },
        end: { line: row, character: node.endPosition.column },
      },
      newText: replacement,
    }));
  return edits.length > 0 ? [{ title: `Replace ${keyword} with ${replacement}`, edits }] : [];
}

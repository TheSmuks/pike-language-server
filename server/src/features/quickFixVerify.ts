/**
 * Asking Pike whether a quick fix works, before it is offered.
 *
 * A fix is a guess: the nearest spelling, a module that has the name, a value
 * for a missing argument. The compiler that raised the message is running, so
 * the guess is compiled as it would be applied and the two results compared.
 *
 * This runs no more code than opening the file does. Pike refuses to evaluate
 * a function with side effects in a constant, an enum or a case label
 * ("Constant definition is not constant"). The exception is `static_assert`,
 * and codeAction.ts makes no guesses in a file that has one. With trust off
 * there is no compiler and no fix.
 */

import { TextDocument } from "vscode-languageserver-textdocument";
import type { TextEdit } from "vscode-languageserver/node";
import type { DiagnoseResult, PikeDiagnostic } from "./pikeWorkerTypes";
import { pikeMessageText } from "./diagnosticFindings";

/** Compile a text as if it were the document. */
export type Compile = (source: string) => Promise<DiagnoseResult>;

/**
 * Does applying `edits` remove a diagnostic with one of these messages without
 * adding an error?
 */
export async function removesDiagnostic(
  compile: Compile, document: TextDocument, edits: TextEdit[], messages: string[],
): Promise<boolean> {
  const fixedText = TextDocument.applyEdits(document, edits);
  const before = await compile(document.getText());
  const after = await compile(fixedText);
  if (before.timedOut || after.timedOut) return false;

  const countBefore = countMessages(before.diagnostics);
  const countAfter = countMessages(after.diagnostics);
  // The published message may go on with what followed from it (relatedAsText).
  const said = [...countBefore.keys()].filter(text => messages.some(m => m === text || m.startsWith(`${text}\n`)));
  const removed = said.some(m => (countAfter.get(m) ?? 0) < (countBefore.get(m) ?? 0));
  if (!removed) return false;

  const linesAdded = fixedText.split("\n").length - document.lineCount;
  const lastLine = lastLineReported(before, linesAdded);
  return !after.diagnostics.some(d =>
    d.severity === "error" && d.line <= lastLine &&
    (countAfter.get(pikeMessageText(d)) ?? 0) > (countBefore.get(pikeMessageText(d)) ?? 0));
}

/**
 * The last line the first compile can speak for. Pike stops reporting after 21
 * errors; what it says about later lines once one is fixed was there before.
 */
function lastLineReported(before: DiagnoseResult, linesAdded: number): number {
  if (!before.truncated) return Number.MAX_SAFE_INTEGER;
  return linesAdded + before.diagnostics.reduce((last, d) => Math.max(last, d.line), 0);
}

function countMessages(diagnostics: PikeDiagnostic[]): Map<string, number> {
  // Bounded by the diagnostics of one compile.
  const counts = new Map<string, number>();
  for (const diagnostic of diagnostics) {
    const text = pikeMessageText(diagnostic);
    counts.set(text, (counts.get(text) ?? 0) + 1);
  }
  return counts;
}

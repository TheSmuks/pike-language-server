/**
 * Regression: the "Remove unused variable" quick fix must not delete code that
 * is still used.
 *
 * The producer computed its edit from `diag.range.start.line` and deleted
 * `line .. line+1` unconditionally — the whole physical line. For
 * `int a = 1, b = 2;` with only `a` unused that deletes `b` as well, and for a
 * one-line function body it deletes the entire function. Both results are
 * rejected by the Pike compiler, so a fix the user accepted to clean up a
 * warning left them with source that does not build.
 *
 * Every expectation here is checked by compiling the fixed text with the real
 * pike binary: an offered quick fix must never produce code that stops
 * compiling.
 */

import { describe, test, expect, beforeAll } from "bun:test";
import { TextDocument } from "vscode-languageserver-textdocument";
import type { Diagnostic } from "vscode-languageserver/node";
import { removeUnusedVariableEdits } from "../../server/src/features/codeActionUnusedVariable";
import { compileAll, type PikeMessage } from "../helpers/liveQuickFixes";
import { pikeAvailable } from "../helpers/pikeAvailable";

/** The diagnostic for a message pike printed. It names a line, not a column. */
function diagnosticFor({ line, message }: PikeMessage): Diagnostic {
  const at = { line: line - 1, character: 0 };
  return { range: { start: at, end: at }, message, source: "pike", severity: 2 };
}

describe.skipIf(!pikeAvailable)("remove unused variable never breaks the file", () => {
  const cases: Array<{ name: string; src: string; unused: string; mustKeep: string[] }> = [
    {
      name: "a multi-declarator statement keeps the used declarators",
      src: `int main() {\n  int a, b = 2;\n  return b;\n}\n`,
      unused: "a",
      mustKeep: ["b = 2", "return b"],
    },
    {
      name: "the unused declarator in the middle is the only one removed",
      src: `int main() {\n  int a = 1, b, c = 3;\n  return a + c;\n}\n`,
      unused: "b",
      mustKeep: ["a = 1", "c = 3"],
    },
    {
      name: "the last declarator is removed without eating the others",
      src: `int main() {\n  int a = 1, b;\n  return a;\n}\n`,
      unused: "b",
      mustKeep: ["a = 1", "return a"],
    },
    {
      name: "a one-line function keeps the function",
      src: `int helper() { int unused; return 7; }\nint main() { return helper(); }\n`,
      unused: "unused",
      mustKeep: ["int helper()", "return 7", "helper()"],
    },
    {
      name: "a lone declaration on its own line is removed entirely",
      src: `int main() {\n  int solo;\n  return 0;\n}\n`,
      unused: "solo",
      mustKeep: ["int main()", "return 0"],
    },
  ];

  let fixes: { before: PikeMessage[]; fixed: string; after: PikeMessage[] }[] = [];

  beforeAll(async () => {
    const before = await compileAll(cases.map(c => c.src));
    const fixed = cases.map((c, i) => TextDocument.applyEdits(
      TextDocument.create("file:///unused.pike", "pike", 1, c.src),
      before[i].flatMap(message => removeUnusedVariableEdits(diagnosticFor(message), c.src))));
    const after = await compileAll(fixed);
    fixes = cases.map((_, i) => ({ before: before[i], fixed: fixed[i], after: after[i] }));
  });

  cases.forEach((c, i) => {
    test(c.name, () => {
      const { before, fixed, after } = fixes[i];
      // One warning, about the variable this case is for.
      expect(before.map(m => m.severity)).toEqual(["warning"]);
      expect(before[0].message).toContain(` ${c.unused}.`);
      for (const keep of c.mustKeep) expect(fixed).toContain(keep);
      expect(after, `pike on the fixed text\n${fixed}`).toEqual([]);
    });
  });
});

/**
 * The per-file diagnostics cap keeps the most severe problems.
 *
 * Compiler errors are merged last, after parse errors and lint, so a cap that
 * cut by position hid real errors behind lint. Hints are faded names and not
 * entries in the Problems list: they must not use up the cap.
 */
import { describe, expect, test } from "bun:test";
import { type Diagnostic, DiagnosticSeverity } from "vscode-languageserver/node";
import { capDiagnostics, mergeDiagnostics } from "../../server/src/features/diagnosticUtils";

const CAP = 100;

function lint(count: number, severity: DiagnosticSeverity): Diagnostic[] {
  return Array.from({ length: count }, (_, line) => ({
    range: { start: { line, character: 0 }, end: { line, character: 1 } },
    severity,
    source: "pike-lsp-lint",
    message: `lint ${line}`,
  }));
}

describe("capDiagnostics", () => {
  test("a compiler error survives a file with more warnings than the cap", () => {
    const error = { line: 500, severity: "error" as const, message: "Bad type in assignment." };
    const merged = mergeDiagnostics([], [error], undefined, lint(150, DiagnosticSeverity.Warning));
    const published = capDiagnostics(merged, CAP);

    expect(published).toHaveLength(CAP);
    expect(published[0].message).toBe("Bad type in assignment.");
    expect(published.at(-1)!.message).toContain("Showing first 99 of 151 problems (52 more hidden)");
  });

  test("hints do not count as problems or trigger the notice", () => {
    const published = capDiagnostics(
      [...lint(300, DiagnosticSeverity.Hint), ...lint(CAP, DiagnosticSeverity.Warning)], CAP);

    expect(published.filter((d) => d.severity === DiagnosticSeverity.Warning)).toHaveLength(CAP);
    expect(published.filter((d) => d.severity === DiagnosticSeverity.Hint)).toHaveLength(300);
    expect(published.some((d) => d.code === "too-many-problems")).toBe(false);
  });

  test("hints are bounded too", () => {
    expect(capDiagnostics(lint(5000, DiagnosticSeverity.Hint), CAP)).toHaveLength(1000);
  });

  test("order is untouched below the cap", () => {
    const few = [...lint(2, DiagnosticSeverity.Warning), ...lint(1, DiagnosticSeverity.Error)];
    expect(capDiagnostics(few, CAP)).toEqual(few);
  });
});

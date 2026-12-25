/**
 * Deprecated uses lint rule: each name that means something deprecated.
 *
 * Pike says "Calling a deprecated value." for a line and leaves the name out,
 * and it does not read `@deprecated` in documentation. This rule finds the
 * names; mergeDiagnostics makes them warnings where Pike warns too. The names
 * that come from other files are found in deprecatedElsewhere.ts.
 */

import type { Reference, SymbolTable } from "../symbolTable";
import { isDeprecatedLibraryPath } from "../deprecation";
import { Diagnostic, DiagnosticSeverity, DiagnosticTag } from "../diagnostics";

export const CODE_DEPRECATED = "deprecated";

export function detectDeprecatedUses(table: SymbolTable, source: string): Diagnostic[] {
  let lines: string[] | undefined;
  return table.references.filter(({ name, kind, resolvesTo, loc: { line, character } }) => {
    if (resolvesTo !== null) return table.declById.get(resolvesTo)?.deprecated;
    if (kind !== "dot_access") return false;
    lines ??= source.split("\n");
    const path = /(?<![\w.>])[\w.]+$/.exec((lines[line] ?? "").slice(0, character + name.length))?.[0];
    return path !== undefined && isDeprecatedLibraryPath(path);
  }).map(deprecatedUse);
}

export function deprecatedUse({ name, loc: { line, character } }: Reference): Diagnostic {
  return {
    range: { start: { line, character }, end: { line, character: character + name.length } },
    severity: DiagnosticSeverity.Hint,
    source: "pike-lsp",
    code: CODE_DEPRECATED,
    message: `${name} is deprecated.`,
    tags: [DiagnosticTag.Deprecated],
  };
}

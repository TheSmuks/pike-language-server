/**
 * Unused symbol lint rule — detects declarations with zero references.
 *
 * Decision 0028: Fast tree-sitter lint layer. This rule examines the symbol
 * table for local variables and parameters that are declared but never
 * referenced. It runs synchronously on every parse (<1ms).
 *
 * Scope: variables (DeclKind.Variable) and parameters (DeclKind.Parameter)
 * in program, function/method, block, and class scopes.
 *
 * Exclusions:
 * - Variables/params prefixed with `_` (Pike convention for intentionally unused)
 * - The bare `_` identifier (wildcard)
 */

import {
  type SymbolTable,
  type Declaration,
} from "../symbolTable";
import type { Node, Tree } from "web-tree-sitter";
import type { ServerCode } from "../diagnosticCodes";
import { isWrittenInFile } from "../query";
import { Diagnostic, DiagnosticSeverity, DiagnosticTag, Range } from "../diagnostics";

// ---------------------------------------------------------------------------
// Lint rule codes. The first two are also the codes of what Pike says about
// the same names (ADR 0052).
// ---------------------------------------------------------------------------

export const CODE_UNUSED_VARIABLE = "unused-local";
export const CODE_UNUSED_PRIVATE = "unused-private";
export const CODE_UNUSED_PARAMETER = "unused-parameter" satisfies ServerCode;

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export interface LintOptions {
  /** Emit diagnostics for unused parameters. Default: true. */
  checkParameters?: boolean;
}

/**
 * Detect unused local variables and parameters.
 *
 * A declaration is "unused" if:
 * 1. It is a local, a parameter, or a `private` member (others may be used
 *    from other files)
 * 2. No reference in the symbol table resolves to its declaration ID
 * 3. Its name is not prefixed with `_` (convention for intentionally unused)
 *
 * Severity follows the compiler (docs/decisions/0043): a Warning only where
 * `pike -w` warns, otherwise a Hint that fades the name and adds no entry to
 * the Problems list.
 */
export function detectUnusedSymbols(
  tree: Tree,
  table: SymbolTable,
  source: string,
  options?: LintOptions,
): Diagnostic[] {
  const checkParams = options?.checkParameters ?? true;
  const diagnostics: Diagnostic[] = [];
  let macroNames: Set<string> | null = null;
  const strictTypesLine = strictTypesPragmaLine(tree, source);

  // Collected once: scanning the references again for every declaration made
  // this rule O(declarations × references).
  const referencedIds = new Set(table.references.map((ref) => ref.resolvesTo));

  for (const decl of table.declarations) {
    if (referencedIds.has(decl.id)) continue;
    if (!isLintable(decl, table, checkParams)) continue;
    if (hasUsedTwin(table, decl, referencedIds)) continue;
    macroNames ??= namesInMacroBodies(source);
    if (macroNames.has(decl.name)) continue;

    const isParam = decl.kind === "parameter";
    const nameNode = nameNodeOf(tree, decl);
    if (isParam && isPrototypeParameter(nameNode)) continue;

    const code = unusedCode(decl, table);
    const isStrictLocal = code === CODE_UNUSED_VARIABLE && decl.nameRange.start.line > strictTypesLine;
    const diag = Diagnostic.create(
      nameRange(decl),
      isParam
        ? `Parameter '${decl.name}' is unused`
        : `Variable '${decl.name}' is unused`,
      !isParam && (isStrictLocal || pikeWarnsWhenUnused(nameNode))
        ? DiagnosticSeverity.Warning
        : DiagnosticSeverity.Hint,
      code,
      "pike-lsp-lint",
    );
    // Unnecessary tag fades the identifier grey in the editor, matching how
    // modern language servers render dead declarations.
    diag.tags = [DiagnosticTag.Unnecessary];
    diagnostics.push(diag);
  }

  return diagnostics;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Only locals, parameters and `private` members get here (see isLintable). */
function unusedCode(decl: Declaration, table: SymbolTable): string {
  if (decl.kind === "parameter") return CODE_UNUSED_PARAMETER;
  const scope = table.scopeById.get(decl.scopeId)?.kind;
  return scope === "file" || scope === "class" ? CODE_UNUSED_PRIVATE : CODE_UNUSED_VARIABLE;
}

/** Declarations Pike reports as unused when nothing is stored in them. */
const PLAIN_DECLARATION_TYPES = new Set(["local_declaration", "variable_decl", "cond_decl", "for_init_decl"]);

const MACRO_DEFINITION = /^[ \t]*#[ \t]*define[ \t]+\w+(?:\\\r?\n|[^\n])*/gm;

/**
 * Every word in the file's `#define`s. With `#define LOCK(X) key=lock(X)`, the
 * local `key` is used where the macro expands, which no reference records.
 */
// ponytail: macros from an #included header are not seen; read them from the
// index when a false report shows up.
function namesInMacroBodies(source: string): Set<string> {
  const names = new Set<string>();
  for (const [definition] of source.matchAll(MACRO_DEFINITION)) {
    for (const [word] of definition.matchAll(/\w+/g)) names.add(word);
  }
  return names;
}

function nameNodeOf(tree: Tree, decl: Declaration): Node | null {
  return tree.rootNode.descendantForPosition({
    row: decl.nameRange.start.line,
    column: decl.nameRange.start.character,
  });
}

/**
 * Whether `pike -w` reports this unused variable.
 *
 * Pike 8.0.1116 counts storing a value as a use: `int v;` gives "Unused local
 * variable v.", while `int v = 1;`, a foreach variable and a destructured or
 * sscanf target give nothing. That is without `#pragma strict_types`: below
 * one, Pike reports every local that is not read (strictTypesPragmaLine).
 */
function pikeWarnsWhenUnused(nameNode: Node | null): boolean {
  if (!nameNode?.parent) return false;
  if (!PLAIN_DECLARATION_TYPES.has(nameNode.parent.type)) return false;
  return nameNode.nextSibling?.type !== "=";
}

const STRICT_TYPES_PRAGMA = /^[ \t]*#[ \t]*pragma[ \t]+strict_types\b/gm;

/**
 * The line of the first `#pragma strict_types`, or Infinity. It holds for what
 * follows, also behind a `#pragma no_strict_types`, which changes nothing here.
 */
// ponytail: one in an #included header or in an inactive #if arm is not told
// apart; ask the preprocessor's view when a wrong severity shows up.
function strictTypesPragmaLine(tree: Tree, source: string): number {
  for (const { index, 0: text } of source.matchAll(STRICT_TYPES_PRAGMA)) {
    const row = source.slice(0, index).split("\n").length - 1;
    const node = tree.rootNode.descendantForPosition({ row, column: text.indexOf("#") });
    // Not one in a comment or a string.
    if (node?.type === "preprocessor_directive") return row;
  }
  return Infinity;
}

/** A parameter of `int f(int x);` has no body it could be used in. */
function isPrototypeParameter(nameNode: Node | null): boolean {
  let node = nameNode;
  while (node && node.type !== "parameters") node = node.parent;
  const callable = node?.parent;
  if (!callable) return false;
  return !callable.children.some((child) => child?.type === "block");
}

/** Check if a declaration should be linted for unused status. */
function isLintable(
  decl: Declaration,
  table: SymbolTable,
  checkParams: boolean,
): boolean {
  // Only variables and parameters.
  if (decl.kind !== "variable" && decl.kind !== "parameter") return false;

  // Skip parameters if not checking them.
  if (decl.kind === "parameter" && !checkParams) return false;

  // Members merged in from an inherited or included file carry that file's
  // coordinates; flagging them here put the warning on an unrelated line.
  if (!isWrittenInFile(table, decl)) return false;

  // Skip `_`-prefixed names (Pike convention for intentionally unused).
  if (decl.name.startsWith("_")) return false;

  const scope = table.scopeById.get(decl.scopeId);
  if (!scope) return false;

  // File-scope (program-scope) variables can be the file's external API: in Pike
  // a public/protected/unmarked top-level variable is an object/module member
  // reachable by inheritors (`inherit`), importers (`import`, `Module.var`), or
  // `->` from other files. Linting a single file can't see those cross-file uses,
  // so flagging such a variable as "unused" is a false positive that pollutes any
  // library/module/header opened on its own. Only a `private` file-scope variable
  // is provably file-local (not inherited, not externally reachable) and thus
  // safe to flag. Locals inside functions/blocks are always lintable.
  // Class members are reachable the same way, through `->` and `inherit`.
  if (scope.kind === "file" || scope.kind === "class") {
    if (scope.kind === "file" && isHeaderFragment(table.uri)) return false;
    if (!(decl.modifiers?.includes("private") ?? false)) return false;
  }

  return true;
}

/**
 * Pike include fragments: `.h` and `.inc` files are pure headers, never
 * compiled as standalone programs. `.pike`/`.pmod` are real programs/modules
 * and keep normal file-scope linting.
 */
function isHeaderFragment(uri: string): boolean {
  const lower = uri.toLowerCase();
  return lower.endsWith(".h") || lower.endsWith(".inc");
}

/**
 * Whether the same scope declares this name again and that one is used.
 *
 * `#ifdef A` / `mf o;` / `#else` / `Stdio.File o;` / `#endif` declares one
 * variable per configuration. Both are in the tree and uses resolve to one.
 */
function hasUsedTwin(table: SymbolTable, decl: Declaration, referencedIds: ReadonlySet<number | null>): boolean {
  const ids = table.scopeById.get(decl.scopeId)?.declarations ?? [];
  return ids.some((id) => {
    if (id === decl.id) return false;
    if (table.declById.get(id)?.name !== decl.name) return false;
    return referencedIds.has(id);
  });
}

/** Extract the name range from a declaration as an LSP Range. */
function nameRange(decl: Declaration): Range {
  return Range.create(
    { line: decl.nameRange.start.line, character: decl.nameRange.start.character },
    { line: decl.nameRange.end.line, character: decl.nameRange.end.character },
  );
}

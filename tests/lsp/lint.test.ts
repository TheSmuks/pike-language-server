/**
 * Tests for lint rules: unused symbols and unreachable code.
 *
 * These tests exercise the lint rules directly (pure tree-sitter + symbol
 * table analysis). No Pike binary is needed — the rules operate on the
 * AST and symbol table alone.
 *
 * Per decision 0028:
 * - P3001: Unused local variable
 * - P3002: Unused parameter
 * - P3003: Unreachable code
 */

import { describe, test, expect, beforeAll } from "bun:test";
import { initParser, parse } from "../../server/src/parser";
import { buildSymbolTable } from "../../server/src/features/symbolTable";
import { detectUnusedSymbols, CODE_UNUSED_VARIABLE, CODE_UNUSED_PARAMETER } from "../../server/src/features/lintRules/unusedSymbols";
import { detectUnreachableCode, CODE_UNREACHABLE } from "../../server/src/features/lintRules/unreachableCode";
import { detectMissingReturn, CODE_MISSING_RETURN } from "../../server/src/features/lintRules/missingReturn";
import { detectUnusedImports, CODE_UNUSED_IMPORT } from "../../server/src/features/lintRules/unusedImports";
import { runLintRules } from "../../server/src/features/lintRules";
import { DiagnosticSeverity } from "../../server/src/features/diagnostics";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function buildAndLint(src: string) {
  const tree = parse(src);
  const table = buildSymbolTable(tree, "file:///test.pike", 1, undefined, src);
  const unused = detectUnusedSymbols(table);
  const unreachable = detectUnreachableCode(tree, "file:///test.pike");
  return { tree, table, unused, unreachable };
}

function lintAll(src: string) {
  const tree = parse(src);
  const table = buildSymbolTable(tree, "file:///test.pike", 1, undefined, src);
  return runLintRules(tree, table, src);
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

beforeAll(async () => {
  await initParser();
});

// ===========================================================================
// E1: Unused variable detection
// ===========================================================================

describe("unused variable lint (P3001)", () => {
  test("detects unused local variable", () => {
    const src = `
void foo() {
    string used = "hello";
    string unused = "world";
    write(used);
}
`;
    const { unused } = buildAndLint(src);
    const unusedVar = unused.find((d) => d.code === CODE_UNUSED_VARIABLE && (d.message as string).includes("unused"));
    expect(unusedVar).toBeDefined();
    expect(unusedVar!.message as string).toContain("unused");
    expect(unusedVar!.severity).toBe(DiagnosticSeverity.Warning);
  });

  test("does NOT flag used variables", () => {
    const src = `
void foo() {
    string x = "hello";
    write(x);
}
`;
    const { unused } = buildAndLint(src);
    const xDiag = unused.find((d) => (d.message as string).includes("'x'"));
    expect(xDiag).toBeUndefined();
  });

  test("does NOT flag _-prefixed variables", () => {
    const src = `
void foo() {
    string _unused = "hello";
}
`;
    const { unused } = buildAndLint(src);
    const underscoreDiag = unused.find((d) => (d.message as string).includes("_unused"));
    expect(underscoreDiag).toBeUndefined();
  });

  test("flags a private file-scope variable but not an exported one", () => {
    // In Pike a public/unmarked top-level variable is reachable from other files
    // (inherit, import, `->`), so it can't be judged unused from one file — only
    // a `private` global is provably file-local. Flagging the exported one would
    // pollute every module/library file opened on its own.
    const src = `
string module_level = "exported";
private int scratch = 0;
`;
    const { unused } = buildAndLint(src);
    expect(unused.find((d) => (d.message as string).includes("module_level"))).toBeUndefined();
    const privateDiag = unused.find((d) => (d.message as string).includes("scratch"));
    expect(privateDiag).toBeDefined();
    expect(privateDiag!.severity).toBe(DiagnosticSeverity.Warning);
  });

  test("does NOT flag file-scope declarations in header fragments (.h/.inc)", () => {
    // A header's top-level declarations are its export surface for includers;
    // linting the header standalone must not report them as unused.
    const src = `
constant doc_separator = "----";
string prefix = "hdr";
`;
    for (const uri of ["file:///thing.h", "file:///thing.inc"]) {
      const tree = parse(src);
      const table = buildSymbolTable(tree, uri, 1, undefined, src);
      const unused = detectUnusedSymbols(table);
      expect(unused.find((d) => (d.message as string).includes("doc_separator"))).toBeUndefined();
      expect(unused.find((d) => (d.message as string).includes("prefix"))).toBeUndefined();
    }
  });

  test("still flags unused locals inside functions in a header", () => {
    const src = `
void helper() {
    int scratch = 1;
}
`;
    const tree = parse(src);
    const table = buildSymbolTable(tree, "file:///thing.h", 1, undefined, src);
    const unused = detectUnusedSymbols(table);
    expect(unused.find((d) => (d.message as string).includes("scratch"))).toBeDefined();
  });

  test("does NOT flag class fields (may be external)", () => {
    const src = `
class Dog {
    string name;
    void create(string n) { name = n; }
}
`;
    const { unused } = buildAndLint(src);
    // 'name' is a class field, not a local — should not be flagged
    const nameDiag = unused.find((d) => (d.message as string).includes("'name'"));
    expect(nameDiag).toBeUndefined();
  });

  test("flags multiple unused variables in same scope", () => {
    const src = `
void foo() {
    int a = 1;
    int b = 2;
    int c = 3;
    write(c);
}
`;
    const { unused } = buildAndLint(src);
    const names = unused
      .filter((d) => d.code === CODE_UNUSED_VARIABLE)
      .map((d) => {
        const match = (d.message as string).match(/'(\w+)'/);
        return match ? match[1] : "";
      });
    expect(names).toContain("a");
    expect(names).toContain("b");
    // c IS used (write(c)), so it should NOT be in the unused list
    expect(names).toHaveLength(2);
  });
});

// ===========================================================================
// E1: Unused parameter detection
// ===========================================================================

describe("unused parameter lint (P3002)", () => {
  test("detects unused parameter", () => {
    const src = `
void foo(string used, int unused_param) {
    write(used);
}
`;
    const { unused } = buildAndLint(src);
    const paramDiag = unused.find((d) => d.code === CODE_UNUSED_PARAMETER);
    expect(paramDiag).toBeDefined();
    expect(paramDiag!.message).toContain("unused_param");
  });

  test("does NOT flag _-prefixed parameters", () => {
    const src = `
void foo(string _ignore) {
}
`;
    const { unused } = buildAndLint(src);
    const paramDiag = unused.find((d) => (d.message as string).includes("_ignore"));
    expect(paramDiag).toBeUndefined();
  });

  test("does NOT flag used parameters", () => {
    const src = `
int add(int a, int b) {
    return a + b;
}
`;
    const { unused } = buildAndLint(src);
    const paramDiags = unused.filter((d) => d.code === CODE_UNUSED_PARAMETER);
    expect(paramDiags).toHaveLength(0);
  });

  test("can disable parameter checking", () => {
    const src = `
void foo(string used, int unused_param) {
    write(used);
}
`;
    const tree = parse(src);
    const table = buildSymbolTable(tree, "file:///test.pike", 1, undefined, src);
    const diags = detectUnusedSymbols(table, { checkParameters: false });
    const paramDiag = diags.find((d) => d.code === CODE_UNUSED_PARAMETER);
    expect(paramDiag).toBeUndefined();
  });
});

// ===========================================================================
// E2: Unreachable code detection
// ===========================================================================

describe("unreachable code lint (P3003)", () => {
  test("detects code after return", () => {
    const src = `
int foo() {
    return 42;
    write("unreachable");
}
`;
    const { unreachable } = buildAndLint(src);
    expect(unreachable.length).toBeGreaterThanOrEqual(1);
    expect(unreachable[0].code).toBe(CODE_UNREACHABLE);
  });

  test("points related information at the controlling terminator", () => {
    const src = `
int foo() {
    return 42;
    write("unreachable");
}
`;
    const { unreachable } = buildAndLint(src);
    const related = unreachable[0].relatedInformation;
    expect(related?.length).toBe(1);
    // The related location points at the `return 42;` line (0-based line 2).
    expect(related![0].location.uri).toBe("file:///test.pike");
    expect(related![0].location.range.start.line).toBe(2);
    expect(related![0].message).toContain("return");
  });

  test("detects code after break", () => {
    const src = `
void foo() {
    for (int i = 0; i < 10; i++) {
        break;
        write("unreachable");
    }
}
`;
    const { unreachable } = buildAndLint(src);
    expect(unreachable.length).toBeGreaterThanOrEqual(1);
    expect(unreachable[0].code).toBe(CODE_UNREACHABLE);
  });

  test("detects code after continue", () => {
    const src = `
void foo() {
    for (int i = 0; i < 10; i++) {
        continue;
        write("unreachable");
    }
}
`;
    const { unreachable } = buildAndLint(src);
    expect(unreachable.length).toBeGreaterThanOrEqual(1);
    expect(unreachable[0].code).toBe(CODE_UNREACHABLE);
  });

  test("does NOT flag code after conditional return (guard clause)", () => {
    const src = `
string foo(int x) {
    if (x < 0) {
        return "negative";
    }
    return "non-negative";
}
`;
    const { unreachable } = buildAndLint(src);
    expect(unreachable).toHaveLength(0);
  });

  test("does NOT carry a return across conditional-compilation branches", () => {
    const src = `
int foo() {
#ifdef NEVER_DEFINED
    return 1;
#else
    return 2;
#endif
}
`;
    const { unreachable } = buildAndLint(src);
    expect(unreachable).toHaveLength(0);
  });

  test("flags multiple unreachable statements", () => {
    const src = `
int foo() {
    return 42;
    int x = 1;
    write("also unreachable");
}
`;
    const { unreachable } = buildAndLint(src);
    expect(unreachable.length).toBeGreaterThanOrEqual(2);
  });

  test("does NOT flag code with no terminators", () => {
    const src = `
void foo() {
    int a = 1;
    int b = 2;
    write(a + b);
}
`;
    const { unreachable } = buildAndLint(src);
    expect(unreachable).toHaveLength(0);
  });

  test("does NOT flag subsequent cases in switch after return", () => {
    const src = `
int classify(int x) {
    switch (x) {
        case 1:
            return 1;
        case 2:
            return 2;
        default:
            return 0;
    }
}
`;
    const { unreachable } = buildAndLint(src);
    expect(unreachable).toHaveLength(0);
  });

  test("does NOT flag subsequent cases in switch after break", () => {
    const src = `
void classify(int x) {
    switch (x) {
        case 1:
            write(\"one\");
            break;
        case 2:
            write(\"two\");
            break;
        default:
            write(\"other\");
    }
}
`;
    const { unreachable } = buildAndLint(src);
    expect(unreachable).toHaveLength(0);
  });

  test("flags unreachable code WITHIN a single case segment", () => {
    const src = `
int classify(int x) {
    switch (x) {
        case 1:
            return 1;
            write(\"unreachable\");
        default:
            return 0;
    }
}
`;
    const { unreachable } = buildAndLint(src);
    expect(unreachable.length).toBeGreaterThanOrEqual(1);
    expect(unreachable[0].code).toBe(CODE_UNREACHABLE);
  });
});

// ===========================================================================
// E5: Lint pipeline
// ===========================================================================

describe("lint pipeline (runLintRules)", () => {
  test("runs all rules and merges results", () => {
    const src = `
int foo() {
    string unused_var = "hello";
    return 42;
    write("unreachable");
}
`;
    const all = lintAll(src);
    // Should have at least 1 unused + 1 unreachable
    const hasUnused = all.some((d) => d.code === CODE_UNUSED_VARIABLE);
    const hasUnreachable = all.some((d) => d.code === CODE_UNREACHABLE);
    expect(hasUnused).toBe(true);
    expect(hasUnreachable).toBe(true);
  });

  test("can disable individual rules", () => {
    const src = `
int foo() {
    string unused_var = "hello";
    return 42;
    write("unreachable");
}
`;
    const tree = parse(src);
    const table = buildSymbolTable(tree, "file:///test.pike", 1, undefined, src);
    const diags = runLintRules(tree, table, src, { unusedSymbols: false });
    const hasUnused = diags.some((d) => d.code === CODE_UNUSED_VARIABLE);
    expect(hasUnused).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// E3: Missing return
// ---------------------------------------------------------------------------

describe("Missing return lint rule (E3)", () => {
  test("flags non-void function with no return", () => {
    const src = `int getAge() {
    write("oops");
}`;
    const tree = parse(src);
    const table = buildSymbolTable(tree, src, 1, undefined, src);
    const diags = detectMissingReturn(tree, table, src);
    expect(diags.length).toBe(1);
    expect(diags[0].code).toBe(CODE_MISSING_RETURN);
    expect(diags[0].message).toContain("getAge");
  });

  test("does not flag void function", () => {
    const src = `void doStuff() {
    write("ok");
}`;
    const tree = parse(src);
    const table = buildSymbolTable(tree, src, 1, undefined, src);
    const diags = detectMissingReturn(tree, table, src);
    expect(diags.length).toBe(0);
  });

  test("does not flag function with return", () => {
    const src = `int getAge() {
    return 42;
}`;
    const tree = parse(src);
    const table = buildSymbolTable(tree, src, 1, undefined, src);
    const diags = detectMissingReturn(tree, table, src);
    expect(diags.length).toBe(0);
  });

  test("does not flag untyped function", () => {
    const src = `getAge() {
    write("ok");
}`;
    const tree = parse(src);
    const table = buildSymbolTable(tree, src, 1, undefined, src);
    const diags = detectMissingReturn(tree, table, src);
    expect(diags.length).toBe(0);
  });

  test("does not flag mixed return type", () => {
    const src = `mixed getValue() {
    write("ok");
}`;
    const tree = parse(src);
    const table = buildSymbolTable(tree, src, 1, undefined, src);
    const diags = detectMissingReturn(tree, table, src);
    expect(diags.length).toBe(0);
  });

  test("does not flag create constructor", () => {
    const src = `void create(string name) {
    this.name = name;
}`;
    const tree = parse(src);
    const table = buildSymbolTable(tree, src, 1, undefined, src);
    const diags = detectMissingReturn(tree, table, src);
    expect(diags.length).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// E4: Unused imports
// ---------------------------------------------------------------------------

describe("Unused imports lint rule (E4)", () => {
  test("does not flag unused inherit (implicit member usage)", () => {
    // Inherits are excluded from the unused check because their members are
    // available through implicit scope access. Detecting whether inherited
    // members are actually used requires cross-file type analysis.
    const src = `inherit Animal;

int main() {
    return 1;
}`;
    const tree = parse(src);
    const table = buildSymbolTable(tree, src, 1, undefined, src);
    const diags = detectUnusedImports(tree, table, src);
    expect(diags.length).toBe(0);
  });

  test("does not flag used inherit", () => {
    const src = `inherit Animal;

int main() {
    Animal a = Animal("Rex");
    return 1;
}`;
    const tree = parse(src);
    const table = buildSymbolTable(tree, src, 1, undefined, src);
    const diags = detectUnusedImports(tree, table, src);
    expect(diags.length).toBe(0);
  });

  test("does not flag import (implicit scope, same as inherit)", () => {
    // Imports are excluded from the unused check just like inherits.
    // Pike's `import Foo;` brings names into scope without requiring the
    // `Foo.` prefix. Detecting whether imported names are actually used
    // requires cross-file type analysis (same problem as inherit).
    const src = `import Stdio;

int main() {
    write("hello");
    return 1;
}`;
    const tree = parse(src);
    const table = buildSymbolTable(tree, src, 1, undefined, src);
    const diags = detectUnusedImports(tree, table, src);
    // Stdio is NOT flagged: write() is used but Stdio only appears once
    // (the import declaration). This is a false positive if we count
    // occurrences naively. Import is excluded like inherit.
    expect(diags.length).toBe(0);
  });

  test("does not flag used import (prefixed usage)", () => {
    const src = `import Stdio;

int main() {
    Stdio.write("hello");
    return 1;
}`;
    const tree = parse(src);
    const table = buildSymbolTable(tree, src, 1, undefined, src);
    const diags = detectUnusedImports(tree, table, src);
    expect(diags.length).toBe(0);
  });
});

/**
 * Tests for lint rules: unused symbols and unreachable code.
 *
 * These tests exercise the lint rules directly (pure tree-sitter + symbol
 * table analysis). No Pike binary is needed — the rules operate on the
 * AST and symbol table alone.
 *
 * Per decision 0028:
 * - unused-local: Unused local variable
 * - unused-parameter: Unused parameter
 * - unreachable-code: Unreachable code
 */

import { describe, test, expect, beforeAll } from "bun:test";
import { initParser, parse } from "../../server/src/parser";
import { buildSymbolTable } from "../../server/src/features/symbolTable";
import { detectUnusedSymbols, CODE_UNUSED_VARIABLE, CODE_UNUSED_PRIVATE, CODE_UNUSED_PARAMETER } from "../../server/src/features/lintRules/unusedSymbols";
import { detectUnreachableCode, CODE_UNREACHABLE } from "../../server/src/features/lintRules/unreachableCode";
import { detectMissingReturn, CODE_MISSING_RETURN } from "../../server/src/features/lintRules/missingReturn";
import { detectUnusedImports } from "../../server/src/features/lintRules/unusedImports";
import { runLintRules } from "../../server/src/features/lintRules";
import { DiagnosticSeverity, DiagnosticTag } from "../../server/src/features/diagnostics";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PIKE_BINARY, pikeAvailable } from "../helpers/pikeAvailable";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function buildAndLint(src: string) {
  const tree = parse(src);
  const table = buildSymbolTable(tree, "file:///test.pike", 1, undefined, src);
  const unused = detectUnusedSymbols(tree, table, src);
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

describe("unused variable lint", () => {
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
    // `pike -w` says nothing about a variable that was given a value.
    expect(unusedVar!.severity).toBe(DiagnosticSeverity.Hint);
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
private int scratch;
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
      const unused = detectUnusedSymbols(tree, table, src);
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
    const unused = detectUnusedSymbols(tree, table, src);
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

/** Names of the unused variables reported at Warning. */
function warnedVariables(src: string): string[] {
  return buildAndLint(src).unused
    .filter((d) => [CODE_UNUSED_VARIABLE, CODE_UNUSED_PRIVATE].includes(String(d.code)) && d.severity === DiagnosticSeverity.Warning)
    .map((d) => /'(\w+)'/.exec(d.message as string)![1])
    .sort();
}

// What `pike -w` reports as unused is the oracle for Warning severity.
describe("unused variable severity follows pike -w (ADR 0043)", () => {
  const source = readFileSync("tests/fixtures/lint-unused-severity.pike", "utf8");

  const later = "int after() { int stored = 1; return 0; }\n";
  test.skipIf(!pikeAvailable).each([
    ["in the fixture", source],
    // Under the pragma storing a value is no use of a variable (#369).
    ["under #pragma strict_types", `#pragma strict_types\n${source}`],
    ["from where the pragma stands", `${source}#pragma strict_types\n${later}`],
    ["with the pragma inside a function", `${later}int g() {\n  int before = 1;\n# pragma  strict_types // From here.\n  int behind = 1;\n  return 0;\n}\n${source}`],
    ["with the pragma in a comment", `/*\n#pragma strict_types\n*/\n${source}`],
  ])("warns on exactly the variables pike warns on, %s", (_name, program) => {
    const folder = mkdtempSync(join(tmpdir(), "lint-severity-"));
    try {
      const file = join(folder, "program.pike");
      writeFileSync(file, program);
      const run = Bun.spawnSync([PIKE_BINARY, "-w", file]);
      const pikeSays = [...run.stderr.toString().matchAll(
        /Warning: (?:Unused local variable (\w+)|(\w+) is private but not used)/g,
      )].map((m) => m[1] ?? m[2]).sort();
      expect(pikeSays.length).toBeGreaterThan(5);
      expect(warnedVariables(program)).toEqual(pikeSays);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  test("every other unused variable is a Hint with the Unnecessary tag", () => {
    const hints = buildAndLint(source).unused.filter((d) => d.severity !== DiagnosticSeverity.Warning);
    expect(hints.length).toBeGreaterThan(5);
    for (const hint of hints) {
      expect(hint.severity).toBe(DiagnosticSeverity.Hint);
      expect(hint.tags).toEqual([DiagnosticTag.Unnecessary]);
    }
  });

  test("a public class member is not reported", () => {
    const { unused } = buildAndLint("class Stats { int runs; private int scratch; }");
    expect(unused.map((d) => d.message)).toEqual(["Variable 'scratch' is unused"]);
  });

  test("one variable declared per #ifdef arm counts as used", () => {
    const { unused } = buildAndLint(`
void f() {
#ifdef FD_DEBUG
  object o;
#else
  Stdio.File o;
#endif
  o = 0;
}
`);
    expect(unused).toEqual([]);
  });

  test("two bare blocks may reuse a name", () => {
    const { unused, table } = buildAndLint(`
void f(int a) {
  switch (a) {
    case 1: { string lit; write(lit); }
    case 2: { string lit; write(lit); }
  }
}
`);
    expect(unused).toEqual([]);
    const targets = table.references.filter((r) => r.name === "lit").map((r) => r.resolvesTo);
    expect(new Set(targets).size).toBe(2);
  });
});

// ===========================================================================
// E1: Unused parameter detection
// ===========================================================================

describe("a name only a macro body uses", () => {
  // Roxen's configuration.pike. `pike -w` is silent: LOCK() expands to `key = …`.
  const source = `Thread.Mutex m = Thread.Mutex();
#define LOCK(X) \\
  key=m->lock(X)
void f() { Thread.MutexKey key; int other; LOCK(); }
`;

  test("is not reported, and the next unused local is", () => {
    expect(buildAndLint(source).unused.map(d => d.message)).toEqual(["Variable 'other' is unused"]);
  });

  test.skipIf(!pikeAvailable)("pike -w agrees", () => {
    const result = Bun.spawnSync(["pike", "-w", "-e", `compile_string(${JSON.stringify(source)});`], { stderr: "pipe" });
    expect(result.stderr.toString()).toContain("Unused local variable other.");
    expect(result.stderr.toString()).not.toContain("key");
  });
});

describe("unused parameter lint", () => {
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
    // Pike never warns about parameters: callbacks have fixed signatures.
    expect(paramDiag!.severity).toBe(DiagnosticSeverity.Hint);
    expect(paramDiag!.tags).toEqual([DiagnosticTag.Unnecessary]);
  });

  test("does NOT flag the parameters of a prototype", () => {
    expect(buildAndLint("int f(int x);").unused).toEqual([]);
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
    const diags = detectUnusedSymbols(tree, table, src, { checkParameters: false });
    const paramDiag = diags.find((d) => d.code === CODE_UNUSED_PARAMETER);
    expect(paramDiag).toBeUndefined();
  });
});

// ===========================================================================
// E2: Unreachable code detection
// ===========================================================================

describe("unreachable code lint", () => {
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

  test("does NOT flag directives or the other arm of a conditional in a switch", () => {
    const { unreachable } = buildAndLint(`
int f(int a) {
  switch (a) {
    case 1:
#if 1
      return 1;
#else
      a++;
      return a;
#endif
    case 2:
      return 2;
#define X 1
#if 0
#endif
  }
  return 0;
}
`);
    expect(unreachable).toEqual([]);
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

  test("does not flag a prototype or a macro that returns", () => {
    expect(lintAll("int f();\nint g(mixed h) { ISIP(h, return h); }")
      .filter((d) => d.code === CODE_MISSING_RETURN)).toEqual([]);
  });

  test("does not flag a function merged in from an inherited file", () => {
    const src = "void mine() {}\nint own() { }\n";
    const tree = parse(src);
    const table = buildSymbolTable(tree, "file:///test.pike", 1, undefined, src);
    const own = table.declarations.find((d) => d.name === "own")!;
    table.declarations.push({ ...own, id: 999, name: "inherited", sourceUri: "file:///base.pike" });
    const messages = runLintRules(tree, table, src).map((d) => d.message as string);
    expect(messages.filter((m) => m.includes("no return statement"))).toHaveLength(1);
    expect(messages.join()).not.toContain("inherited");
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

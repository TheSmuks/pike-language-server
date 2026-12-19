import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { initParser, parse } from "../../server/src/parser";
import { DiagnosticSeverity, getParseDiagnostics } from "../../server/src/features/diagnostics";

describe("parse diagnostics", () => {
  beforeAll(async () => {
    await initParser();
  });

  test("does not flag multiline hash strings as syntax errors", () => {
    const uri = "file:///parse-diagnostics-hash-string.pike";
    const source = [
      "int main() {",
      "  string text = #\"Formatting examples:",
      "Left adjusted  [%-10d]",
      "Right adjusted [%10d]",
      "\";",
      "  return sizeof(text);",
      "}",
      "",
    ].join("\n");

    const tree = parse(source, uri);
    const diagnostics = getParseDiagnostics(tree);

    expect(tree.rootNode.hasError).toBe(false);
    expect(diagnostics).toEqual([]);
  });

  test("the message names the token in the file, not a grammar node", () => {
    const source = readFileSync(new URL("../../corpus/files/inference-failure.pike", import.meta.url), "utf8");
    const messages = getParseDiagnostics(parse(source)).map(d => d.message);
    expect(messages.length).toBeGreaterThan(0);
    for (const message of messages) expect(message).not.toMatch(/'(identifier|\w+_expr)'/);
  });

  // roxenloader.pike:1429 has this typo. Pike compiles the file, and rejects it
  // with -DTRACE_DESTRUCT: "syntax error, unexpected ':'".
  const typo = "void f(mixed x) {\n  g(x):\n  destruct(x);\n}\n";

  test("an error under an #ifdef nobody enables is a Warning that names the macro", () => {
    const diagnostics = getParseDiagnostics(parse(`#ifdef TRACE_DESTRUCT\n${typo}#endif\n`));
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].severity).toBe(DiagnosticSeverity.Warning);
    expect(diagnostics[0].message).toContain("(compiled only when TRACE_DESTRUCT is defined)");
  });

  test("an error under #if 0 is not reported", () => {
    expect(getParseDiagnostics(parse(`#if 0\n${typo}#endif\n`))).toEqual([]);
  });

  test.each([
    ["no condition", typo],
    ["the macro is defined in the file", `#define D\n#ifdef D\n${typo}#endif\n`],
    ["the #else arm", `#ifdef D\nint a;\n#else\n${typo}#endif\n`],
    ["after the region", `#ifdef D\nint a;\n#endif\n${typo}`],
    ["an include guard", `#ifndef D\n#define D\n${typo}#endif\n`],
    ["a predefined macro", `#ifdef __NT__\n${typo}#endif\n`],
    ["#if 1", `#if 1\n${typo}#endif\n`],
  ])("it stays an Error: %s", (_name, source) => {
    const diagnostics = getParseDiagnostics(parse(source));
    expect(diagnostics.length).toBeGreaterThan(0);
    for (const d of diagnostics) expect(d.severity).toBe(DiagnosticSeverity.Error);
  });
});

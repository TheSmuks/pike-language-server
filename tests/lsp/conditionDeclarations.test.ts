/**
 * Variables declared in the middle of an expression.
 *
 * Pike declares a name in `sscanf(s, "%d", int c)` and in `[string a, int b] = …`.
 * Both were missing from the symbol table, so hover, completion, references and
 * highlight answered nothing for them, in the declaration and in every use.
 *
 * Goal: the server and the compiler agree on where each name is visible.
 * Method: each snippet goes through `pike` (which either compiles it or says
 * "Undefined identifier"), and through the symbol table.
 */

import { describe, test, expect, beforeAll } from "bun:test";
import { initParser, parse } from "../../server/src/parser";
import { buildSymbolTable } from "../../server/src/features/symbolTable";
import { findDeclInScopeAt } from "../../server/src/features/query";
import { pikeAvailable } from "../helpers/pikeAvailable";

const CURSOR = "/*use*/";

/** The declaration the name after the marker resolves to, if any. */
function declarationAtUse(source: string) {
  const table = buildSymbolTable(parse(source)!, "file:///t.pike", 1, undefined, source);
  const offset = source.indexOf(CURSOR) + CURSOR.length;
  const before = source.slice(0, offset).split("\n");
  const name = /^\w+/.exec(source.slice(offset))![0];
  return findDeclInScopeAt(table, name, before.length - 1);
}

function pikeCompiles(source: string): boolean {
  const result = Bun.spawnSync(["pike", "-e", `compile_string(${JSON.stringify(source)});`], { stderr: "pipe" });
  const message = result.stderr.toString();
  if (result.exitCode !== 0) expect(message).toContain("Undefined identifier");
  return result.exitCode === 0;
}

const CASES: { name: string; visible: boolean; type?: string; source: string }[] = [
  { name: "sscanf statement", visible: true, type: "int",
    source: `int main() { sscanf("1", "%d", int c); return /*use*/c; }` },
  { name: "sscanf in an if, used in the body", visible: true, type: "int",
    source: `int main() { if (sscanf("1", "%d", int c)) return /*use*/c; return 0; }` },
  { name: "sscanf in an if, used in the else", visible: true, type: "int",
    source: `int main() { if (sscanf("1", "%d", int c) == 2) return 1; else return /*use*/c; }` },
  { name: "sscanf in an if, used after it", visible: false,
    source: `int main() {\n if (sscanf("1", "%d", int c)) return 1;\n return /*use*/c; }` },
  { name: "sscanf in a while, used in the body", visible: true, type: "string",
    source: `int main() { while (sscanf("1", "%s", string c) == 2) return /*use*/c != ""; return 0; }` },
  { name: "destructuring", visible: true, type: "string",
    source: `int main() { [int a, string b] = ({ 1, "x" }); return sizeof(/*use*/b); }` },
  { name: "nested destructuring", visible: true, type: "int",
    source: `int main() { foreach (({ ({ 1, 2 }) }), [int a, int b]) return /*use*/b; return 0; }` },
  { name: "declaration in a lambda inside a condition", visible: true, type: "int",
    source: `int main() { if (catch { int inner = 1; return /*use*/inner; }) return 1; return 0; }` },
];

beforeAll(async () => { await initParser(); });

describe("variables declared inside an expression", () => {
  for (const { name, visible, type, source } of CASES) {
    test(name, () => {
      const declaration = declarationAtUse(source);
      if (visible) {
        expect(declaration?.kind).toBe("variable");
        expect(declaration?.declaredType).toBe(type);
      } else {
        expect(declaration).toBeUndefined();
      }
    });

    test.skipIf(!pikeAvailable)(`${name}: pike agrees`, () => {
      expect(pikeCompiles(source)).toBe(visible);
    });
  }
});

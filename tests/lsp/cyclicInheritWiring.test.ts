/**
 * `wireInheritance` ends, and leaves no circle, whatever inherits what.
 *
 * Method: a table is built against an index that already has every file, so that
 * each inherit of a copied class is found too. In a server that depends on what
 * the resolver was asked before; tests/lsp/cyclicInherit.test.ts has the server.
 * An endless loop would hang the runner, so the index throws once a build has
 * asked it more than any of these can need.
 */

import { beforeAll, describe, expect, spyOn, test } from "bun:test";
import { initParser, parse } from "../../server/src/parser";
import { buildSymbolTable, type BuildIndex, type Scope, type SymbolTable } from "../../server/src/features/symbolTable";
import { SYNTHETIC_IDS_MAX } from "../../server/src/features/scopeBuilder";
import { Random } from "../../tools/edit-fuzz/edits";

const QUESTIONS_MAX = 10_000;

beforeAll(async () => { await initParser(); });

/** Finds `Mod.X` in `Mod.pmod`. The tables are those of the round before, as in an edit. */
function indexOf(tables: Map<string, SymbolTable>, questionsMax: number): BuildIndex {
  let questions = 0;
  return {
    getSymbolTable: (uri) => {
      if (++questions > questionsMax) throw new Error(`more than ${questionsMax} questions: the wiring does not end`);
      return tables.get(uri) ?? null;
    },
    resolveImport: (path) => {
      const uri = `file:///${path.split(".")[0]}.pmod`;
      return tables.has(uri) ? uri : null;
    },
    resolveInherit: () => null,
    resolveInclude: () => null,
  };
}

/** Build every file, `rounds` times over. */
function build(files: Record<string, string>, rounds = 3, questionsMax = QUESTIONS_MAX): Map<string, SymbolTable> {
  const tables = new Map<string, SymbolTable>();
  for (let round = 0; round < rounds; round++) {
    for (const [name, text] of Object.entries(files)) {
      const uri = `file:///${name}`;
      tables.set(uri, buildSymbolTable(parse(text), uri, round, { index: indexOf(tables, questionsMax) }, text));
    }
  }
  return tables;
}

/** The names the first class of a file gets from what it inherits. Fails when a class is below itself. */
function inheritedNames(table: SymbolTable): string[] {
  const names = new Set<string>();
  const visit = (scope: Scope, above: number[]): void => {
    expect(above).not.toContain(scope.id);
    for (const id of scope.inheritedScopes) {
      const inherited = table.scopeById.get(id)!;
      for (const declId of inherited.declarations) {
        const decl = table.declById.get(declId)!;
        if (decl.kind === "variable") names.add(decl.name);
      }
      visit(inherited, [...above, scope.id]);
    }
  };
  visit(table.scopes.find(scope => scope.kind === "class")!, []);
  return [...names].sort();
}

describe("wireInheritance", () => {
  test("a class that inherits itself gets nothing", () => {
    const tables = build({ "Lib.pmod": "class Simple { inherit Lib.Simple; int own; }\n" });
    expect(inheritedNames(tables.get("file:///Lib.pmod")!)).toEqual([]);
  });

  test("in a circle of three files, a class has the members of the other two", () => {
    const tables = build({
      "A.pmod": "class X { inherit B.X; int in_a; }\n",
      "B.pmod": "class X { inherit C.X; int in_b; }\n",
      "C.pmod": "class X { inherit A.X; int in_c; }\n",
    });
    // The first build of A came before the others, so B and C bring `in_a` back.
    expect(inheritedNames(tables.get("file:///A.pmod")!)).toEqual(expect.arrayContaining(["in_b", "in_c"]));
  });

  test("classes of one file that inherit each other are not wired in a circle", () => {
    const tables = build({
      "Pair.pmod": "class One { inherit Two; int in_one; }\nclass Two { inherit One; int in_two; }\n",
      "User.pmod": "class User { inherit Pair.One; int own() { return in_neither; } }\n",
    });
    expect(inheritedNames(tables.get("file:///Pair.pmod")!)).toEqual(["in_two"]);
    expect(inheritedNames(tables.get("file:///User.pmod")!)).toEqual(expect.arrayContaining(["in_one", "in_two"]));
  });

  test("a chain over three files is followed to its end", () => {
    // Every class is at the same place of its file: only the file tells them apart.
    const tables = build({
      "Base.pmod": "class X { int in_base; }\n",
      "Midd.pmod": "class X { inherit Base.X; }\n",
      "Endd.pmod": "class X { inherit Midd.X; }\n",
    }, 1);
    expect(inheritedNames(tables.get("file:///Endd.pmod")!)).toEqual(["in_base"]);
  });

  test("a chain is followed through a file that was indexed before its base", () => {
    // Midd's own table has nothing of Base.X, only the copy of Midd's `inherit` leads there.
    const tables = build({
      "Midd.pmod": "class X { inherit Base.X; int in_midd; }\n",
      "Base.pmod": "class X { int in_base; }\n",
      "Endd.pmod": "class X { inherit Midd.X; }\n",
    }, 1);
    expect(inheritedNames(tables.get("file:///Endd.pmod")!)).toEqual(["in_base", "in_midd"]);
  });

  test("a copy of a copy says which file its range is in", () => {
    // `Inner` is on the line where Base.X begins, so Midd's copy of Base.X counts as declared there.
    const tables = build({
      "Base.pmod": "class X { int in_base; }\n",
      "Midd.pmod": "class X { inherit Base.X; class Inner { } }\n",
      "Endd.pmod": "class X { inherit Midd.X; }\n",
    }, 1);
    const [midd] = tables.get("file:///Endd.pmod")!.scopes.filter(scope => scope.sourceUri === "file:///Midd.pmod");
    const homes = midd.inheritedScopes.map(id => tables.get("file:///Endd.pmod")!.scopeById.get(id)!.sourceUri);
    // Once, though both the copy of Midd's class and its own `inherit` lead there.
    expect(homes).toEqual(["file:///Base.pmod"]);
  });

  test("files that inherit each other do not grow when they are built again", () => {
    const files = {
      "A.pmod": "class X { inherit B.X; int in_a; }\n",
      "B.pmod": "class X { inherit C.X; int in_b; }\n",
      "C.pmod": "class X { inherit A.X; int in_c; }\n",
    };
    const sizes = (tables: Map<string, SymbolTable>) =>
      [...tables.values()].map(table => [table.scopes.length, table.declarations.length]);
    expect(sizes(build(files, 40))).toEqual(sizes(build(files, 4)));
  });

  test("the copies of one table are limited, and the log says so", () => {
    // Each class inherits every other: no path repeats a class, but there are more than 10^9 of them.
    const modules = Array.from({ length: 13 }, (_, i) => `M${i}`);
    const files = Object.fromEntries(modules.map(name => [
      `${name}.pmod`, `class X { ${modules.filter(other => other !== name).map(other => `inherit ${other}.X;`).join(" ")} int in_${name}; }\n`,
    ]));
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const tables = build(files, 2, Infinity);
      // One copy more than the limit allows may be under way when it is reached.
      const largest = Math.max(...[...tables.values()].map(table => table.declarations.length + table.scopes.length));
      expect(largest).toBeLessThan(2 * SYNTHETIC_IDS_MAX);
      expect(warn.mock.calls.flat().join("\n")).toContain("stopped after");
    } finally {
      warn.mockRestore();
    }
  }, 60_000);
});

// ---------------------------------------------------------------------------
// Generated programs
// ---------------------------------------------------------------------------

/** Which classes a class inherits, all as `Module.Class`. */
type InheritGraph = Map<string, string[]>;
interface Program { files: Record<string, string>; inherits: InheritGraph }

/** 2 to 5 modules of 1 to 3 classes, each with up to two inherits of any class, itself included. */
function generate(seed: number): Program {
  const random = new Random(seed);
  const classes = Array.from({ length: 2 + random.below(4) }, (_, module) =>
    Array.from({ length: 1 + random.below(3) }, (_, index) => ({ module: `M${module}`, name: `C${index}` })));
  const inherits: InheritGraph = new Map();
  const files = Object.fromEntries(classes.map(inModule => [`${inModule[0].module}.pmod`, inModule.map(({ module, name }) => {
    const paths = Array.from({ length: random.below(3) }, () => {
      const target = random.pick(random.pick(classes));
      // A class of the same file by its bare name, or through the module.
      return target.module === module && random.chance(0.5) ? target.name : `${target.module}.${target.name}`;
    });
    inherits.set(`${module}.${name}`, paths.map(path => path.includes(".") ? path : `${module}.${path}`));
    return `class ${name} { ${paths.map(path => `inherit ${path}; `).join("")}int in_${module}_${name}; }\n`;
  }).join("")]));
  return { files, inherits };
}

/** Every class that is inherited, at any depth. A copy has the inherits of all of them. */
function reachableFrom(name: string, inherits: InheritGraph): Set<string> {
  const reached = new Set(inherits.get(name));
  for (const each of reached) for (const next of inherits.get(each)!) reached.add(next);
  return reached;
}

/**
 * The most copies the table of a module can have: one for each way to go from
 * one of its classes to an inherited one, and on from there, without coming to
 * a class twice. Not counted beyond the limit of a table.
 */
function copiesMax(module: string, inherits: InheritGraph): number {
  const reachable = new Map([...inherits.keys()].map(name => [name, reachableFrom(name, inherits)]));
  let paths = 0;
  const walk = (path: string[]): void => {
    for (const next of reachable.get(path[path.length - 1])!) {
      if (paths >= SYNTHETIC_IDS_MAX) return;
      if (path.includes(next)) continue;
      paths++;
      walk([...path, next]);
    }
  };
  for (const name of inherits.keys()) if (name.startsWith(`${module}.`)) walk([name]);
  return paths;
}

function permutations<Item>(items: readonly Item[]): Item[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, at) => permutations(items.filter((_, other) => other !== at)).map(rest => [item, ...rest]));
}

const SEEDS = Array.from({ length: 24 }, (_, index) => index + 1);

describe("wireInheritance on generated programs, in every order of indexing", () => {
  for (const seed of SEEDS) {
    test(`seed ${seed}`, () => {
      const { files, inherits } = generate(seed);
      const clauses = [...inherits.values()].flat().length;
      const limits = new Map(Object.keys(files).map(name => [`file:///${name}`, copiesMax(name.replace(".pmod", ""), inherits)]));
      // A class, or a copy of one, asks for one table for each `inherit` it holds.
      const questionsMax = (Math.max(...limits.values()) + inherits.size) * clauses;
      for (const order of permutations(Object.entries(files))) {
        const tables = build(Object.fromEntries(order), 3, questionsMax);
        for (const [uri, table] of tables) {
          const copies = table.scopes.filter(scope => scope.sourceUri !== undefined).length;
          expect(copies).toBeLessThanOrEqual(limits.get(uri)!);
          const text = files[uri.replace("file:///", "")];
          const wire = () => buildSymbolTable(parse(text), uri, 3, { index: indexOf(tables, questionsMax) }, text);
          expect(wire()).toEqual(wire());
        }
      }
    }, 30_000);
  }
});

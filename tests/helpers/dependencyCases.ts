/**
 * Every way found for a mistake in `x.pike` to come from somewhere else, and to
 * go away there. For each, `pike` 8.0.1116 and 8.0.1956 report the mistake with
 * the first files, and nothing when `fix` is written over them.
 */

export interface DependencyCase {
  files: Record<string, string>;
  fix: Record<string, string>;
}

const WITHOUT_G = "int h() { return 1; }\n";
const WITH_G = `${WITHOUT_G}int g() { return 1; }\n`;
const TWO_ARGUMENTS = "int size(string name, int unit) { return sizeof(name) * unit; }\n";
const ONE_ARGUMENT = "int size(string name) { return sizeof(name); }\n";
const returning = (value: string): string => `int u() { return ${value}; }\n`;
const callsSize = (first: string): string => first + returning('size("")');

/** `x.pike` uses `g` of a module that lacks it. */
const lacksG = (x: string, module = "Dep.pmod"): DependencyCase => ({ files: { "x.pike": x, [module]: WITHOUT_G }, fix: { [module]: WITH_G } });
/** `x.pike` calls the `size` of its base with too few arguments. */
const base = (inherit: string, others: Record<string, string> = {}): DependencyCase =>
  ({ files: { "x.pike": callsSize(inherit), "base.pike": TWO_ARGUMENTS, ...others }, fix: { "base.pike": ONE_ARGUMENT } });

export const DEPENDENCY_CASES: Record<string, DependencyCase> = {
  "Dep.g()": lacksG(returning("Dep.g()")),
  ".Dep.g()": lacksG(returning(".Dep.g()")),
  "import m; Dep.g()": lacksG(`import m;\n${returning("Dep.g()")}`, "m.pmod/Dep.pmod"),
  'import "lib"; Dep.g()': lacksG(`import "lib";\n${returning("Dep.g()")}`, "lib/Dep.pmod"),
  "m.g() of m.pmod/module.pmod": lacksG(returning("m.g()"), "m.pmod/module.pmod"),
  "a constant of a module": { files: { "x.pike": "constant Z = Dep.V;\n", "Dep.pmod": WITHOUT_G }, fix: { "Dep.pmod": "constant V = 1;\n" } },
  "a module that inherits": {
    files: { "x.pike": returning("Dep.g()"), "Dep.pmod": 'inherit "impl.pike";\n', "impl.pike": WITHOUT_G }, fix: { "impl.pike": WITH_G },
  },
  "a module that does not compile": { files: { "x.pike": returning("Dep.g()"), "Dep.pmod": "int g() { return (; }\n" }, fix: { "Dep.pmod": WITH_G } },
  "#if constant(Dep.g)": lacksG(`#if constant(Dep.g)\n${returning("1")}#else\n${returning("nowhere")}#endif\n`),
  "a typedef of a module": { files: { "x.pike": 'Dep.T f() { return "s"; }\n', "Dep.pmod": "typedef int T;\n" }, fix: { "Dep.pmod": "typedef string T;\n" } },
  "inherit": base('inherit "base.pike";\n'),
  "inherit .base": base("inherit .base;\n"),
  "inherit of an inherit": base('inherit "middle.pike";\n', { "middle.pike": 'inherit "base.pike";\n' }),
  "inherit of a file that is missing": { files: { "x.pike": callsSize('inherit "base.pike";\n') }, fix: { "base.pike": ONE_ARGUMENT } },
  "inherit of a file that does not compile": base('inherit "base.pike";\n', { "base.pike": "int size(string name) { return (; }\n" }),
  "#include": { files: { "x.pike": `#include "defs.h"\n${returning("SIZE")}`, "defs.h": "#define SIZE nowhere\n" }, fix: { "defs.h": "#define SIZE 1\n" } },
  "#include in a base": {
    files: { "x.pike": callsSize('inherit "base.pike";\n'), "base.pike": '#include "defs.h"\n', "defs.h": TWO_ARGUMENTS }, fix: { "defs.h": ONE_ARGUMENT },
  },
  "import Dep; g()": lacksG(`import Dep;\n${returning("g()")}`),
  "import .Dep; g()": lacksG(`import .Dep;\n${returning("g()")}`),
  "a module that is missing": { files: { "x.pike": returning("Dep.g()") }, fix: { "Dep.pmod": WITH_G } },
  "the file itself": { files: { "x.pike": returning("nowhere") }, fix: { "x.pike": returning("1") } },
  // No client watches these: they are seen with the next change to a Pike file.
  "#include of a text file": { files: { "x.pike": `#include "dep.txt"\n${returning("SIZE")}`, "dep.txt": "#define SIZE nowhere\n" }, fix: { "dep.txt": "#define SIZE 1\n" } },
  "#string of a file that is missing": { files: { "x.pike": 'constant text = #string "dep.txt";\n' }, fix: { "dep.txt": "text\n" } },
};

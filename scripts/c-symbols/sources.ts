/**
 * Where a C source of Pike declares a name: a scan for the ways the sources
 * have to register one. Lines are kept only when the name is on them.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** `ADD_FUNCTION("powm", …`, `add_integer_constant("NONE", …`, `FILE_FUNC("read", …`. */
const REGISTRATION = /\b([A-Za-z_]\w*)\s*\(\s*"((?:[^"\\\n]|\\.)+)"\s*(?:\)|,\s*(\w*))/g;
const REGISTERS = /^(?:(?:simple_|low_)?add_|ADD_|(?:PIKE_)?MAP_VARIABLE|map_variable|end_class|\w*FUNC|\w*_CONST)/;
/** `PIKECLASS Fd`, `#cmod_define PIKE_NAME AES`, and the documentation's own `@class` and `**! submodule`. */
const NAMED = /^\s*(?:(PIKECLASS|#cmod_define\s+PIKE_NAME)|\/?\*[*!\s]*(?:@|!\s*)(class|module|submodule))\s+([A-Za-z_]\w*)/;
/** `DECLARE_ERROR(bad_argument, BadArgument, …` makes the class `BadArgumentError`. */
const ERROR_CLASS = /^DECLARE_(?:PURE_)?ERROR\s*\(\w+,\s*(\w+)/;
const TYPE_WORDS = new Set(["array", "mapping", "multiset", "function", "object", "program", "int", "string", "type", "float"]);

export type DeclarationKind = "registration" | "class" | "module";
export interface SourceDeclaration {
  name: string;
  line: number;
  kind: DeclarationKind;
  /** What makes the declaration: the macro, or `document` for a comment. */
  by: string;
  /** The C function that is registered. */
  target?: string;
}

/** A position Pike gives, below `src/`. The build of 8.0.1956 was in `grubba/src/Pike-Dist/src/`. */
export function sourcePosition(defined: string): { path: string | null; line: number | null } {
  const [, path, line] = /^(?:.*\/)?(src\/.*?)(?::(\d+))?$/.exec(defined) ?? [];
  return { path: path ?? null, line: Number(line) || null };
}

export class SourceTree {
  // Bounded by the files of one Pike release.
  private readonly texts = new Map<string, string>();
  private readonly split = new Map<string, string[]>();
  private readonly declared = new Map<string, SourceDeclaration[]>();
  readonly files: string[];

  constructor(readonly root: string) {
    this.files = readdirSync(join(root, "src"), { recursive: true, encoding: "utf8" })
      .map(file => `src/${file}`)
      .filter(file => /\.(?:c|cmod|h|H|list)$/.test(file) && !/^src\/(?:test|win32)/.test(file))
      .sort();
  }

  text(file: string): string {
    let text = this.texts.get(file);
    if (text === undefined) {
      text = readFileSync(join(this.root, file), "latin1");
      this.texts.set(file, text);
    }
    return text;
  }

  lines(file: string): string[] {
    let lines = this.split.get(file);
    if (!lines) {
      lines = this.text(file).split("\n");
      this.split.set(file, lines);
    }
    return lines;
  }

  /** The line, or a direct neighbour, that has the name on it. AutoDoc gives the first line of a long declaration. */
  lineNaming(file: string, line: number, name: string): number | null {
    for (const at of [line, line + 1, line - 1]) if (this.names(file, at, name)) return at;
    return null;
  }

  names(file: string, line: number, name: string): boolean {
    const text = this.lines(file)[line - 1] ?? "";
    const at = text.indexOf(name);
    return at >= 0 && !/\w/.test(text[at + name.length] ?? "") || text.split(/[^\w`]+/).includes(name);
  }

  declarations(file: string): SourceDeclaration[] {
    let found = this.declared.get(file);
    if (!found) {
      found = file.endsWith(".list") ? scanList(this.lines(file)) : scan(this.lines(file));
      this.declared.set(file, found);
    }
    return found;
  }
}

/** The error numbers of `system` are a list, from which the build makes the code that registers them. */
function scanList(lines: string[]): SourceDeclaration[] {
  return lines.flatMap((text, index) => /^\w+$/.test(text) ? [{ name: text, line: index + 1, kind: "registration" as const, by: "list" }] : []);
}

function scan(lines: string[]): SourceDeclaration[] {
  const found: SourceDeclaration[] = [];
  for (const [index, text] of lines.entries()) {
    const line = index + 1;
    const named = NAMED.exec(text);
    if (named) found.push({ name: named[3], line, kind: named[2]?.endsWith("module") ? "module" : "class", by: named[1] ? "PIKECLASS" : "document" });
    const errorClass = ERROR_CLASS.exec(text);
    if (errorClass) found.push({ name: `${errorClass[1]}Error`, line, kind: "class", by: "DECLARE_ERROR" });
    for (const [, macro, quoted, target] of text.matchAll(REGISTRATION)) {
      if (!REGISTERS.test(macro) || /ERROR/.test(macro)) continue;
      const name = quoted.replace(/\\(.)/g, "$1");
      found.push({ name, line, by: macro, target, kind: macro === "end_class" || macro === "add_program_constant" ? "class" : "registration" });
    }
    const pikeName = /^\s*PIKE(?:FUN|VAR)\b/.test(text) ? pikeDeclarationName(lines, index) : null;
    if (pikeName) found.push({ ...pikeName, kind: "registration", by: "PIKEFUN" });
  }
  return found;
}

/** The name a `PIKEFUN` or `PIKEVAR` declares, which can be some lines below the word. */
function pikeDeclarationName(lines: string[], start: number): { name: string; line: number } | null {
  const isVariable = lines[start].includes("PIKEVAR");
  let depth = 0;
  let last: { name: string; line: number } | null = null;
  // Bounded: a header has a few lines.
  for (let index = start; index < Math.min(lines.length, start + 12); index++) {
    const text = index === start ? lines[index].replace(/PIKE(?:FUN|VAR)/, match => " ".repeat(match.length)) : lines[index];
    for (const [token] of text.matchAll(/`[-+*/%&|^<>=!~()[\]]+|`?\w+|[^\s\w]/g)) {
      if (token === "(") {
        if (!isVariable && depth === 0 && last && !TYPE_WORDS.has(last.name)) return last;
        depth++;
      } else if (token === ")") depth--;
      else if (depth === 0) {
        if (isVariable && (token === ";" || token === "flags")) return last;
        if (/^[`\w]/.test(token)) last = { name: token, line: index + 1 };
      }
    }
  }
  return null;
}

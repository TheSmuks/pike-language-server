/**
 * The names on a line that a macro of the same file replaces. What Pike says
 * about the text of a macro has the line where the macro is used.
 */

import { maskLiteralsAndComments } from "../util/maskLiterals";

const DEFINITION = /^[ \t]*#[ \t]*define[ \t]+(\w+)((?:\\\r?\n|.)*)/gm;

export interface MacroUse { start: number; end: number; /** The text that replaces the name. */ text: string }

export class MacroUses {
  private readonly texts = new Map<string, string>();
  private readonly code: string[];

  constructor(lines: string[]) {
    const source = lines.join("\n");
    for (const [, name, text] of source.matchAll(DEFINITION)) this.texts.set(name, text);
    this.code = this.texts.size > 0 ? maskLiteralsAndComments(source).split("\n") : [];
  }

  /** The uses on a line, from left to right. */
  on(row: number): MacroUse[] {
    const line = this.code[row] ?? "";
    if (/^\s*#/.test(line)) return [];
    return [...line.matchAll(/\w+/g)].flatMap(({ 0: name, index: start }) => {
      const text = this.texts.get(name);
      return text === undefined ? [] : [{ start, end: start + name.length, text }];
    });
  }
}

export const NO_MACROS = new MacroUses([]);

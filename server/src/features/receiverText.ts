/**
 * The expression before a `->` or `.`, read from the text.
 *
 * A sweep asks for the receivers of one name in every file that spells it.
 * Parsing those files for it took 37 of the 52 seconds that 400 references
 * queries on Roxen needed, and each receiver is one short chain: `x`, `f()->b`,
 * `RXML.Type`, `list[0]`.
 */

import type { Location } from "./symbolTable";
import { PIKE_KEYWORDS } from "./pikeKeywords";

/** Strings, characters and comments: where a bracket or an arrow means nothing. */
const OPAQUE = /"(?:\\[\s\S]|[^"\\])*"|'(?:\\'|\\[^']+|[^'\\])'|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;

/** The text with a filler for what is opaque, every offset and line kept. */
export function codeOf(text: string): string {
  return text.replace(OPAQUE, match => match.replace(/[^\n]/g, match.startsWith("/") ? " " : "0"));
}

/** Keywords whose parentheses hold a condition, not an operand. */
const BEFORE_CONDITION: ReadonlySet<string> = new Set(["if", "while", "for", "foreach", "switch"]);

/** After a name: `= x`, `+= x`, or `, y] = x`. A subscript `list[name] = x` looks the same. */
const ASSIGNMENT = /^\s*(?:(?:[-+*/%&|^]|<<|>>)?=(?!=)|[^;(){}]*\]\s*=(?!=))/;

/** Keywords that can stand before `::`. */
const SCOPE_KEYWORDS: ReadonlySet<string> = new Set(["predef", "global", "local"]);

/** Steps back through one chain: names, operators and bracketed groups. */
const LINKS_MAX = 100;
/** How far back the call around a place is looked for. */
const CALL_CHARS_MAX = 2000;
/** How far the end of `[a, b, c] = x` is looked for. */
const LIST_CHARS_MAX = 300;

export class ReceiverSource {
  private readonly code: string;
  private readonly lineStarts = [0];

  constructor(private readonly text: string) {
    this.code = codeOf(text);
    for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) this.lineStarts.push(at + 1);
  }

  /** Where `[…]` holds only the string `name`: `x["name"]` reads the member `name` of an object. */
  indexesOf(name: string): Location[] {
    const places: Location[] = [];
    for (const [line, start] of this.lineStarts.entries()) {
      const text = this.text.slice(start, this.lineStarts[line + 1] ?? this.text.length);
      if (!text.includes(`"${name}"`)) continue;
      for (const match of text.matchAll(new RegExp(`\\[\\s*(?="${name}"\\s*\\])`, "g"))) {
        const character = match.index + match[0].length;
        if (this.code[start + match.index] === "[") places.push({ line, character });
      }
    }
    return places;
  }

  /** What the member written at `member` is asked of, or null when it is more than a chain. */
  before(member: Location): string | null {
    const end = this.beforeOperator(this.offsetOf(member), /(?:->\??|\?->|\.|\[)$/);
    if (end === null) return null;
    const start = this.chainStart(end);
    return start === null ? null : this.text.slice(start, end);
  }

  /** Does the place that spells `name` give it a value? */
  isAssigned(place: Location, name: string): boolean {
    const offset = this.offsetOf(place);
    const after = offset + name.length;
    if (ASSIGNMENT.test(this.code.slice(after, after + LIST_CHARS_MAX))) return true;
    // `foreach (values; index; name)`, with a variable declared before.
    if (!/[,;]/.test(this.code[this.skipBack(offset) - 1] ?? "")) return false;
    const open = this.groupStart(offset, 1);
    if (open === null || !/^\s*[;)]/.test(this.code.slice(after, after + LIST_CHARS_MAX))) return false;
    const end = this.skipBack(open);
    return this.code.slice(this.wordStart(end), end) === "foreach";
  }

  /** The calls whose parentheses hold a place, from the inside out, and which argument it is in. */
  callsAround(place: Location): Array<{ name: string; argument: number }> {
    const calls: Array<{ name: string; argument: number }> = [];
    let depth = 0;
    let argument = 0;
    const offset = this.offsetOf(place);
    for (let at = offset - 1; at >= Math.max(0, offset - CALL_CHARS_MAX); at--) {
      const char = this.code[at];
      if (/[)\]}]/.test(char)) depth++;
      else if (/[([{]/.test(char) && depth > 0) depth--;
      else if (depth === 0 && char === ",") argument++;
      else if (/[([{]/.test(char)) {
        const end = this.skipBack(at);
        const name = this.code.slice(this.wordStart(end), end);
        if (char === "(" && name !== "") calls.push({ name, argument });
        argument = 0;
      }
    }
    return calls;
  }

  private offsetOf({ line, character }: Location): number {
    return (this.lineStarts[line] ?? 0) + character;
  }

  /** The offset an operator that ends at `offset`, space aside, starts at. */
  private beforeOperator(offset: number, operator: RegExp): number | null {
    const end = this.skipBack(offset);
    const match = operator.exec(this.code.slice(Math.max(0, end - 3), end));
    return match ? end - match[0].length : null;
  }

  private chainStart(end: number): number | null {
    let at = end;
    for (let link = 0; link < LINKS_MAX; link++) {
      const start = this.operandStart(at);
      if (start === null) return null;
      const before = this.beforeOperator(start, /(?:->\??|\?->|::|\.)$/);
      if (before === null) return start;
      // `.Module` and `::name` start the chain themselves. `..` is a range.
      const previous = this.code.slice(0, before).trimEnd().slice(-1);
      if (previous === ".") return start;
      if (!/[\w)\]]/.test(previous) || this.endsInKeyword(before)) return before + /^\s*/.exec(this.code.slice(before, start))![0].length;
      at = before;
    }
    return null;
  }

  /** `return .Module.name`, `else ::create()`: a word that is no operand. */
  private endsInKeyword(end: number): boolean {
    const wordEnd = this.skipBack(end);
    const word = this.code.slice(this.wordStart(wordEnd), wordEnd);
    return PIKE_KEYWORDS.has(word) && !SCOPE_KEYWORDS.has(word);
  }

  /** The start of a name, or of a call, subscript or parenthesis, that ends at `end`. */
  private operandStart(end: number): number | null {
    const groups: number[] = [];
    let at = this.skipBack(end);
    while (groups.length < LINKS_MAX && /[)\]]/.test(this.code[at - 1] ?? "")) {
      const open = this.groupStart(at);
      if (open === null) return null;
      groups.unshift(open);
      at = this.skipBack(open);
    }
    const start = this.wordStart(at);
    const word = this.code.slice(start, at);
    if (word !== "" && (groups.length === 0 || !PIKE_KEYWORDS.has(word))) return start;
    // `if (a) (b)->c`, `[object(T)](b)->c`: the first group is no part of it.
    const isApart = BEFORE_CONDITION.has(word) || this.code[groups[0]] === "[";
    return (isApart && groups.length > 1 ? groups[1] : groups[0]) ?? null;
  }

  private skipBack(from: number): number {
    let at = from;
    while (at > 0 && /\s/.test(this.code[at - 1])) at--;
    return at;
  }

  private wordStart(end: number): number {
    let start = end;
    while (start > 0 && /\w/.test(this.code[start - 1])) start--;
    return start;
  }

  /** The offset of the bracket that the one before `end` closes; with depth 1, of the one `end` is in. */
  private groupStart(end: number, depthAtEnd: 0 | 1 = 0): number | null {
    let depth: number = depthAtEnd;
    for (let at = end - 1; at >= 0; at--) {
      const char = this.code[at];
      if (char === ")" || char === "]" || char === "}") depth++;
      else if (char === "(" || char === "[" || char === "{") depth--;
      if (depth === 0) return at;
    }
    return null;
  }
}

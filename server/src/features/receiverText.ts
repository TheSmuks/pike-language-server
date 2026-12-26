/**
 * The expression before a `->` or `.`, read from the text.
 *
 * A sweep asks for the receivers of one name in every file that spells it.
 * Parsing those files for it took 37 of the 52 seconds that 400 references
 * queries on Roxen needed, and each receiver is one short chain: `x`, `f()->b`,
 * `RXML.Type`, `list[0]`.
 */

import type { Location, Range } from "./symbolTable";
import { isNameCharacter } from "./identifierText";
import { PIKE_KEYWORDS } from "./pikeKeywords";
import { LRUCache } from "../util/lruCache";

/** A string, or its quote alone when nothing ends it; and the same of a comment. */
const STRING = String.raw`"(?:\\[\s\S]|[^"\\])*"|"`;
const COMMENT = String.raw`\/\*[\s\S]*?\*\/|\/\*`;
const CHARACTER_OR_LINE = String.raw`'(?:\\'|\\[^']+|[^'\\])'|\/\/[^\n]*`;

/**
 * Strings, characters and comments: where a bracket or an arrow means nothing.
 * Where one string has no end, no later one has, nor has a comment. So the end
 * is looked for once: looking again from each quote took minutes in a file with
 * a long unfinished string.
 */
export function* opaqueParts(text: string): Generator<{ token: string; index: number }> {
  let [strings, comments] = [[STRING], [COMMENT]];
  const patternFrom = (at: number): RegExp => Object.assign(new RegExp([...strings, CHARACTER_OR_LINE, ...comments].join("|"), "g"), { lastIndex: at });
  let pattern = patternFrom(0);
  // Bounded: each match starts after the last one, and the pattern changes twice at most.
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    const { 0: token, index } = match;
    if (token !== '"' && token !== "/*") {
      yield { token, index };
      continue;
    }
    if (token === '"') strings = [];
    else comments = [];
    pattern = patternFrom(index + 1);
  }
}

/** The text with a filler for what is opaque, every offset and line kept. Outside strings a backslash only continues a line. */
export function codeOf(text: string): string {
  const parts: string[] = [];
  let end = 0;
  // Bounded: each part is a part of the text.
  for (const { token, index } of opaqueParts(text)) {
    const filler = token.startsWith("/") ? " " : "0";
    // Most are on one line, and this runs over whole files.
    parts.push(text.slice(end, index), token.includes("\n") ? token.replace(/[^\n]/g, filler) : filler.repeat(token.length));
    end = index + token.length;
  }
  parts.push(text.slice(end));
  return parts.join("").replaceAll("\\", " ");
}

/** Keywords whose parentheses hold a condition, not an operand. */
const BEFORE_CONDITION: ReadonlySet<string> = new Set(["if", "while", "for", "foreach", "switch"]);

/** After a name: `= x`, `+= x`, or `, y] = x`. A subscript `list[name] = x` looks the same. */
const ASSIGNMENT = /^\s*(?:(?:[-+*/%&|^]|<<|>>)?=(?!=)|[^;(){}]*\]\s*=(?!=))/;

/** Keywords that can stand before `::`. */
const SCOPE_KEYWORDS: ReadonlySet<string> = new Set(["predef", "global", "local"]);

/** Steps back through one chain: names, operators and bracketed groups. */
const LINKS_MAX = 100;
/** How far back the call around a place is looked for, and forward the end of an assigned value. */
const CALL_CHARS_MAX = 2000;
/** How far the end of `[a, b, c] = x` is looked for. */
const LIST_CHARS_MAX = 300;

export interface NameInString {
  at: Location;
  /** The string is the name and nothing else. */
  isWhole: boolean;
  /** Alone in brackets: `x["name"]`. */
  isIndex: boolean;
}

/** One argument of a call, and where the name that is called stands. */
export interface CallArgument { name: string; argument: number; at: Location }

export class ReceiverSource {
  readonly code: string;
  private readonly lineStarts = [0];
  private readonly patterns = new Map<RegExp, boolean>();

  constructor(readonly text: string) {
    this.code = codeOf(text);
    for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) this.lineStarts.push(at + 1);
  }

  /** The strings that hold `name` as a word. In `x["name"]` it is an index, and may read the member `name`. */
  stringsWith(name: string): NameInString[] {
    const found: NameInString[] = [];
    const { text, code } = this;
    // A name in code is itself in the code, and one in a comment is blank.
    for (let start = text.indexOf(name); start >= 0; start = text.indexOf(name, start + 1)) {
      const end = start + name.length;
      if (code[start] !== "0" || isNameCharacter(text[start - 1] ?? " ") || isNameCharacter(text[end] ?? " ")) continue;
      const isWhole = text[start - 1] === '"' && text[start - 2] !== "\\" && text[end] === '"';
      const at = this.locationOf(start);
      found.push({ at, isWhole, isIndex: isWhole && this.isIndex(at, name.length) });
    }
    return found;
  }

  /** Is the name at the place, or the string that is it, all that stands in brackets: `x[name]`, `x["name"]`? */
  isIndex(place: Location, length: number): boolean {
    return this.isBetween(place, length, /\[/, /^\s*\]/);
  }

  /** The call that the name at the place, or the string that is it, is an argument of, and nothing with it. */
  argumentAt(place: Location, length: number): CallArgument | null {
    if (!this.isBetween(place, length, /[(,]/, /^\s*[,)]/)) return null;
    const open = this.openBefore(this.offsetOf(place));
    return open !== null && this.code[open] === "(" ? this.callsAround(place)[0] ?? null : null;
  }

  private isBetween(place: Location, length: number, before: RegExp, after: RegExp): boolean {
    const offset = this.offsetOf(place);
    const quote = this.text[offset - 1] === '"' ? 1 : 0;
    return before.test(this.code[this.skipBack(offset - quote) - 1] ?? "") && after.test(this.code.slice(offset + length + quote));
  }

  /** The offset of the bracket that a place is in. */
  openBefore(offset: number): number | null {
    let depth = 0;
    for (let at = offset - 1; at >= Math.max(0, offset - CALL_CHARS_MAX); at--) {
      if (/[)\]}]/.test(this.code[at])) depth++;
      else if (/[([{]/.test(this.code[at]) && depth-- === 0) return at;
    }
    return null;
  }

  hasCode(pattern: RegExp): boolean {
    const known = this.patterns.get(pattern) ?? pattern.test(this.code);
    this.patterns.set(pattern, known);
    return known;
  }

  /** Where the pattern, which is global, matches in the code. */
  placesOf(pattern: RegExp): Location[] {
    return [...this.code.matchAll(pattern)].map(({ index }) => this.locationOf(index));
  }

  /** The text of a range, or all of it. */
  textIn(range?: Range): string {
    return range ? this.text.slice(this.offsetOf(range.start), this.offsetOf(range.end)) : this.text;
  }

  /** The code of a line up to a place, with the lines before it that end in a backslash; no more than says what directive it is. */
  lineBefore(offset: number): string {
    let { line } = this.locationOf(offset);
    for (let back = 0; back < LINKS_MAX && line > 0 && /\\\r?\n$/.test(this.text.slice(Math.max(0, this.lineStarts[line] - 3), this.lineStarts[line])); back++) line--;
    const start = this.lineStarts[line];
    return this.code.slice(start, Math.min(offset, start + LIST_CHARS_MAX)).replace(/\r?\n/g, " ");
  }

  /** What the member written at `member`, as in `x->name` or `x["name"]`, is asked of, or null when it is more than a chain. */
  before(member: Location): string | null {
    const offset = this.offsetOf(member);
    const end = this.beforeOperator(this.text[offset - 1] === '"' ? offset - 1 : offset, /(?:->\??|\?->|\.|\[)$/);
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

  /** What `name = …` at the place assigns, or null when it does not, or in another way (`+=`). */
  assignedAt(place: Location, name: string): string | null {
    const after = this.offsetOf(place) + name.length;
    const operator = /^\s*=(?!=)/.exec(this.code.slice(after, after + LIST_CHARS_MAX));
    if (!operator) return null;
    const start = after + operator[0].length;
    let depth = 0;
    for (let at = start; at < Math.min(this.code.length, start + CALL_CHARS_MAX); at++) {
      const char = this.code[at];
      if (depth === 0 && /[;,)\]}]/.test(char)) return this.text.slice(start, at).trim() || null;
      if (/[([{]/.test(char)) depth++;
      else if (/[)\]}]/.test(char)) depth--;
    }
    return null;
  }

  /** The calls whose parentheses hold a place, from the inside out, and which argument it is in. */
  callsAround(place: Location): CallArgument[] {
    const calls: CallArgument[] = [];
    let depth = 0;
    let argument = 0;
    const offset = this.offsetOf(place);
    for (let at = offset - 1; at >= Math.max(0, offset - CALL_CHARS_MAX); at--) {
      const char = this.code[at];
      const isOpening = char === "(" || char === "[" || char === "{";
      if (char === ")" || char === "]" || char === "}") depth++;
      else if (depth > 0) depth -= isOpening ? 1 : 0;
      else if (char === ",") argument++;
      else if (isOpening) {
        const name = char === "(" ? this.calledBefore(at) : "";
        if (name !== "") calls.push({ name, argument, at: this.locationOf(this.skipBack(at) - name.length) });
        argument = 0;
      }
    }
    return calls;
  }

  /** The name, or the function form of `->` or `[]`, that stands before a parenthesis. */
  private calledBefore(open: number): string {
    const end = this.skipBack(open);
    return /`(?:->|\[\])=?$/.exec(this.code.slice(Math.max(0, end - 4), end))?.[0] ?? this.code.slice(this.wordStart(end), end);
  }

  offsetOf({ line, character }: Location): number {
    return (this.lineStarts[line] ?? 0) + character;
  }

  locationOf(offset: number): Location {
    // The last line that starts at or before the offset.
    let line = 0;
    for (let high = this.lineStarts.length - 1; line < high;) {
      const middle = Math.ceil((line + high) / 2);
      if (this.lineStarts[middle] <= offset) line = middle;
      else high = middle - 1;
    }
    return { line, character: offset - this.lineStarts[line] };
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
      if (!(/[)\]]/.test(previous) || isNameCharacter(previous)) || this.endsInKeyword(before)) return before + /^\s*/.exec(this.code.slice(before, start))![0].length;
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
    while (start > 0 && isNameCharacter(this.code[start - 1])) start--;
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

/** Characters of source text that stay masked between queries: the files of a large workspace that spell one name. */
const KEPT_CHARS_MAX = 8_000_000;
const kept = new LRUCache<ReceiverSource>({
  maxEntries: 500, maxBytes: KEPT_CHARS_MAX, estimateSize: ({ text }) => text.length,
});

/**
 * The source of a file with this text, masked once as long as it is in use.
 * The text decides, so an edited or saved file needs no invalidation.
 */
export function receiverSourceOf(uri: string, text: string): ReceiverSource {
  const known = kept.get(uri);
  if (known?.text === text) return known;
  const source = new ReceiverSource(text);
  kept.set(uri, source);
  return source;
}

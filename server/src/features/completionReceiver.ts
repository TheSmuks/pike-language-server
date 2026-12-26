/**
 * The member access a caret is in, read backwards from the caret.
 *
 * While `make()->` is typed the code around it does not parse, and the tree
 * then holds the receiver in pieces or as part of the next statement. The text
 * before the operator is complete, though, and a receiver is only a chain of
 * names, calls and indexings. The tree is asked one thing: where strings and
 * comments are, which it knows in broken code too.
 */

import type { Node } from "web-tree-sitter";

export interface MemberAccess {
  operator: "dot" | "arrow";
  /** The expression before the operator, or null when nothing there has members. */
  receiver: string | null;
  /** Where the receiver starts in the source. */
  start: number;
}

/** Steps read backwards for one receiver: a name, a bracket or an operator each. */
const STEPS_MAX = 4_000;

/** `..` is a range, and has no members after it. */
const OPERATOR = /(?:->\?|\?->|->|(?<!\.)\.|::)$/;

const CLOSER: Readonly<Record<string, string | undefined>> = { "(": ")", "[": "]", "{": "}", "<": ">" };

/** The statements that begin with a condition or a list in brackets. */
const HEADER = /^(?:if|while|for|foreach|switch)$/;

/** Words that a parenthesis can follow without being called. */
const KEYWORDS: ReadonlySet<string> = new Set(["return", "if", "while", "for", "foreach", "switch", "case", "else", "do", "in"]);

/** The member access at an offset of `source`, whose tree is `root`, or null when it is in none. */
export function memberAccessAt(root: Node, source: string, offset: number): MemberAccess | null {
  const reader = new BackwardReader(root, source);
  // A caret between the characters of `->` counts as after it.
  const caret = source.startsWith("->", offset - 1) ? offset + 1 : offset;
  reader.at = caret - wordBefore(source, caret).length;
  const operator = reader.operator();
  if (operator === null || operator === "::") return null;
  const end = reader.at;
  const start = receiverStart(reader);
  const text = source.slice(start ?? end, end);
  return {
    operator: operator === "." ? "dot" : "arrow",
    receiver: start === null ? null : text.trim(),
    start: end - text.trimStart().length,
  };
}

/** The rest of a line that ends the expression: nothing, or the brackets an editor closed by itself, and perhaps a block's `{`. */
const LINE_REST = /^((?:[^\S\n]|[)\]]|[}>](?=[)\]]))*)((?:\{[^\S\n]*)?)(?:\/\/[^\n]*)?(?:\n|$)/;

const BLANKS = /^(?:\s|\/\/[^\n]*|\/\*[^]*?\*\/)*/;

/** What no statement begins with, so that nothing below is the body of an `if (…)`. */
const BODYLESS = /^(?:$|[}#]|(?:case|default|else)\b)/;

/** An operator or comma on a later line, which goes on with the expression above. */
const CONTINUATION = /^(?:[,?*%&|^=<>]|!=|\/(?![/*])|\+(?!\+)|-(?!-)|:(?!:))/;

/** Strings and comments, also those without an end, then the characters that open, close or end something. */
const BRACKETS = /"(?:[^"\\]|\\[^])*"?|'(?:[^'\\\n]|\\[^])*'?|\/\/[^\n]*|\/\*[^]*?(?:\*\/|$)|>(?=\))|[()[\]{};]/g;

/** Characters read below the caret for the brackets that end there. */
const BELOW_CHARS_MAX = 20_000;

/**
 * `source` with the expression at an offset finished: a name after a bare
 * operator, and at the end of a line's code the brackets still open and a `;`. Without
 * them `if (id->` makes the parser lose the function around it, and with it the
 * type of `id`. The brackets an editor closed after the caret are written anew
 * with the others. Nothing before the offset moves.
 */
export function finishedSource(root: Node, source: string, offset: number): string {
  const named = source.slice(0, offset) + (wordBefore(source, offset) === "" ? "x" : "");
  const rest = LINE_REST.exec(source.slice(offset, source.indexOf("\n", offset) + 1 || undefined));
  if (!rest) return withBody(named, source.slice(offset));
  const after = source.slice(offset + rest[1].length);
  const below = source.slice(offset + rest[0].length);
  const next = below.replace(BLANKS, "");
  const reader = new BackwardReader(root, source);
  reader.at = offset;
  const { closers, unended, header } = reader.openBrackets();
  if (rest[2] !== "") return named + closers.join("") + after;
  const belowCount = closedBelow(below, closers);
  const isContinued = CONTINUATION.test(next);
  if (belowCount === 0 && !isContinued) return named + closers.join("") + unended + statementEnd(header, next) + after;
  const comma = isContinued || /^[)\]}>]/.test(next) ? "" : ",";
  return named + closers.slice(0, closers.length - belowCount).join("") + comma + after;
}

/** How many of the open brackets the text below closes, before its first statement ends or its first block begins. */
function closedBelow(below: string, closers: string[]): number {
  let count = 0;
  let depth = 0;
  for (const { 0: token, index } of below.slice(0, BELOW_CHARS_MAX).matchAll(BRACKETS)) {
    if (/^["'/]/.test(token)) continue;
    if (depth === 0 && /[;{]/.test(token)) break;
    if (/[([{]/.test(token)) depth++;
    else if (/[)\]}>]/.test(token) && depth > 0) depth -= token === ">" ? 0 : 1;
    else if (count === closers.length || !closers.some(closer => closer.endsWith(token))) break;
    // Only the `}` of `({ … })` is no block's.
    else if (token === "}" && !/^\s*\)/.test(below.slice(index + 1, index + 200))) break;
    else count++;
  }
  return count;
}

const EMPTY_BLOCK = "{}";

/** What ends a statement whose brackets are closed, before what stands on the lines below. */
function statementEnd(header: string | null, next: string): string {
  if (header === "switch") return next[0] === EMPTY_BLOCK[0] ? "" : EMPTY_BLOCK;
  // The next statement is the body of `while (id->)`, and what it assigns counts.
  return header !== null && !BODYLESS.test(next) ? "" : ";";
}

/** `if (id->, 1)` at the end of a block, where the statement after it is not typed yet. */
function withBody(named: string, rest: string): string {
  const lineLength = rest.includes("\n") ? rest.indexOf("\n") : rest.length;
  const line = rest.slice(0, lineLength);
  const isBodyless = line.trimEnd().endsWith(")") && BODYLESS.test(rest.slice(lineLength).replace(BLANKS, ""));
  return `${named}${line}${isBodyless ? ";" : ""}${rest.slice(lineLength)}`;
}

/** What closes the brackets open at an offset, up to the statement's start. */
export function openBracketsBefore(root: Node, source: string, offset: number): string {
  const reader = new BackwardReader(root, source);
  reader.at = offset;
  const { closers, unended } = reader.openBrackets();
  return closers.join("") + unended;
}

/** Where the chain of names, calls and indexings that ends at the reader starts. */
function receiverStart(reader: BackwardReader): number | null {
  for (let step = 0; step < STEPS_MAX; step++) {
    const literal = reader.string();
    if (literal !== null) return literal;
    if (reader.closing()) {
      const start = reader.at;
      // What stands before the bracket is called or indexed; without it, this is `(expr)`.
      if (!reader.endsOperand() || reader.isAfterCondition()) return start;
      continue;
    }
    const name = reader.word();
    if (name === "" || /^\d/.test(name)) return null;
    const start = reader.at;
    const operator = reader.operator();
    if (operator === null) return start;
    if (reader.endsOperand()) continue;
    // `.Module` of the file's directory, or `::inherited`; `->name` alone is nothing.
    return operator.startsWith("-") || operator.startsWith("?") ? null : reader.at;
  }
  return null;
}

/** What `for (` and `foreach (` need besides their `)`, when this many `,` or `;` are typed. */
function missingParts(keyword: string | null, separators: number): string {
  if (keyword === "for") return ";".repeat(Math.max(0, 2 - separators));
  return keyword === "foreach" && separators === 0 ? ", x" : "";
}

function wordBefore(source: string, end: number): string {
  let start = end;
  while (start > 0 && /\w/.test(source[start - 1])) start--;
  return source.slice(start, end);
}

/** Reads code from a position towards the start, past blanks and comments. */
class BackwardReader {
  at = 0;
  /** For each place behind a closing bracket that was read: where its opening one stands, or null when it has none. */
  private readonly openers = new Map<number, number | null>();
  constructor(private readonly root: Node, private readonly source: string) {}

  /**
   * The string or comment that the character before `end` is in. Nothing is
   * inside one in the tree, so its parents are not asked: the parser looks for
   * each of them from the root, and a chain of 800 `else if` is that deep.
   */
  private literalBefore(end: number): Node | null {
    const node = this.root.descendantForIndex(end - 1, end);
    return node && /^(string_literal|char_literal|.*comment)$/.test(node.type) ? node : null;
  }

  private skipBlanks(): void {
    for (let step = 0; step < STEPS_MAX; step++) {
      const end = this.at;
      while (this.at > 0 && /\s/.test(this.source[this.at - 1])) this.at--;
      // The tree is asked only where a comment can end: at a line's end or a `*/`.
      const canEndComment = this.source.slice(this.at, end).includes("\n") || this.source.startsWith("*/", this.at - 2);
      const literal = canEndComment && this.at > 0 ? this.literalBefore(this.at) : null;
      if (!literal?.type.endsWith("comment")) return;
      this.at = literal.startIndex;
    }
  }

  /** The operator before the position, which then moves before it. */
  operator(): string | null {
    const end = this.at;
    this.skipBlanks();
    const operator = OPERATOR.exec(this.source.slice(Math.max(0, this.at - 3), this.at))?.[0];
    if (operator === undefined) { this.at = end; return null; }
    this.at -= operator.length;
    return operator;
  }

  word(): string {
    this.skipBlanks();
    const word = wordBefore(this.source, this.at);
    this.at -= word.length;
    return word;
  }

  /** Where the string that ends here starts, or null. */
  string(): number | null {
    this.skipBlanks();
    const literal = /["']/.test(this.source[this.at - 1] ?? "") ? this.literalBefore(this.at) : null;
    return literal && literal.endIndex === this.at ? literal.startIndex : null;
  }

  /** Move before the bracket that the closing one here belongs to. */
  closing(): boolean {
    this.skipBlanks();
    if (!/[)\]}]/.test(this.source[this.at - 1] ?? "")) return false;
    const opener = this.openerOf(this.at);
    if (opener === null) return false;
    this.at = opener;
    return true;
  }

  /**
   * Where the bracket opens that closes before `end`. Reads back once for all
   * the brackets on the way: `))))` without a `(` is not read again for each.
   */
  private openerOf(end: number): number | null {
    const known = this.openers.get(end);
    if (known !== undefined) return known;
    // Each reading adds no more than its steps. What is forgotten is read again.
    if (this.openers.size > STEPS_MAX) this.openers.clear();
    const { at } = this;
    const unopened: number[] = [];
    for (let step = 0; step < STEPS_MAX && this.at > 0; step++) {
      this.skipBlanks();
      const character = this.source[this.at - 1] ?? "";
      const literal = /["']/.test(character) ? this.literalBefore(this.at) : null;
      if (literal) { this.at = literal.startIndex; continue; }
      if (/\w/.test(character)) { this.word(); continue; }
      if (/[)\]}]/.test(character)) unopened.push(this.at);
      this.at--;
      if (!/[([{]/.test(character)) continue;
      const closer = unopened.pop();
      if (closer !== undefined) this.openers.set(closer, this.at);
      if (unopened.length === 0) break;
    }
    for (const closer of unopened) this.openers.set(closer, null);
    this.at = at;
    return this.openers.get(end) ?? null;
  }

  /**
   * What closes the brackets open here, up to the statement's start, the inner
   * ones first, and the word before the outermost, when it is `if`, `while` …
   * and a body follows.
   */
  openBrackets(): { closers: string[]; unended: string; header: string | null } {
    const closers: string[] = [];
    let unended = ""; // What the current brackets need before they close.
    let header: string | null = null;
    let colons = 0; // After the place that is looked at, in the same brackets.
    let separators = 0; // `,` and `;`, counted the same way.
    for (let step = 0; step < STEPS_MAX && this.at > 0; step++) {
      if (this.closing()) continue;
      const start = this.string();
      if (start !== null) { this.at = start; continue; }
      if (this.word() !== "" || this.at === 0) continue;
      const character = this.source[--this.at];
      const isLiteral = this.source[this.at - 1] === "(";
      if (character === "}" || (character === "{" && !isLiteral)) break;
      if (character === ";" && !this.isInForHeader()) break;
      const isArrow = this.source.startsWith("?->", this.at) || this.source.startsWith("->?", this.at - 2);
      // `a ? b->` still needs its other side.
      if (character === ":") colons++;
      else if (character === "?" && !isArrow && --colons < 0) { unended += ":0"; colons = 0; }
      if (character === ";" || character === ",") separators++;
      const closer = character === "<" && !isLiteral ? undefined : CLOSER[character];
      if (closer === undefined) continue;
      const keyword = character === "(" ? this.keywordBefore() : null;
      closers.push(unended + missingParts(keyword, separators) + closer);
      unended = "";
      header = keyword;
      colons = separators = 0;
    }
    return { closers, unended, header };
  }

  /** The word of the statement whose `(` ends here, or null. Does not move. */
  private keywordBefore(): string | null {
    const end = this.at;
    const word = this.word();
    this.at = end;
    return HEADER.test(word) ? word : null;
  }

  /** Whether the `;` here parts a `for (a; b; c)` and ends no statement. Does not move. */
  private isInForHeader(): boolean {
    const end = this.at;
    let keyword: string | null = null;
    let semicolons = 1;
    for (let step = 0; step < STEPS_MAX && this.at > 0 && semicolons <= 2; step++) {
      if (this.closing()) continue;
      const start = this.string();
      if (start !== null) { this.at = start; continue; }
      if (this.word() !== "" || this.at === 0) continue;
      const character = this.source[--this.at];
      if (character === "(") keyword = this.keywordBefore();
      if (/[(){}[\]]/.test(character)) break;
      if (character === ";") semicolons++;
    }
    this.at = end;
    return keyword === "for" || keyword === "foreach";
  }

  /** Whether this is after the `)` of `if (x)`, which nothing calls. Does not move. */
  isAfterCondition(): boolean {
    const end = this.at;
    const isAfter = this.source[end - 1] === ")" && this.closing() && HEADER.test(this.word());
    this.at = end;
    return isAfter;
  }

  /** Whether a name, a call or a string that can have members ends here. */
  endsOperand(): boolean {
    this.skipBlanks();
    const word = wordBefore(this.source, this.at);
    return word === "" ? /[)\]"]/.test(this.source[this.at - 1] ?? "") : !KEYWORDS.has(word);
  }
}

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

const CLOSER = { "(": ")", "[": "]", "{": "}" } as const;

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

/**
 * `source` with the expression at an offset finished: a name after a bare
 * operator, and at the end of a line's code the brackets still open and a `;`. Without
 * them `if (id->` makes the parser lose the function around it, and with it the
 * type of `id`. Nothing before the offset moves.
 */
export function finishedSource(root: Node, source: string, offset: number): string {
  const name = wordBefore(source, offset) === "" ? "x" : "";
  const isLineEnd = /^[^\S\n]*(?:\/\/[^\n]*)?(?:\n|$)/.test(source.slice(offset, source.indexOf("\n", offset) + 1 || undefined));
  if (!isLineEnd) return source.slice(0, offset) + name + source.slice(offset);
  return `${source.slice(0, offset)}${name}${openBracketsBefore(root, source, offset)};${source.slice(offset)}`;
}

/** What closes the brackets open at an offset, up to the statement's start. */
export function openBracketsBefore(root: Node, source: string, offset: number): string {
  const reader = new BackwardReader(root, source);
  reader.at = offset;
  return reader.openBrackets();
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

function wordBefore(source: string, end: number): string {
  let start = end;
  while (start > 0 && /\w/.test(source[start - 1])) start--;
  return source.slice(start, end);
}

/** Reads code from a position towards the start, past blanks and comments. */
class BackwardReader {
  at = 0;
  constructor(private readonly root: Node, private readonly source: string) {}

  /** The string or comment that the character before `end` is in. */
  private literalBefore(end: number): Node | null {
    let node: Node | null = this.root.descendantForIndex(end - 1, end);
    while (node && !/^(string_literal|char_literal|.*comment)$/.test(node.type)) node = node.parent;
    return node;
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
    const end = this.at;
    let depth = 0;
    for (let step = 0; step < STEPS_MAX && this.at > 0; step++) {
      this.skipBlanks();
      const character = this.source[this.at - 1] ?? "";
      const literal = /["']/.test(character) ? this.literalBefore(this.at) : null;
      if (literal) { this.at = literal.startIndex; continue; }
      if (/\w/.test(character)) { this.word(); continue; }
      this.at--;
      if (/[)\]}]/.test(character)) depth++;
      else if (/[([{]/.test(character) && --depth === 0) return true;
    }
    this.at = end;
    return false;
  }

  /** What closes the brackets open here, up to the statement's start. */
  openBrackets(): string {
    let closers = "";
    let colons = 0; // After the place that is looked at, in the same brackets.
    for (let step = 0; step < STEPS_MAX && this.at > 0; step++) {
      if (this.closing()) continue;
      const start = this.string();
      if (start !== null) { this.at = start; continue; }
      if (this.word() !== "" || this.at === 0) continue;
      const character = this.source[--this.at];
      const isLiteral = this.source[this.at - 1] === "(";
      if (character === ";" || character === "}" || (character === "{" && !isLiteral)) break;
      const isArrow = this.source.startsWith("?->", this.at) || this.source.startsWith("->?", this.at - 2);
      // `a ? b->` still needs its other side.
      if (character === ":") colons++;
      else if (character === "?" && !isArrow && --colons < 0) { closers += ":0"; colons = 0; }
      if (character === "(" || character === "[" || character === "{") { closers += CLOSER[character]; colons = 0; }
      else if (character === "<" && isLiteral) closers += ">";
    }
    return closers;
  }

  /** Whether this is after the `)` of `if (x)`, which nothing calls. Does not move. */
  isAfterCondition(): boolean {
    const end = this.at;
    const isAfter = this.source[end - 1] === ")" && this.closing() && /^(?:if|while|for|foreach|switch)$/.test(this.word());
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

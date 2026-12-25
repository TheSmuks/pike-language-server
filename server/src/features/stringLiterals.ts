/**
 * The strings of a Pike text, as Pike reads them: `"dog" ".pike"` is one
 * string, and `"dog\56pike"` says `dog.pike`. `"dog" + ".pike"` is put together
 * when the program runs, and says the same.
 */

import { opaqueParts, ReceiverSource } from "./receiverText";

/** Between two strings that Pike joins; comments are blank in the masked code. */
const JOINT = /^\s*(?:(\+)\s*)?#?$/;
/** How far apart they can be. */
const JOINT_CHARS_MAX = 500;

/** Checked with 8.0.1116: octal, `\x` and `\d` take every digit that follows, `\u` four and `\U` eight. */
const ESCAPE = /\\(?:([0-7]+)|x([\da-fA-F]+)|d(\d+)|u([\da-fA-F]{4})|U([\da-fA-F]{8})|\r?\n|([\s\S]))/g;
const CONTROL: Readonly<Record<string, string>> = { n: "\n", t: "\t", r: "\r", a: "\x07", b: "\b", e: "\x1b", f: "\f", v: "\v" };
const CODE_POINT_MAX = 0x10ffff;

interface Piece { start: number; raw: string; value: string }

export class StringLiteral {
  /** Put together with `+`. */
  isSum = false;
  private readonly pieces: Piece[] = [];
  private joined: string | null = null;

  constructor(readonly start: number, public end: number) {}

  add(start: number, raw: string, end: number): void {
    this.pieces.push({ start, raw, value: decoded(raw) });
    this.end = end;
    this.joined = null;
  }

  get value(): string {
    return this.joined ??= this.pieces.length === 1 ? this.pieces[0].value : this.pieces.map(({ value }) => value).join("");
  }

  /** Where the characters from `from` to `to` of the value are written, and whether they are written just so. */
  placeOf(from: number, to: number): { offset: number; isPlain: boolean } {
    let before = 0;
    // Bounded: a literal is not added to any more once it is given away.
    for (const { start, raw, value } of this.pieces) {
      const at = from - before;
      before += value.length;
      if (from >= before) continue;
      if (raw === value) return { offset: start + at, isPlain: to <= before };
      // An escape right before could take the first letters of another name: `\56` and `2dogs`.
      const offset = rawOffset(raw, at);
      const isPlain = to <= before && raw.startsWith(value.slice(at, at + to - from), offset) && !/\\[^\\]*$/.test(raw.slice(Math.max(0, offset - 10), offset));
      return { offset: start + offset, isPlain };
    }
    return { offset: this.start, isPlain: false };
  }
}

function decoded(raw: string): string {
  if (!raw.includes("\\")) return raw;
  return raw.replace(ESCAPE, (_all, octal?: string, hex?: string, decimal?: string, four?: string, eight?: string, char?: string) => {
    if (char !== undefined) return CONTROL[char] ?? char;
    const code = octal ? parseInt(octal, 8) : decimal ? parseInt(decimal, 10) : parseInt(hex ?? four ?? eight ?? "", 16);
    if (Number.isNaN(code)) return "";
    return code <= CODE_POINT_MAX ? String.fromCodePoint(code) : "\ufffd";
  });
}

/** Where the character `at` of what `raw` says is written in it. */
function rawOffset(raw: string, at: number): number {
  let [said, read] = [0, 0];
  for (const { 0: escape, index } of raw.matchAll(ESCAPE)) {
    if (said + index - read > at) break;
    said += index - read;
    const { length } = decoded(escape);
    if (said + length > at) return index;
    said += length;
    read = index + escape.length;
  }
  return read + at - said;
}

/** Every string outside comments, those that Pike joins as one. */
export function* stringLiterals({ text, code }: ReceiverSource): Generator<StringLiteral> {
  let literal: StringLiteral | null = null;
  // Bounded: each match is a part of the text after the last one.
  for (const { token, index } of opaqueParts(text)) {
    if (!token.startsWith('"')) continue;
    const end = index + token.length;
    const joint = literal && index - literal.end <= JOINT_CHARS_MAX ? JOINT.exec(code.slice(literal.end, index)) : null;
    if (literal && joint) {
      literal.isSum ||= joint[1] !== undefined;
    } else {
      if (literal) yield literal;
      literal = new StringLiteral(index, end);
    }
    literal.add(index + 1, token.slice(1, -1), end);
  }
  if (literal) yield literal;
}

/** What can stand between two strings in the text itself. Every run of it is read once, whatever its length. */
const HIDDEN_JOINT = /"[\s+#]*"/g;
/** With a comment in between only the strings themselves tell. */
const COMMENT_AFTER = /"[\s+#]*\/[/*]/;

/** Could a string of the text say `word`, which it does not spell? Quick, and more often true than right. */
export function mayHide(text: string, word: string): boolean {
  if (text.includes(word)) return false;
  if (COMMENT_AFTER.test(text)) return [...stringLiterals(new ReceiverSource(text))].some(({ value }) => value.includes(word));
  const joined = text.replace(HIDDEN_JOINT, "").replaceAll(/\\\r?\n/g, "");
  return (joined.length < text.length && joined.includes(word)) || (/\\[0-7xduU]/.test(text) && decoded(joined).includes(word));
}

/**
 * Gives each compiler message a range (#230, ADR 0053).
 *
 * Pike reports a line only. diagnosticPlaces.ts finds the places on it that a
 * message can be about. Of several messages with the same words, the first is
 * about the first place, the second about the second. When there are fewer
 * messages than places, Pike does not say which it means: the range then covers
 * the places if they are in one statement, and is the first word of the line
 * if they are not. It never reaches from one statement into another.
 */

import type { Node, Point } from "web-tree-sitter";
import type { Range } from "vscode-languageserver-types";
import type { Tree } from "../parser";
import type { PikeDiagnostic } from "./pikeWorkerTypes";
import type { Folding } from "./diagnosticFolding";
import { firstHead } from "./diagnosticFindings";
import type { CandidateFinder } from "./diagnosticCandidates";
import { before, type Span } from "./diagnosticPlaces";
import { messageAwareRange, unusedNameRange } from "./diagnosticRanges";
import type { MacroUses } from "./macroUses";
import { maskLiteralsAndComments } from "../util/maskLiterals";

const DIRECTIVE = /#.*\S/;
/** What the preprocessor and the lexer report is not in the syntax tree. With a group, the group is the place, and ends the match. */
const TEXTS: Readonly<Record<string, RegExp>> = {
  "message-directive": DIRECTIVE,
  "malformed-directive": DIRECTIVE,
  "malformed-macro-definition": DIRECTIVE,
  "unknown-charset": DIRECTIVE,
  "unknown-pragma": DIRECTIVE,
  "unbalanced-conditional": DIRECTIVE,
  "include-not-found": /#\s*include\s*(\S.*\S)/,
  "merge-conflict": /\S.*\S/,
  // A literal that goes on from the line above has no quote on this one.
  "unterminated-literal": /["'][^"']*$|^\s*([^"'\s][^"']*)$/,
  "unknown-directive": /#\s*(\S+)/,
  "empty-character-constant": /''/,
  "invalid-digits": /\\(?:x[\da-f]+|[du]?\d+)/i,
  "else-without-if": /\belse\b/,
  "dots-mismatch": /\.{2,3}/,
  "misused-extern": /\bextern\b/,
  "void-variable": /\bvoid\b/,
};

/** What is found once for all messages with the same words on a line: the places, and the range of all of them. */
interface Found { spans: readonly Span[]; covering?: Range | null }

export interface Message { diagnostic: PikeDiagnostic; code: string }

export class MessagePlaces {
  private readonly lines: string[];
  /** Blank where a string or a comment is. Read once a message needs it. */
  private masked: string[] | undefined;
  private readonly unusedNames = new Set<number>();
  /** The messages that need a place, by line and words. */
  private readonly same: ReadonlyMap<string, number[]>;
  private readonly onLine: ReadonlyMap<number, number[]>;

  constructor(
    private readonly tree: Tree, lines: string[], private readonly messages: Message[],
    private readonly folding: Folding, private readonly macros: MacroUses, private readonly finder: CandidateFinder,
  ) {
    this.lines = lines[0]?.endsWith("\r") ? lines.map(line => line.replace(/\r$/, "")) : lines;
    this.same = groupBy(messages, ({ diagnostic }, i) => folding.heads[i] === null ? wordsOf(diagnostic) : null);
    this.onLine = groupBy(messages, ({ diagnostic }) => diagnostic.line);
  }

  /** The range of each message, in their order. What follows from a message has its range. */
  ranges(): Range[] {
    const found = new Map<string, Found>();
    const own = this.messages.map((_, i) => this.folding.heads[i] === null ? this.rangeOf(i, found) : null);
    return own.map((range, i) => range ?? own[firstHead(this.folding.heads, i)]!);
  }

  private rangeOf(i: number, found: Map<string, Found>): Range {
    const { diagnostic, code } = this.messages[i];
    const name = this.folding.names.get(i);
    if (name) return { start: position(name.startPosition), end: position(name.endPosition) };
    const row = Math.min(Math.max(0, diagnostic.line - 1), this.lines.length - 1);
    const words = wordsOf(diagnostic);
    const same = this.same.get(words)!;
    const nth = same.indexOf(i);
    let places = found.get(words);
    if (!places) found.set(words, places = { spans: this.candidates(diagnostic, code, row) });

    return unusedNameRange(this.tree, this.lines, diagnostic, this.unusedNames)
      ?? this.chosen(places, row, nth, same.length)
      ?? this.inText(diagnostic, code, row, nth)
      ?? this.named(diagnostic, code, row, nth);
  }

  /** The candidates without those that a message which follows from another is about. */
  private candidates(diagnostic: PikeDiagnostic, code: string, row: number): readonly Span[] {
    const spans = [...this.finder.candidates(row, code, diagnostic)];
    this.onLine.get(diagnostic.line)?.forEach(j => {
      const name = this.messages[j].code === code && this.folding.names.get(firstHead(this.folding.heads, j));
      if (!name) return;
      const { startPosition, endPosition } = name;
      const about = spans.filter(({ start, end }) => !before(startPosition, start) && !before(end, endPosition));
      if (about.length > 0) spans.splice(spans.indexOf(about.at(-1)!), 1);
    });
    return spans;
  }

  private chosen(found: Found, row: number, nth: number, messages: number): Range | null {
    const { spans } = found;
    if (spans.length === 0) return null;
    if (messages >= spans.length) return this.onRow(spans[Math.min(nth, spans.length - 1)], row);
    return found.covering ??= this.covering(spans, row);
  }

  /** The range of all the places, or null when they are in more than one statement. */
  private covering(spans: readonly Span[], row: number): Range | null {
    const statement = statementOf(spans[0].node);
    if (spans.some(({ node }) => statementOf(node)?.id !== statement?.id)) return null;
    return this.onRow(spans.reduce((all, { start, end }) => ({
      ...all, start: before(start, all.start) ? start : all.start, end: before(all.end, end) ? end : all.end,
    })), row);
  }

  /** The part of a place that is on Pike's line. */
  private onRow({ start, end }: Span, row: number): Range {
    const text = this.lines[row];
    return range(row, start.row === row ? start.column : text.search(/\S|$/), end.row === row ? end.column : text.trimEnd().length);
  }

  /** What has no node in the syntax tree. */
  private inText({ message }: PikeDiagnostic, code: string, row: number, nth: number): Range | null {
    if (code === "unterminated-comment") return this.unclosedComment(row);
    const text = TEXTS[code]?.exec(this.lines[row]);
    if (text) {
      const end = text.index + text[0].length;
      return range(row, end - (text[1] ?? text[0]).length, end);
    }
    if (code === "missing-token") {
      if (message.endsWith("after default.")) return this.word(row, "default");
      const closer = mismatches(this.code().slice(0, row + 1), /'(.+)'/.exec(message)?.[1] ?? "")[nth];
      return closer === undefined ? this.syntaxErrorOn(row) ?? this.token(row) : range(row, closer, closer + 1);
    }
    // At the end of the file, Pike's line is often an empty one.
    return code === "unexpected-end-of-file" || this.lines[row].trim() === "" ? this.token(row) : null;
  }

  /**
   * The name in the message, or the macro that it comes from. Then a zero-width
   * place at the first token, or, for a syntax error, that token: the cause is
   * above, and there Pike noticed.
   */
  private named({ message }: PikeDiagnostic, code: string, row: number, nth: number): Range {
    const { start, end } = messageAwareRange(this.tree, row, message, this.lines);
    if (end > start) return range(row, start, end);
    const uses = this.macros.on(row);
    const use = uses[Math.min(nth, uses.length - 1)];
    if (use) return range(row, use.start, use.end);
    return (code === "syntax-error" ? this.token(row) : null) ?? range(row, start, end);
  }

  private word(row: number, word: string): Range | null {
    const found = new RegExp(`\\b${word}\\b`).exec(this.code()[row]);
    return found && range(row, found.index, found.index + word.length);
  }

  /** The token of a syntax error on the same line: that is where the parser goes on. */
  private syntaxErrorOn(row: number): Range | null {
    const error = this.messages.find(({ diagnostic, code }) => code === "syntax-error" && diagnostic.line - 1 === row);
    return error ? this.chosen({ spans: this.finder.candidates(row, error.code, error.diagnostic) }, row, 0, 1) : null;
  }

  private code(): string[] {
    return this.masked ??= maskLiteralsAndComments(this.lines.join("\n")).split("\n");
  }

  /** The first token on the row, or the last one before it when the row is empty. */
  private token(row: number): Range | null {
    const code = this.code();
    const first = /\w+|\S/.exec(code[row]);
    if (first) return range(row, first.index, first.index + first[0].length);
    for (let above = row - 1; above >= 0; above--) {
      const last = /(?<!\w)\w+$|\S$/.exec(code[above].trimEnd());
      if (last) return range(above, last.index, last.index + last[0].length);
    }
    return null;
  }

  /** The `/*` that is not closed: the mask blanks from there to the end. */
  private unclosedComment(row: number): Range | null {
    for (let above = row; above >= 0; above--) {
      const line = this.lines[above];
      const start = line.lastIndexOf("/*");
      if (start >= 0 && this.code()[above].slice(start).trim() === "") return range(above, start, line.trimEnd().length);
    }
    return null;
  }
}

const position = ({ row, column }: Point): Range["start"] => ({ line: row, character: column });
const range = (line: number, start: number, end: number): Range =>
  ({ start: { line, character: start }, end: { line, character: end } });

const wordsOf = ({ line, severity, message, expected_type, actual_type }: PikeDiagnostic): string =>
  JSON.stringify([line, severity, message, expected_type, actual_type]);

/** The indexes of the messages with the same key; a message with none is left out. */
function groupBy<Key>(messages: Message[], keyOf: (message: Message, i: number) => Key | null): Map<Key, number[]> {
  const groups = new Map<Key, number[]>();
  messages.forEach((message, i) => {
    const key = keyOf(message, i);
    if (key === null) return;
    const others = groups.get(key);
    if (others) others.push(i);
    else groups.set(key, [i]);
  });
  return groups;
}

/** The statement or declaration around a node. */
function statementOf(node: Node): Node | null {
  let statement: Node | null = node;
  // Bounded: each step moves to the parent in a finite syntax tree.
  while (statement && !/_statement$|_decl(?:aration)?$/.test(statement.type)) statement = statement.parent;
  return statement;
}

const CLOSERS: Readonly<Record<string, string>> = { "(": ")", "[": "]", "{": "}" };

interface Open { closer: string; /** A `;` cannot stand in it: a parenthesis, or the brace of `({`. */ isExpression: boolean }

/** On the last line, the brackets, and the `;` in an expression, that come where the `missing` bracket should. */
function mismatches(code: string[], missing: string): number[] {
  // The file itself holds statements.
  const open: Open[] = [{ closer: "", isExpression: false }];
  const found: number[] = [];
  /** Give up on what is open inside the bracket that this token belongs to. */
  const closeInner = (belongs: (outer: Open) => boolean, at: number | null): void => {
    if (!open.some(belongs)) return;
    // Bounded: each step takes one bracket off, and one that belongs is there.
    for (let inner = open.at(-1); inner && !belongs(inner); inner = open.at(-1)) {
      if (inner.closer === missing && at !== null) found.push(at);
      open.pop();
    }
  };
  code.forEach((line, row) => {
    for (const { 0: token, index } of line.matchAll(/[()[\]{};]/g)) {
      const closer = CLOSERS[token];
      const at = row === code.length - 1 ? index : null;
      const before = line.slice(0, index);
      if (closer) {
        open.push({ closer, isExpression: token === "{" ? /\(\s*$/.test(before) : !/\bfor\s*$/.test(before) });
      } else if (token === ";") {
        closeInner(({ isExpression }) => !isExpression, at);
      } else {
        closeInner(outer => outer.closer === token, at);
        if (open.at(-1)?.closer === token) open.pop();
      }
    }
  });
  return found;
}

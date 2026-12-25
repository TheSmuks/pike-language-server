/**
 * What the fuzzer types: a sequence of edits and questions, made from a seed.
 *
 * A step stores offsets, not positions, and an offset outside the text is
 * folded back into it when the step is applied. So any part of a sequence is
 * itself a valid sequence, which is what lets the minimiser drop steps.
 */

import { TextDocument, type TextDocumentContentChangeEvent } from "vscode-languageserver-textdocument";

/** Replace `remove` characters at `at` with `insert`. */
export interface Edit { at: number; remove: number; insert: string }

export interface Ask { method: string; at: number }

/** One document version, and what the editor asks about it. */
export interface Step {
  /** Applied one after the other, as the changes of one didChange. */
  edits: Edit[];
  asks: Ask[];
  /** Send the next version without waiting for the answers. */
  hurry?: boolean;
}

/** How the original text comes back: step by step, in one edit, or as a whole new text. */
export const UNDO_WAYS = ["steps", "replace", "full"] as const;
export interface Script { steps: Step[]; undo: typeof UNDO_WAYS[number] }

/** Seeded random numbers (mulberry32): the same seed gives the same script. */
export class Random {
  constructor(private state: number) {}

  next(): number {
    this.state = (this.state + 0x6D2B79F5) | 0;
    let mixed = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  }

  /** A whole number from 0 up to, not including, `end`. */
  below(end: number): number { return Math.floor(this.next() * end); }
  chance(probability: number): boolean { return this.next() < probability; }
  pick<Item>(items: readonly Item[]): Item {
    if (items.length === 0) throw new Error("nothing to pick from");
    return items[this.below(items.length)];
  }
}

export const ASK_METHODS = [
  "textDocument/hover", "textDocument/definition", "textDocument/references", "textDocument/completion",
  "textDocument/documentSymbol", "textDocument/semanticTokens/full", "textDocument/semanticTokens/full/delta",
  "textDocument/semanticTokens/range", "textDocument/foldingRange", "textDocument/codeAction",
  "textDocument/formatting", "textDocument/signatureHelp", "textDocument/prepareRename", "textDocument/rename",
  "textDocument/documentHighlight", "textDocument/inlayHint", "textDocument/codeLens", "textDocument/documentLink",
] as const;

const PIKE_TOKENS = [
  "{", "}", "(", ")", "[", "]", "({", "})", "([", "])", "(<", ">)", ";", ",", ".", "->", "::", "...", "=", "==",
  "+", "-", "?", ":", "|", "@", "\"", "'", "\\", "//", "/*", "*/", "#", "#define X", "#if 0", "#endif", "#\"",
  "int", "string", "mixed", "void", "class", "inherit", "import", "return", "if", "else", "for", "foreach",
  "while", "do", "switch", "case", "lambda", "constant", "enum", "typedef", "static", "protected", "catch",
  "this", "0", "1.5e3", "0x", "\"text\"", "'c'", "x", "main", "sprintf", "Stdio.File()", "array(int)",
];
const WIDE_TEXTS = ["é", "ß", "漢字", "😀", "👩‍👩‍👧", "e\u0301", "\u2028", "\uFEFF", "\u200B", "İ"];
const LINES = [
  "int added = 1;\n", "class Added { int x; }\n", "inherit Stdio.File;\n", "// comment\n", "/* open\n", "\n", "\t\n",
  "#include \"missing.h\"\n", "void added(int a, string|void b) { return; }\n", "#pragma strict_types\n", "}\n",
];
const TOKEN = /\s+|\w+|"(?:\\.|[^"\\\n])*"|\/\/[^\n]*|[^\s\w]/gu;
const LITERAL = /"(?:\\.|[^"\\\n])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//gu;

type Mutation = (random: Random, text: string) => Edit[];

function tokenAt(random: Random, text: string): { at: number; length: number } {
  const tokens = [...text.matchAll(TOKEN)];
  if (tokens.length === 0) return { at: 0, length: 0 };
  const token = random.pick(tokens);
  return { at: token.index, length: token[0].length };
}

function lineAt(random: Random, text: string): { at: number; length: number } {
  const start = text.lastIndexOf("\n", random.below(text.length + 1) - 1) + 1;
  const end = text.indexOf("\n", start);
  return { at: start, length: (end < 0 ? text.length : end + 1) - start };
}

/** A token of Pike or of the text itself. */
function anyToken(random: Random, text: string): string {
  if (random.chance(0.6)) return random.pick(PIKE_TOKENS);
  const { at, length } = tokenAt(random, text);
  return text.slice(at, at + length);
}

function randomCharacters(random: Random): string {
  const codes = Array.from({ length: 1 + random.below(8) }, () => random.below(random.chance(0.7) ? 0x80 : 0x250));
  return String.fromCharCode(...codes);
}

const insertToken: Mutation = (random, text) =>
  [{ at: tokenAt(random, text).at, remove: 0, insert: anyToken(random, text) + (random.chance(0.5) ? " " : "") }];

const deleteTokens: Mutation = (random, text) => {
  const { at, length } = tokenAt(random, text);
  return [{ at, remove: random.chance(0.8) ? length : length + random.below(60), insert: "" }];
};

const replaceToken: Mutation = (random, text) => {
  const { at, length } = tokenAt(random, text);
  return [{ at, remove: length, insert: anyToken(random, text) }];
};

/** Inside a string or a comment, where a quote or a star changes everything after it. */
const editLiteral: Mutation = (random, text) => {
  const literals = [...text.matchAll(LITERAL)];
  if (literals.length === 0) return insertToken(random, text);
  const literal = random.pick(literals);
  const insert = random.pick(["\"", "*/", "/*", "\\", "%s", "\n", "x", ...WIDE_TEXTS]);
  return [{ at: literal.index + 1 + random.below(literal[0].length), remove: random.below(2), insert }];
};

const insertRandom: Mutation = (random, text) =>
  [{ at: random.below(text.length + 1), remove: random.below(3), insert: randomCharacters(random) }];

const insertWide: Mutation = (random, text) =>
  [{ at: random.below(text.length + 1), remove: 0, insert: random.pick(WIDE_TEXTS) }];

const changeLineEnding: Mutation = (random, text) => {
  const { at, length } = lineAt(random, text);
  const end = Math.max(at, at + length - 1);
  return [{ at: end, remove: text[end] === "\n" ? 1 : 0, insert: random.pick(["\r\n", "\r", "\n\r\n"]) }];
};

/** A line deleted, doubled, or added. */
const editLine: Mutation = (random, text) => {
  const { at, length } = lineAt(random, text);
  return [random.pick([
    { at, remove: length, insert: "" },
    { at, remove: 0, insert: text.slice(at, at + length) },
    { at, remove: 0, insert: random.pick(LINES) },
  ])];
};

/** Another name everywhere it stands, last first, as an editor sends "replace all". */
const replaceAll: Mutation = (random, text) => {
  const names = [...text.matchAll(/[A-Za-z_]\w*/g)];
  if (names.length === 0) return insertToken(random, text);
  const [name] = random.pick(names);
  const insert = random.pick(["renamed", "x", "", "漢"]);
  return names.filter(match => match[0] === name).slice(-MULTI_EDITS_MAX).reverse()
    .map(match => ({ at: match.index, remove: name.length, insert }));
};

/** The same text at several cursors, last first. */
const typeAtCursors: Mutation = (random, text) => {
  const insert = random.pick([";", "x", "\n", "{", "//", "é"]);
  const cursors = Array.from({ length: 2 + random.below(4) }, () => random.below(text.length + 1));
  return [...new Set(cursors)].sort((a, b) => b - a).map(at => ({ at, remove: 0, insert }));
};

const deleteBlock: Mutation = (random, text) =>
  [{ at: random.below(text.length + 1), remove: random.below(Math.max(1, text.length >> 1)), insert: "" }];

const pasteBlock: Mutation = (random, text) => {
  const from = random.below(text.length + 1);
  return [{ at: random.below(text.length + 1), remove: 0, insert: text.slice(from, from + random.below(400)) }];
};

const MULTI_EDITS_MAX = 40;
/** Text cannot grow without bound over a long script. */
const TEXT_LENGTH_MAX = 1_000_000;
const MUTATIONS: readonly Mutation[] = [
  insertToken, insertToken, insertToken, deleteTokens, deleteTokens, replaceToken, replaceToken, editLiteral,
  editLiteral, insertRandom, insertWide, changeLineEnding, editLine, editLine, replaceAll, typeAtCursors,
  deleteBlock, pasteBlock,
];

/** A character typed at the end of the last edit, as while writing a word. */
function continueTyping(random: Random, previous: Edit): Edit[] {
  return [{ at: previous.at + previous.insert.length, remove: 0, insert: random.pick([..."abcxyz_01 .(>-;\n"]) }];
}

export function makeScript(seed: number, original: string, stepCount: number): Script {
  const random = new Random(seed);
  const document = TextDocument.create("fuzz:", "pike", 0, original);
  const steps: Step[] = [];
  for (let count = 0; count < stepCount; count++) {
    const text = document.getText();
    const previous = steps.at(-1)?.edits.at(-1);
    let edits = previous && random.chance(0.25)
      ? continueTyping(random, previous) : random.pick(MUTATIONS)(random, text);
    if (text.length > TEXT_LENGTH_MAX) edits = [{ at: 0, remove: text.length >> 1, insert: "" }];
    const near = edits[0].at;
    const asks = Array.from({ length: 1 + random.below(3) }, () => ({
      method: random.pick(ASK_METHODS),
      at: random.chance(0.6) ? Math.max(0, near + random.below(20) - 5) : random.below(text.length + 1),
    }));
    const step: Step = random.chance(0.2) ? { edits, asks, hurry: true } : { edits, asks };
    applyStep(document, step, count + 1);
    steps.push(step);
  }
  return { steps, undo: random.pick(UNDO_WAYS) };
}

/** An offset inside the text and not between the halves of a surrogate pair. */
export function foldOffset(text: string, offset: number): number {
  const folded = offset <= text.length ? offset : offset % (text.length + 1);
  const isSecondHalf = /[\uDC00-\uDFFF]/.test(text[folded] ?? "") && /[\uD800-\uDBFF]/.test(text[folded - 1] ?? "");
  return isSecondHalf ? folded - 1 : folded;
}

/**
 * Apply a step to the document. Returns the changes to send, and the edits
 * that take them back, in the order to apply them.
 */
export function applyStep(
  document: TextDocument, step: Step, version: number,
): { changes: TextDocumentContentChangeEvent[]; inverse: Edit[] } {
  const changes: TextDocumentContentChangeEvent[] = [];
  const inverse: Edit[] = [];
  for (const edit of step.edits) {
    const text = document.getText();
    const at = foldOffset(text, edit.at);
    const range = {
      start: document.positionAt(at),
      end: document.positionAt(foldOffset(text, Math.min(text.length, at + edit.remove))),
    };
    const [start, end] = [document.offsetAt(range.start), document.offsetAt(range.end)];
    const change = { range, text: edit.insert };
    changes.push(change);
    inverse.unshift({ at: start, remove: edit.insert.length, insert: text.slice(start, end) });
    TextDocument.update(document, [change], version);
  }
  return { changes, inverse };
}

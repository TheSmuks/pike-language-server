/**
 * Module paths read off the source text: which dotted path the cursor is on,
 * and whether a name heads one. No tree, no symbol table.
 */

import type { TextDocument } from "vscode-languageserver-textdocument";
import { PIKE_KEYWORDS } from "./pikeKeywords";

/** One line of a document. Splitting a whole file for it costs milliseconds. */
export function lineText(doc: Pick<TextDocument, "getText">, line: number): string {
  const text = doc.getText({ start: { line, character: 0 }, end: { line: line + 1, character: 0 } });
  return text.replace(/\r?\n$/, "");
}

/**
 * A module path as it appears on the LHS of a dot access: an optional
 * leading dot (relative module) followed by dot-separated identifiers.
 */
const MODULE_PATH_RE = /^\.?[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/;

const IDENT_CHAR_RE = /[A-Za-z0-9_]/;

/**
 * Extract the dotted module/type path that ENDS at the identifier under the
 * cursor: for `Stdio.File f` with the cursor on `File` this returns
 * "Stdio.File"; on `Stdio` it returns "Stdio"; for `.Util.double_it` on
 * `Util` it returns ".Util" (Pike's relative-module form). Pure text scan —
 * works the same in type positions, expressions, and inherit paths.
 * Returns null when the cursor is not on an identifier, or on a member.
 */
export function modulePathAtPosition(
  text: string,
  character: number,
): string | null {

  // Identifier bounds around the cursor.
  let start = character;
  let end = character;
  while (start > 0 && IDENT_CHAR_RE.test(text[start - 1])) start--;
  while (end < text.length && IDENT_CHAR_RE.test(text[end])) end++;
  if (start === end) return null;
  if (/^[0-9]/.test(text[start])) return null;

  // Extend left over `Segment.` prefixes, then over one bare leading dot
  // (the relative-module marker `.Util`).
  let pathStart = start;
  while (pathStart > 0 && text[pathStart - 1] === ".") {
    let segStart = pathStart - 1;
    while (segStart > 0 && IDENT_CHAR_RE.test(text[segStart - 1])) segStart--;
    if (segStart === pathStart - 1) {
      // Bare dot with no identifier before it: include it only when it is
      // not itself preceded by an identifier or another dot (a chained
      // member access like `a().b` must not swallow the dot).
      const before = segStart > 0 ? text[segStart - 1] : "";
      if (before === "." || IDENT_CHAR_RE.test(before) || before === ")" || before === "]") break;
      pathStart = segStart;
      break;
    }
    pathStart = segStart;
  }

  // `args->scale` and `f().scale` ask a value for a member. A module file called
  // `scale` says nothing about it.
  if (/(?:->\??|\?->|[)\]]\s*\.)\s*$/.test(text.slice(0, pathStart))) return null;

  const path = text.slice(pathStart, end);
  return MODULE_PATH_RE.test(path) ? path : null;
}

/** A path of modules is short, and a line of data can be long. */
const PATH_CHARS_MAX = 500;

/**
 * The same path up to a `name` at an offset of the whole code, or null when no
 * dot stands in front. Pike allows spaces and new lines at a dot, and comments,
 * which are blank in the code: `Zoo . Dog`. But `return .Dog` has no `return` in it.
 */
export function dottedPathTo(code: string, offset: number, name: string): string | null {
  const before = code.slice(Math.max(0, offset - PATH_CHARS_MAX), offset).trimEnd();
  if (!before.endsWith(".")) return null;
  const text = before.replace(/(?:(?<!\w)(\w+)|(?<!\s))\s*\.\s*/g, (_all, word = "") => PIKE_KEYWORDS.has(word) ? `${word} .` : `${word}.`);
  return modulePathAtPosition(text + name, text.length);
}

/**
 * True when `path` appears on this line immediately followed by a `.`.
 *
 * Distinguishes the head of a module path from an ordinary identifier, so a
 * bare name can be sent to the runtime resolver without every unresolved
 * identifier in the file costing a worker round-trip. `Image` is installed as
 * `Image.so`, a compiled C module with no `.pmod` on disk, so nothing else
 * could tell it from a local.
 */
export function headOfDottedPath(text: string, path: string): boolean {
  let from = 0;
  // Bounded by the line length: every iteration advances `from` by at least 1.
  for (;;) {
    const at = text.indexOf(path, from);
    if (at < 0) return false;
    const before = at > 0 ? text[at - 1] : "";
    const after = text[at + path.length] ?? "";
    if (!/[A-Za-z0-9_.]/.test(before) && after === ".") return true;
    from = at + 1;
  }
}

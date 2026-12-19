/**
 * Module paths read off the source text: which dotted path the cursor is on,
 * and whether a name heads one. No tree, no symbol table.
 */

/**
 * A module path as it appears on the LHS of a dot access: an optional
 * leading dot (relative module) followed by dot-separated identifiers.
 */
export const MODULE_PATH_RE = /^\.?[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/;

const IDENT_CHAR_RE = /[A-Za-z0-9_]/;

/**
 * Extract the dotted module/type path that ENDS at the identifier under the
 * cursor: for `Stdio.File f` with the cursor on `File` this returns
 * "Stdio.File"; on `Stdio` it returns "Stdio"; for `.Util.double_it` on
 * `Util` it returns ".Util" (Pike's relative-module form). Pure text scan —
 * works the same in type positions, expressions, and inherit paths.
 * Returns null when the cursor is not on an identifier.
 */
export function modulePathAtPosition(
  lines: string[],
  line: number,
  character: number,
): string | null {
  const text = lines[line];
  if (text === undefined) return null;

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
      if (before === "." || IDENT_CHAR_RE.test(before) || before === ")") break;
      pathStart = segStart;
      break;
    }
    pathStart = segStart;
  }

  const path = text.slice(pathStart, end);
  return MODULE_PATH_RE.test(path) ? path : null;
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
export function headOfDottedPath(lines: string[], line: number, path: string): boolean {
  const text = lines[line] ?? "";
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

/**
 * The source text that makes the Pike compiler report an expression's type.
 *
 * The expression is replaced, where it stands, by a function that is never
 * called and whose body asserts on `typeof(expression)`. The compiler evaluates
 * the assertion while compiling and so hands the type to worker.pike. Inside a
 * function an expression sees the same names as outside, and a function fits
 * wherever an expression does: in a loop's head, in the branch of an `if`
 * without braces, as the initialiser of a class member. A statement in front of
 * the expression would break or miss all three.
 */

import type { Position } from "vscode-languageserver-types";

/** Must be the name that worker.pike defines while it compiles. It also marks the end, for worker.pike to find. */
const TYPE_PROBE = "__pike_lsp_type";

/** `source` with the probe around `expression`. No line moves. Throws when it is not at `position`. */
export function withTypeProbe(source: string, position: Position, expression: string): string {
  const start = offsetAt(source, position);
  if (expression.trim() === "" || !source.startsWith(expression, start)) {
    throw new Error(`The expression is not at ${position.line + 1}:${position.character + 1}: ${expression.slice(0, 80)}`);
  }
  const probe = `(lambda(){_Static_assert(${TYPE_PROBE}(typeof(${expression})),"${TYPE_PROBE}");})`;
  return source.slice(0, start) + probe + source.slice(start + expression.length);
}

/** Where a position is in `source`. */
export function offsetAt(source: string, { line, character }: Position): number {
  let lineStart = 0;
  for (let at = 0; at < line; at++) {
    const lineEnd = source.indexOf("\n", lineStart);
    if (lineEnd < 0) return source.length;
    lineStart = lineEnd + 1;
  }
  return lineStart + character;
}

/**
 * From where on a name declared in a block means the variable.
 *
 * Its own initial value still sees what was there before. Pike 8.0.1116, with
 * a global `int a = 3;`: `{ int a = a + 1; … }` makes 4, and in
 * `function f = lambda() { return f(); };` the call is the global `f`. The next
 * variable of the statement does see it: `int b = 5, d = b;` makes `d` 5.
 */

import type { Declaration, Location } from "./symbolTable";

const isBefore = (a: Location, b: Location): boolean =>
  a.line < b.line || (a.line === b.line && a.character < b.character);

/** Is `decl` the one a name at `at` means? `others` are the declarations of its scope. */
export function isDeclaredAt(decl: Declaration, at: Location, others: () => Iterable<Declaration | undefined>): boolean {
  // The type before the name is not the new variable: `Box Box = Box();` runs.
  if (isBefore(at, decl.nameRange.start)) return false;
  if (decl.kind !== "variable" || isBefore(at, decl.nameRange.end) || !isBefore(at, decl.range.end)) return true;
  for (const other of others()) {
    // Another variable of the same statement, between the two places.
    if (other && other.range.start.line === decl.range.start.line && other.range.start.character === decl.range.start.character &&
        isBefore(decl.nameRange.start, other.nameRange.start) && !isBefore(at, other.nameRange.start)) return true;
  }
  return false;
}

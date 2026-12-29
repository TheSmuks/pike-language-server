import type { Declaration } from "./symbolTable";

/**
 * Whether a member can be reached through `->` or `.`.
 *
 * Oracle (pike 8.0.1116, real .pike/.pmod programs — `pike -e` cannot express
 * these, they need class bodies): the indexing operators never expose a
 * protected or private member, in ANY context. Not from outside the class,
 * and not from inside it either:
 *
 *   - `this->prot()` inside a method of the declaring class throws
 *     "Attempt to call the NULL-value" — `this->prot` is 0, not the function.
 *   - `o->prot()` where `o` is another instance of the same class, called
 *     from a method of that class, fails identically.
 *   - `indices(this)` inside the declaring class lists the public members
 *     only; `prot` and `priv` are absent.
 *   - Inherited protected is no different: `this->prot()` in a subclass whose
 *     base declares it is also NULL, even though the bare call `prot()` works.
 *   - For `.` it is a compile error rather than a runtime 0, including
 *     self-reference: `M.prot` inside M.pmod is "Index 'prot' not present in
 *     module M", and `C.PK` for a protected constant fails in the very file
 *     that declares C.
 *
 * Lexical reach is the separate rule that does vary by position — a bare
 * `prot()` works inside the declaring class and in a subclass — but that path
 * is scope completion, not member access, and does not come through here.
 * `static` is Pike's legacy spelling of protected.
 */
export function isIndexable({ modifiers }: Declaration): boolean {
  return !modifiers?.some(modifier => modifier === "private" || modifier === "protected" || modifier === "static");
}

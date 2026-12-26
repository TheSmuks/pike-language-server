/** The checks of a variable's type in a condition: `stringp(x)`, `!objectp(x) || …`. */

import type { Node } from "web-tree-sitter";

const CHECKED = {
  stringp: "string", intp: "int", floatp: "float", arrayp: "array", mappingp: "mapping", multisetp: "multiset",
  objectp: "object", functionp: "function", programp: "program", callablep: "callable",
} as const;

export type CheckedType = typeof CHECKED[keyof typeof CHECKED];

export interface Check { type: CheckedType; holds: boolean }

/** Operators in one condition that are followed. */
const DEPTH_MAX = 50;

/** What is known of `name` when the condition was true, or false. */
export function checksOf(condition: Node, name: string, isTrue: boolean, depth = 0): Check[] {
  if (depth > DEPTH_MAX) return [];
  const [first, second, third] = [0, 1, 2].map(index => condition.child(index));
  if (!first) return [];
  if (condition.childCount === 1) return checksOf(first, name, isTrue, depth + 1);
  switch (condition.type) {
    case "primary_expr": return first.type === "(" && second ? checksOf(second, name, isTrue, depth + 1) : [];
    case "unary_expr": return first.type === "!" && second ? checksOf(second, name, !isTrue, depth + 1) : [];
    // `a && b` is true when both are. When it is false, either can be.
    case "land_expr": case "lor_expr": {
      const isBoth = (condition.type === "land_expr") === isTrue;
      return isBoth && third ? [...checksOf(first, name, isTrue, depth + 1), ...checksOf(third, name, isTrue, depth + 1)] : [];
    }
    case "postfix_expr": {
      const type = Object.hasOwn(CHECKED, first.text) ? CHECKED[first.text as keyof typeof CHECKED] : undefined;
      const isAlone = second?.type === "(" && third?.text === name && condition.childCount === 4;
      return type && isAlone ? [{ type, holds: isTrue }] : [];
    }
    default: return [];
  }
}

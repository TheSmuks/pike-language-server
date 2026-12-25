/**
 * The type to declare for an extracted expression: what the source says its
 * value is, else `mixed`. A wrong type would break code that compiled, so only
 * declared types count, never a variable's first value.
 */

import type { Node } from "web-tree-sitter";
import type { ResolutionContext } from "./workspaceResolution";
import { ExpressionTyper } from "./expressionType";
import type { Value } from "./expressionValue";
import type { ReadText } from "./expressionSources";
import { bindName, bindPath, targetOf, type Place } from "./nameBinding";
import { PRIMITIVE_TYPES } from "./scope-helpers";
import { typeAlternatives } from "./typeText";

const LITERALS: ReadonlyMap<string, string> = new Map([
  ["integer_literal", "int"], ["char_literal", "int"], ["float_literal", "float"],
  ["string_literal", "string"], ["string_concat", "string"], ["hash_string", "string"],
  ["array_literal", "array"], ["mapping_literal", "mapping"], ["multiset_literal", "multiset"],
]);
const ZERO_RE = /^0(?:[xXbB]?0*)$/;
const DOTTED_NAME_RE = /^\.?[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/;
const TYPE_TEXT_RE = /^[\w\s|&():,.]+$/;
/** Pike reads `Name|string x` in a function as an expression, not a declaration. */
const UNION_START_RE = /^(?:\(|(\.?[A-Za-z_][\w.\s]*)[|&])/;
const TYPE_NAME_RE = /(?<!\w)[A-Za-z_]\w*(?:\s*\.(?!\.)\s*[A-Za-z_]\w*)*/g;

/** The declared type of `selected`, written for `place`; null when it is void. */
export async function declaredTypeOf(
  selected: Node, place: Place, resolution: ResolutionContext, readText: ReadText,
): Promise<string | null> {
  const node = unwrapped(selected);
  const literal = LITERALS.get(node.type);
  // Zero is the empty value of every type: `string s = 0;` but not from an int.
  if (literal) return ZERO_RE.test(node.text) ? "mixed" : literal;
  if (!["postfix_expr", "cast_expr", "soft_cast_expr"].includes(node.type)) return "mixed";
  const typer = new ExpressionTyper(resolution, readText, { declaredOnly: true });
  try {
    const values = await typer.values(node, place);
    return values.length === 1 ? await typeText(values[0], node, place, resolution) : "mixed";
  } finally {
    typer.dispose();
  }
}

/** The node inside precedence levels and parentheses. */
function unwrapped(node: Node): Node {
  let at = node;
  // Bounded by the depth of the tree.
  for (;;) {
    const isParenthesized = at.type === "primary_expr" && at.childCount === 3 && at.child(0)?.type === "(";
    const inner = at.childCount === 1 ? at.child(0) : isParenthesized ? at.child(1) : null;
    if (!inner?.isNamed) return at;
    at = inner;
  }
}

async function typeText(
  value: Value, node: Node, place: Place, resolution: ResolutionContext,
): Promise<string | null> {
  if (value.kind === "entity" || value.kind === "library") return "mixed";
  if (value.kind === "object") {
    // `Stdio.File()` is a Stdio.File.
    const callee = node.child(0)?.text ?? "";
    const isClass = value.entity.kind === "declaration" && value.entity.decl.kind === "class" &&
      callee.split(".").at(-1) === value.entity.decl.name;
    if (!isClass || node.child(1)?.type !== "(" || !DOTTED_NAME_RE.test(callee)) return "mixed";
    // `object.Class()` creates one too, but a type cannot go through a variable.
    const head = callee.startsWith(".") ? null : await bindName(resolution, place, callee.split(".")[0]);
    const isVariable = head?.kind === "declaration" && ["variable", "parameter"].includes(head.decl.kind);
    return isVariable ? "mixed" : callee;
  }
  const alternatives = typeAlternatives(value.text);
  if (alternatives.length === 1 && alternatives[0] === "void") return null;
  if (alternatives.some(type => type === "void" || type === "mixed" || type === "auto" || type === "zero")) return "mixed";
  if (!TYPE_TEXT_RE.test(value.text) || !canStartDeclaration(value.text.trim())) return "mixed";
  for (const [name] of value.text.matchAll(TYPE_NAME_RE)) {
    if (!PRIMITIVE_TYPES.has(name) && !await meansTheSame(name, value.place, place, resolution)) return "mixed";
  }
  return value.text.replace(/\s+/g, " ").trim();
}

function canStartDeclaration(type: string): boolean {
  const union = UNION_START_RE.exec(type);
  return !union || PRIMITIVE_TYPES.has(union[1]?.trim() ?? "");
}

/** A type is copied from another place, where its names may be bound differently. */
async function meansTheSame(
  name: string, from: Place, to: Place, resolution: ResolutionContext,
): Promise<boolean> {
  const path = name.replace(/\s+/g, "");
  const [there, here] = [await bindPath(resolution, from, path), await bindPath(resolution, to, path)];
  if (!there || !here) return false;
  const [a, b] = [targetOf(there, path), targetOf(here, path)];
  if (!a || !b || a.uri !== b.uri) return false;
  const [p, q] = [a.decl.nameRange.start, b.decl.nameRange.start];
  return p.line === q.line && p.character === q.character;
}

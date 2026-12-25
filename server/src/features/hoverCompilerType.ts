/** Hover with the compiler's type, where the source does not say one (ADR 0051). */

import type { CancellationToken, Hover, MarkupContent, Position } from "vscode-languageserver/node";
import { MarkupKind } from "vscode-languageserver/node";
import type { Node, Tree } from "web-tree-sitter";
import { basename } from "node:path";
import { uriToPath } from "../util/uri";
import { canAskCompiler, compilerTypeAt, placedExpression, type CompilerTypeContext } from "./compilerType";
import { isAccessOperator } from "./expressionType";
import type { Declaration } from "./symbolTable";
import { typeAlternatives } from "./typeText";

/** Types that leave open what a value is, or what a container holds. */
const VAGUE: ReadonlySet<string> = new Set([
  "mixed", "object", "program", "function", "array", "mapping", "multiset",
]);

/** `0`, or an empty container: every type has those, so they say nothing. */
const EMPTY = /^(?:zero|\w+\(zero(?:\s*:\s*zero)?\))$/;

/** Longer expressions are shortened in the label; the cursor shows which one it is. */
const LABEL_LENGTH_MAX = 80;

/** `hover` of a variable, with the type of its initialiser when its declaration is vague. */
export async function withInitialiserType(
  ctx: CompilerTypeContext, uri: string, source: string, tree: Tree, decl: Declaration, hover: Hover, token: CancellationToken,
): Promise<Hover> {
  const declared = decl.declaredType ?? "mixed";
  if (decl.kind !== "variable" || !typeAlternatives(declared).some(type => VAGUE.has(type))) return hover;
  const { line, character } = decl.nameRange.start;
  const equals = tree.rootNode.descendantForPosition({ row: line, column: character })?.nextSibling;
  const initialiser = equals?.type === "=" ? equals.nextSibling : null;
  if (!initialiser) return hover;
  const type = await shownTypeOf(ctx, uri, source, initialiser, token);
  if (type === null || type === declared) return hover;
  const contents = hover.contents as MarkupContent;
  return { ...hover, contents: { ...contents, value: `${contents.value}\n\nInferred from the initialiser: \`${type}\`` } };
}

/** The type of the expression that ends or is joined at `position`, or null. */
export async function expressionTypeHover(
  ctx: CompilerTypeContext, uri: string, source: string, tree: Tree, position: Position, token: CancellationToken,
): Promise<Hover | null> {
  const expression = expressionAt(tree, position);
  if (!expression) return null;
  const type = await shownTypeOf(ctx, uri, source, expression, token);
  if (type === null) return null;
  const text = expression.text.replace(/\s+/g, " ");
  const label = text.length > LABEL_LENGTH_MAX ? `${text.slice(0, LABEL_LENGTH_MAX - 1)}…` : text;
  return { contents: {
    kind: MarkupKind.Markdown, value: `\`\`\`pike\n${type}\n\`\`\`\n\nThe compiler's type of ${codeSpan(label)}`,
  } };
}

/** `text` as Markdown code, also with the backtick of an operator's name in it. */
function codeSpan(text: string): string {
  return text.includes("`") ? `\`\` ${text} \`\`` : `\`${text}\``;
}

/** The type of `node` as hover shows it. Null when the compiler has none, or one that says nothing. */
async function shownTypeOf(
  ctx: CompilerTypeContext, uri: string, source: string, node: Node, token: CancellationToken,
): Promise<string | null> {
  if (isRefusedAutomap(node) || !(await canAskCompiler(ctx, uri))) return null;
  const answer = await compilerTypeAt(ctx, uri, placedExpression(source, node), token);
  if (answer?.status !== "typed" || EMPTY.test(answer.type)) return null;
  if (typeAlternatives(answer.type).includes("mixed")) return null;
  return readable(answer.type, basename(uriToPath(uri)));
}

/** A type with the classes by name: `object(is Stdio.File)` → `Stdio.File`, and this file's without the file. */
function readable(type: string, file: string): string {
  return type
    .replace(/\{ (\w+) = [^{}]* \}/g, "$1")
    .replace(/object\((?:is|implements) ([^()]*(?:\(\)[^()]*)*)\)/g, "$1")
    .replaceAll(`${file}()->`, "");
}

/**
 * What the token at `position` makes: the chain up to a member name, a bracket
 * or an arrow, what parentheses hold, or both sides of an operator.
 */
function expressionAt(tree: Tree, position: Position): Node | null {
  const token = tree.rootNode.descendantForPosition({ row: position.line, column: position.character });
  let part = token;
  while (part?.isNamed && part.parent?.childCount === 1) part = part.parent;
  const whole = part?.parent;
  if (!token || !part || !whole) return null;
  if (whole.type === "postfix_expr") {
    if (!part.isNamed) return whole;
    return token.type === "identifier" && isAccessOperator(part.previousSibling) ? whole : null;
  }
  if (part.isNamed) return null;
  if (whole.type === "primary_expr") return whole;
  const isOperator = whole.childCount === 3 && whole.child(1)?.id === part.id;
  return isOperator && whole.type.endsWith("_expr") && whole.type !== "assign_expr" && whole.type !== "comma_expr" ? whole : null;
}

/**
 * True for `list[*]` that nothing maps over: alone, and before `->`. Pike
 * refuses it, "[*] not supported here", though `typeof` answers for one element.
 */
function isRefusedAutomap(node: Node): boolean {
  const base = node.child(0);
  if (!base) return false;
  if (node.childCount === 1) return isRefusedAutomap(base);
  if (node.type === "lor_expr" || node.type === "land_expr") {
    return [node.child(0), node.child(2)].some(side => side !== null && isRefusedAutomap(side));
  }
  if (node.type !== "postfix_expr") return false;
  if (isAutomap(node)) return true;
  // `list[*][0]` indexes every element.
  if (node.child(1)?.type === "[" && isAutomap(base)) return false;
  return isRefusedAutomap(base);
}

function isAutomap(node: Node): boolean {
  return node.type === "postfix_expr" && node.child(1)?.type === "[" && node.child(2)?.type === "*";
}

/**
 * Quick fixes for calls with the wrong number of arguments.
 *
 * Too few: values of the right types go in as a snippet, for the user to type
 * over. A client without snippet edits gets no fix, because placeholders that
 * stay behind compile and are wrong. Too many: the extra ones are removed when
 * they are literals or plain names, whose evaluation does nothing.
 */

import type { Diagnostic, Position } from "vscode-languageserver/node";
import type { Node } from "web-tree-sitter";
import { messageText } from "./codeActionUnusedVariable";
import type { QuickFixCandidate, QuickFixContext } from "./quickFixTypes";
import { functionArguments, typeAlternatives } from "./typeText";

const TOO_FEW_RE = /^Too few arguments to (\w+) \(got (\d+)\)\./;
const TOO_MANY_RE = /^Too many arguments to (\w+) \(expected (\d+) arguments\)\./;
/** The callee's type, which the server appends to Pike's message. */
const SIGNATURE_RE = /\nGot: (function\(.*\))$/m;

/** A name or a number, string or character. */
const INERT_ARGUMENT_RE = /^(?:\w+|\d+\.\d+|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)+')$/;

/** Calls on one line that are compiled for one diagnostic. */
const CALLS_MAX = 3;

export function missingArgumentCandidates(diag: Diagnostic, ctx: QuickFixContext): QuickFixCandidate[] {
  if (!ctx.snippetEdits) return [];
  const message = messageText(diag);
  const match = TOO_FEW_RE.exec(message);
  const signature = SIGNATURE_RE.exec(message);
  if (!match || !signature) return [];
  const given = Number(match[2]);
  const missing = requiredArguments(signature[1]).slice(given);
  if (missing.length === 0) return [];

  const values = missing.map(placeholderValue);
  const title = `Add missing argument${missing.length > 1 ? "s" : ""} to ${match[1]}: ${missing.join(", ")}`;
  return callsTo(ctx, diag, match[1], count => count === given).map(({ call }) => {
    const at = position(call.lastChild ?? call, "start");
    const range = { start: at, end: at };
    const lead = given > 0 ? ", " : "";
    const stops = values.map((value, i) => `\${${i + 1}:${escapeSnippet(value)}}`);
    return {
      title,
      edits: [{ range, newText: lead + values.join(", ") }],
      snippet: { range, snippet: { kind: "snippet", value: lead + stops.join(", ") } },
    };
  });
}

export function extraArgumentCandidates(diag: Diagnostic, ctx: QuickFixContext): QuickFixCandidate[] {
  const match = TOO_MANY_RE.exec(messageText(diag));
  if (!match) return [];
  const wanted = Number(match[2]);
  const macros = new Set(ctx.table?.declarations.filter(d => d.kind === "macro").map(d => d.name));
  return callsTo(ctx, diag, match[1], count => count > wanted)
    .filter(({ args }) => args.slice(wanted).every(arg =>
      INERT_ARGUMENT_RE.test(arg.text) && !macros.has(arg.text)))
    .map(({ args }) => {
      const extra = args.slice(wanted);
      const start = wanted > 0 ? position(args[wanted - 1], "end") : position(args[0], "start");
      return {
        title: `Remove extra argument${extra.length > 1 ? "s" : ""}: ${extra.map(arg => arg.text).join(", ")}`,
        edits: [{ range: { start, end: position(args[args.length - 1], "end") }, newText: "" }],
      };
    });
}

/**
 * Calls on the reported line that can be the one Pike means. Its name for a
 * function may be longer than the one written: `String.trim_all_whites` is
 * `string_trim_all_whites`. Compiling the fix settles which call it is.
 */
function callsTo(
  ctx: QuickFixContext, diag: Diagnostic, callee: string, fits: (count: number) => boolean,
): { call: Node; args: Node[] }[] {
  const row = diag.range.start.line;
  return ctx.tree.rootNode
    .descendantsOfType("postfix_expr", { row, column: 0 }, { row: row + 1, column: 0 })
    .filter(call => call.child(1)?.type === "(" && call.lastChild?.type === ")" &&
      call.startPosition.row <= row && call.endPosition.row >= row)
    .filter(call => {
      const name = /(?<!\w)\w+$/.exec((call.child(0)?.text ?? "").trimEnd())?.[0];
      return name !== undefined && (name === callee || callee.endsWith(`_${name}`));
    })
    .map(call => ({ call, args: argumentsOf(call) }))
    .filter(({ args }) => fits(args.length))
    .slice(0, CALLS_MAX);
}

/** The arguments written in a call. */
function argumentsOf(call: Node): Node[] {
  const args: Node[] = [];
  let rest = call.children.find(child => child.type === "argument_list")?.child(0) ?? null;
  // Bounded: `a, b, c` nests to the left, one level per argument.
  while (rest?.type === "comma_expr" && rest.childCount === 3) {
    const last = rest.child(2);
    if (last) args.unshift(last);
    rest = rest.child(0);
  }
  if (rest) args.unshift(rest);
  return args;
}

function position(node: Node, edge: "start" | "end"): Position {
  const point = edge === "start" ? node.startPosition : node.endPosition;
  return { line: point.row, character: point.column };
}

/** Types of the arguments a call cannot leave out. */
function requiredArguments(signature: string): string[] {
  const types = functionArguments(signature) ?? [];
  const optional = types.findIndex(type =>
    type.endsWith("...") || typeAlternatives(type).includes("void"));
  return optional < 0 ? types : types.slice(0, optional);
}

/** A value of the type. `0` is a value of every type in Pike. */
function placeholderValue(type: string): string {
  for (const alternative of typeAlternatives(type)) {
    if (/^string\b/.test(alternative)) return '""';
    if (/^float\b/.test(alternative)) return "0.0";
    if (/^array\b/.test(alternative)) return "({})";
    if (/^mapping\b/.test(alternative)) return "([])";
    if (/^multiset\b/.test(alternative)) return "(<>)";
    const lowest = /^int\((\d+)\.\./.exec(alternative);
    if (lowest) return lowest[1];
  }
  return "0";
}

function escapeSnippet(text: string): string {
  return text.replace(/[\\$}]/g, "\\$&");
}

/**
 * What a file passes for a macro's parameter.
 *
 * In `#define LEAVE(ctx) ctx->leave()` only the calls say what `ctx` is. The
 * argument is read as text, because a call can itself stand in a macro body,
 * where the parser sees tokens and not an expression.
 */

import type { Declaration, Location, SymbolTable } from "./symbolTable";

/** Calls of one macro looked at. */
const CALLS_MAX = 32;
/** Characters of a call searched for the argument's end. */
const ARGUMENT_CHARACTERS_MAX = 2_000;

/** The argument for `parameter` at each call of its macro in this file. */
export function macroArguments(
  table: SymbolTable, text: string, parameter: Declaration,
): { text: string; at: Location }[] {
  const macro = table.declarations.find(d =>
    d.kind === "macro" && d.sourceUri === undefined && contains(d, parameter.nameRange.start));
  if (!macro) return [];
  const index = table.declarations
    .filter(d => d.kind === "macro_parameter" && d.scopeId === parameter.scopeId)
    .findIndex(d => d.id === parameter.id);
  const lines = text.split("\n");
  return table.references
    .filter(ref => ref.name === macro.name)
    .slice(0, CALLS_MAX)
    .flatMap(({ loc }) => {
      const rest = [lines[loc.line].slice(loc.character + macro.name.length), ...lines.slice(loc.line + 1, loc.line + 20)];
      const argument = splitArguments(rest.join("\n").slice(0, ARGUMENT_CHARACTERS_MAX))[index]?.trim();
      return argument ? [{ text: argument, at: loc }] : [];
    });
}

function contains({ range }: Declaration, { line, character }: Location): boolean {
  const { start, end } = range;
  const startsBefore = start.line < line || (start.line === line && start.character <= character);
  return startsBefore && (end.line > line || (end.line === line && end.character >= character));
}

/** The arguments of a call, from the text after its name; none when it is no call. */
function splitArguments(text: string): string[] {
  const open = /^\s*\(/.exec(text);
  if (!open) return [];
  const parts: string[] = [""];
  let depth = 0;
  // Strings and character constants are one token: they may hold a comma.
  for (const [token] of text.slice(open[0].length).matchAll(/"(?:[^"\\]|\\[^])*"|'(?:[^'\\]|\\.)+'|[^]/g)) {
    if (depth === 0 && token === ")") return parts;
    if (depth === 0 && token === ",") { parts.push(""); continue; }
    if (/^[([{]$/.test(token)) depth++;
    if (/^[)\]}]$/.test(token)) depth--;
    parts[parts.length - 1] += token;
  }
  return [];
}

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
  table: SymbolTable, lines: readonly string[], parameter: Declaration,
): { text: string; at: Location }[] {
  const macro = table.declarations.find(d =>
    d.kind === "macro" && d.sourceUri === undefined && contains(d, parameter.nameRange.start));
  if (!macro) return [];
  const index = table.declarations
    .filter(d => d.kind === "macro_parameter" && d.scopeId === parameter.scopeId)
    .findIndex(d => d.id === parameter.id);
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
export function splitArguments(text: string): string[] {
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

/** The rest of a `#define` from a position on, its continued lines joined. */
export function definitionText(lines: readonly string[], line: number, character: number): string {
  const parts = [lines[line]?.slice(character) ?? ""];
  for (let next = line + 1; /\\\r?$/.test(parts[parts.length - 1]) && next < lines.length; next++) {
    parts[parts.length - 1] = parts[parts.length - 1].replace(/\\\r?$/, "");
    parts.push(lines[next]);
  }
  return parts.join(" ");
}

/**
 * Does the macro use its argument as a name, and not as a value? With
 * `#define GET(o, n) ((o)->n)`, `GET(x, size)` names a member of `x`, whatever
 * `size` is where the call stands. The same goes for `#n` and `get_##n`.
 */
export function takesName(definition: string, argument: number): boolean {
  const parameters = splitArguments(definition);
  const name = parameters[argument]?.trim();
  if (!name || !/^\w+$/.test(name)) return false;
  const body = definition.slice(definition.indexOf(")") + 1);
  return new RegExp(`(?:->\\??|\\.|::|#)\\s*${name}\\b|\\b${name}\\s*##`).test(body);
}

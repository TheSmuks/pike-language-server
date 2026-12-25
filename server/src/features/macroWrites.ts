/**
 * Macros that assign a variable. `SET(x);` changes `x`, and the tree shows a
 * call. Neither does `RESET;`, whose text spells the name itself.
 */

import type { ExpressionSources } from "./expressionSources";
import { hasWord, namesOf } from "./identifierText";
import { includedHeaders } from "./includedName";
import { definitionText, splitArguments } from "./macroArguments";
import type { Place } from "./nameBinding";
import { codeOf } from "./receiverText";
import type { SymbolTable } from "./symbolTable";
import type { ResolutionContext } from "./workspaceResolution";

interface Macro { name: string; body: string }

/** An assignment of any kind in a macro's text, `==`, `<=` and `!=` apart. */
const ASSIGNING = /(?:^|[^=!<>])=(?!=)|(?:<<|>>)=|\+\+|--|\bsscanf\b|\bforeach\b/;
/** Characters of a call read for its arguments. */
const CALL_CHARS_MAX = 2_000;

/** Read once for each version of a file. */
const known = new WeakMap<SymbolTable, Promise<readonly Macro[]>>();

/** Can a macro used in `code` assign the variable? Then nothing says what it holds. */
export async function isAssignedByMacro(
  ctx: ResolutionContext, sources: ExpressionSources, { table, uri }: Place, name: string, code: string,
): Promise<boolean> {
  const files = [{ table, uri }, ...await includedHeaders(ctx, table, uri)];
  const macros = new Map((await Promise.all(files.map(file => macrosOf(sources, file.table, file.uri)))).flat().map(macro => [macro.name, macro]));
  if (macros.size === 0) return false;
  const used = new Set(namesOf(code).flatMap(({ name: word }) => macros.get(word) ?? []));
  return [...used].some(macro => {
    const expanded = expandedBy(macro, macros);
    return expanded.some(({ body }) => ASSIGNING.test(body)) &&
      (expanded.some(({ body }) => hasWord(body, name)) || isPassed(code, macro.name, name));
  });
}

/** The macro and those its text uses, directly or not. */
function expandedBy(macro: Macro, macros: ReadonlyMap<string, Macro>): Macro[] {
  const expanded = new Set([macro]);
  // Bounded: a set holds each macro of the file once, also while it is iterated.
  for (const { body } of expanded) {
    for (const { name } of namesOf(body)) {
      const inner = macros.get(name);
      if (inner) expanded.add(inner);
    }
  }
  return [...expanded];
}

function macrosOf(sources: ExpressionSources, table: SymbolTable, uri: string): Promise<readonly Macro[]> {
  let macros = known.get(table);
  if (!macros) known.set(table, macros = readMacros(sources, table, uri));
  return macros;
}

async function readMacros(sources: ExpressionSources, table: SymbolTable, uri: string): Promise<readonly Macro[]> {
  const declared = table.declarations.filter(({ kind, sourceUri }) => kind === "macro" && sourceUri === undefined);
  if (declared.length === 0) return [];
  const lines = await sources.linesOf(uri);
  return declared.map(({ name, nameRange: { end } }) => ({ name, body: codeOf(definitionText(lines, end.line, end.character)) }));
}

/** Does the code pass the variable to the macro? */
function isPassed(code: string, macro: string, name: string): boolean {
  for (const { index } of code.matchAll(new RegExp(String.raw`(?<!\w)${macro}(?=\s*\()`, "g"))) {
    const start = index + macro.length;
    if (splitArguments(code.slice(start, start + CALL_CHARS_MAX)).some(argument => hasWord(argument, name))) return true;
  }
  return false;
}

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

interface Macro { name: string; /** The names in its text. */ words: ReadonlySet<string>; isAssigning: boolean }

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
  const assigning = expandingTo(macros, ({ isAssigning }) => isAssigning);
  if (assigning.size === 0) return false;
  const naming = expandingTo(macros, ({ words }) => words.has(name));
  return namesOf(code).some(({ name: word, start }) =>
    assigning.has(word) && (naming.has(word) || isPassedAt(code, start + word.length, name)));
}

/** The names of the macros whose text is of a kind, itself or by the macros it uses. */
function expandingTo(macros: ReadonlyMap<string, Macro>, isOfKind: (macro: Macro) => boolean): ReadonlySet<string> {
  const users = new Map([...macros.keys()].map((name): [string, string[]] => [name, []]));
  for (const { name, words } of macros.values()) for (const word of words) users.get(word)?.push(name);
  const found = new Set([...macros.values()].filter(isOfKind).map(({ name }) => name));
  // Bounded: a set holds each macro once, also while it is iterated.
  for (const name of found) for (const user of users.get(name) ?? []) found.add(user);
  return found;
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
  return declared.map(({ name, nameRange: { end } }) => {
    const body = codeOf(definitionText(lines, end.line, end.character));
    return { name, words: new Set(namesOf(body).map(({ name: word }) => word)), isAssigning: ASSIGNING.test(body) };
  });
}

/** Does the call that starts at the place pass the variable? */
function isPassedAt(code: string, start: number, name: string): boolean {
  const call = code.slice(start, start + CALL_CHARS_MAX);
  return splitArguments(call).some(argument => hasWord(argument, name));
}

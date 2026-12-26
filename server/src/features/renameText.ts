/**
 * What the text says that the symbol tables do not, asked before a rename.
 *
 * A table has no reference for what the parser could not read, and a name can
 * be written differently from how it is used (`` `size `` is `x->size`).
 * Counted on a third of Roxen 6.1, 0.3 % of the names in code have no entry.
 */

import type { Occurrences } from "./occurrences";
import type { Declaration, Range, SymbolTable } from "./symbolTable";
import type { WorkspaceIndex } from "./workspaceIndex";
import { readDocument } from "./accessResolver";
import { NAME_CHARACTER, wordsIn } from "./identifierText";
import { unreadableFiles } from "../parser";
import { isWrittenInFile } from "./query";
import { receiverSourceOf } from "./receiverText";
import { declarationsNamed, pathDeclarations, referencesNamed } from "./tableLookup";

/** Directives whose words are text, not names. */
const TEXT_DIRECTIVE = /^\s*#\s*(?:!|(?:pragma|error|warning|include|pike|line|charset|string|require|endif|else)\b)/;

export interface Spelling { uri: string; line: number; character: number }

/** Is it the getter `` int `total() ``, or the setter, of what is used as `total`? */
function isAccessor({ kind, name, nameRange: { start, end } }: Declaration): boolean {
  return kind === "variable" && start.line === end.line && end.character - start.character > name.length;
}

/** The name itself: behind the `` ` `` of a getter, and without the `=` of a setter. */
export function writtenName(decl: Declaration): Range {
  if (!isAccessor(decl)) return decl.nameRange;
  const { line, character } = decl.nameRange.start;
  return { start: { line, character: character + 1 }, end: { line, character: character + 1 + decl.name.length } };
}

/** A place that spells the name and is in no table, or null. `isKnown` tells of those that something else has read. */
export async function unrecordedSpelling(
  index: WorkspaceIndex, found: Occurrences, isKnown: (place: Spelling) => boolean = () => false,
): Promise<Spelling | null> {
  // `` `total `` is the getter's own name, or another class's.
  const before = found.declarations.some(({ decl }) => isAccessor(decl)) ? "" : "`";
  const word = new RegExp(`(?<![${before}\\p{L}\\p{M}\\p{N}_])${found.name}(?!${NAME_CHARACTER})`, "gu");
  for (const { table, uri } of found.files) {
    const text = await readDocument(index, uri);
    if (!text?.includes(found.name)) continue;
    const recorded = recordedPlaces(table, found.name);
    const lines = receiverSourceOf(uri, text).code.split("\n");
    for (const [line, code] of lines.entries()) {
      if (!code.includes(found.name) || TEXT_DIRECTIVE.test(code)) continue;
      for (const { index: character } of code.matchAll(word)) {
        if (!recorded(line, character) && !isKnown({ uri, line, character })) return { uri, line, character };
      }
    }
  }
  return null;
}

/** The first place that spells the name in a file that the parser refuses, which no table tells of. */
export async function refusedSpelling(index: WorkspaceIndex, name: string): Promise<Spelling | null> {
  for (const uri of unreadableFiles()) {
    const text = await readDocument(index, uri) ?? "";
    const [offset] = wordsIn(text, name);
    if (offset === undefined) continue;
    const before = text.slice(0, offset).split("\n");
    return { uri, line: before.length - 1, character: before[before.length - 1].length };
  }
  return null;
}

function recordedPlaces(table: SymbolTable, name: string): (line: number, character: number) => boolean {
  const starts = [
    ...referencesNamed(table, name).map(ref => ref.loc),
    ...declarationsNamed(table, name).filter(decl => isWrittenInFile(table, decl)).map(decl => writtenName(decl).start),
  ];
  const known = new Set(starts.map(({ line, character }) => `${line}:${character}`));
  const paths = pathDeclarations(table).filter(decl => isWrittenInFile(table, decl)).map(decl => decl.range);
  return (line, character) => known.has(`${line}:${character}`) ||
    paths.some(({ start, end }) => line >= start.line && line <= end.line);
}

/** A place to edit that does not read as the name there, or null. */
export async function misspelledPlace(
  index: WorkspaceIndex, name: string, places: readonly Spelling[],
): Promise<Spelling | null> {
  const texts = new Map<string, string[]>();
  for (const place of places) {
    let lines = texts.get(place.uri);
    if (!lines) texts.set(place.uri, lines = (await readDocument(index, place.uri) ?? "").split("\n"));
    if (!lines[place.line]?.startsWith(name, place.character)) return place;
  }
  return null;
}

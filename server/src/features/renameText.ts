/**
 * What the text says that the symbol tables do not, asked before a rename.
 *
 * A table has no reference for what the parser could not read, and a name can
 * be written differently from how it is used (`` `size `` is `x->size`).
 * Counted on a third of Roxen 6.1, 0.3 % of the names in code have no entry.
 */

import type { Occurrences } from "./occurrences";
import type { SymbolTable } from "./symbolTable";
import type { WorkspaceIndex } from "./workspaceIndex";
import { readDocument } from "./accessResolver";
import { isWrittenInFile } from "./query";
import { codeOf } from "./receiverText";
import { declarationsNamed, pathDeclarations, referencesNamed } from "./tableLookup";

/** Directives whose words are text, not names. */
const TEXT_DIRECTIVE = /^\s*#\s*(?:!|(?:pragma|error|warning|include|pike|line|charset|string|require|endif|else)\b)/;

interface Spelling { uri: string; line: number; character: number }

/** A place that spells the name and is in no table, or null. */
export async function unrecordedSpelling(index: WorkspaceIndex, found: Occurrences): Promise<Spelling | null> {
  const word = new RegExp(`(?<![\\w\`])${found.name}(?!\\w)`, "g");
  for (const { table, uri } of found.files) {
    const text = await readDocument(index, uri);
    if (!text?.includes(found.name)) continue;
    const recorded = recordedPlaces(table, found.name);
    const lines = codeOf(text).split("\n");
    for (const [line, code] of lines.entries()) {
      if (!code.includes(found.name) || TEXT_DIRECTIVE.test(code)) continue;
      for (const { index: character } of code.matchAll(word)) {
        if (!recorded(line, character)) return { uri, line, character };
      }
    }
  }
  return null;
}

function recordedPlaces(table: SymbolTable, name: string): (line: number, character: number) => boolean {
  const starts = [
    ...referencesNamed(table, name).map(ref => ref.loc),
    ...declarationsNamed(table, name).filter(decl => isWrittenInFile(table, decl)).map(decl => decl.nameRange.start),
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

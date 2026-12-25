/**
 * textDocument/documentHighlight: the uses in one file of what the cursor names.
 *
 * They are the places Find References lists in that file. An editor asks at
 * every move of the cursor, so the workspace is not scanned first: what an
 * unread file could add is an override between two classes used here.
 */

import {
  type CancellationToken, type DocumentHighlight, DocumentHighlightKind,
} from "vscode-languageserver/node";
import type { NavigationContext } from "./navigationHandler";
import { listedUses } from "./crossFileReferences";
import { nameQueryAt } from "./navigationGoTo";
import { occurrencesAt } from "./occurrences";
import { declOccurrenceRangeAt, getDefinitionAt, getLocalDeclarationAt, getReferencesTo, isWrittenInFile } from "./query";
import { writtenName } from "./renameText";
import type { Location, Range, SymbolTable } from "./symbolTable";
import { normalizeUri } from "../util/uri";

interface Named { loc: Location; name: string }

export async function handleDocumentHighlight(
  ctx: NavigationContext,
  params: { textDocument: { uri: string }; position: Location },
  token: CancellationToken,
): Promise<DocumentHighlight[] | null> {
  if (token.isCancellationRequested) return null;
  const { uri } = params.textDocument;
  const table = await ctx.getSymbolTable(uri);
  if (!table || token.isCancellationRequested) return null;
  const source = ctx.documents.get(uri)?.getText();
  if (!source) return null;

  const { at } = nameQueryAt(ctx, table, params);
  const home = normalizeUri(uri);
  const found = await occurrencesAt(ctx.index, uri, at, { token, within: home });
  if (!found) return namedNowhere(table, at, source);
  const declared = found.declarations.filter(({ uri }) => uri === home).map(({ decl }) => writtenName(decl));
  return highlights(declared, listedUses(ctx.index, found).map(({ ref }) => ref), source);
}

/** A builtin, or an inherit that leads nowhere: the name at the cursor is an occurrence all the same. */
function namedNowhere(table: SymbolTable, { line, character }: Location, source: string): DocumentHighlight[] | null {
  const decl = getDefinitionAt(table, line, character) ?? getLocalDeclarationAt(table, line, character);
  const own = decl && isWrittenInFile(table, decl) && (declOccurrenceRangeAt(decl, line, character) ?? decl.nameRange);
  return highlights(own ? [own] : [], getReferencesTo(table, line, character), source);
}

function highlights(declared: readonly Range[], uses: readonly Named[], source: string): DocumentHighlight[] | null {
  const lines = source.split("\n");
  const all: DocumentHighlight[] = declared.map(({ start, end }) => ({ range: { start, end }, kind: DocumentHighlightKind.Write }));
  for (const { loc: { line, character }, name } of uses) {
    const range = { start: { line, character }, end: { line, character: character + name.length } };
    all.push({ range, kind: isAssigned(lines[line] ?? "", range.end.character) ? DocumentHighlightKind.Write : DocumentHighlightKind.Read });
  }
  // The first wins: a declaration can be recorded as a use of itself.
  const places = new Map(all.reverse().map(each => [`${each.range.start.line}:${each.range.start.character}`, each]));
  return places.size > 0 ? [...places.values()].reverse() : null;
}

/** An occurrence followed by a lone assignment operator is a write. */
function isAssigned(line: string, end: number): boolean {
  return /^\s*=(?!=)/.test(line.slice(end));
}

/**
 * `#include HEAD`, with the header's name in a macro.
 *
 * The preprocessor replaces the macro first: `#define HEAD "names.h"` and
 * `#include HEAD` give the names of names.h, also through a second macro, under
 * Pike 8.0.1116 and 8.0.1956. The grammar has no rule for it and leaves an
 * error node, so the directive is read from the text.
 */

import type { Node } from 'web-tree-sitter';
import type { BuildState, Declaration, Range, Reference } from './symbolTable';
import { findScopeAtPosition } from './scope-helpers';
import { addDeclaration } from './scopeBuilder';

const DIRECTIVE = /^([ \t]*#[ \t]*include[ \t]+)([A-Za-z_]\w*)/;
/** Definitions of one macro that name a header. With more, which one it is counts as not known. */
const HEADERS_MAX = 8;

interface Named { name: string; nameRange: Range }
type Macros = ReadonlyMap<string, readonly Declaration[]>;

/**
 * An `include` declaration for each header that such a line can mean; one named
 * like the macro when the file does not say, see `leadsNowhere`. Returns the
 * uses of the macros, for the table that is still to get its references.
 */
export function collectMacroIncludes(root: Node, state: BuildState): Reference[] {
  // Asked first: hardly a file has one, and most have an `include`.
  if (!/^[ \t]*#[ \t]*include[ \t]+[A-Za-z_]/m.test(state.sourceText)) return [];
  const lines = state.sourceText.split('\n');
  const macros = macrosOf(state);
  const headersByName = new Map<string, Named[]>();
  const uses: Reference[] = [];
  for (const [line, text] of lines.entries()) {
    const directive = DIRECTIVE.exec(text);
    if (!directive) continue;
    const { 1: { length: character }, 2: name } = directive;
    // A line of a comment that spans several.
    if (root.descendantForPosition({ row: line, column: character })?.type.includes('comment')) continue;
    const macro = macros.get(name)?.[0];
    uses.push({ name, loc: { line, character }, kind: 'identifier', resolvesTo: macro?.id ?? null, confidence: macro ? 'high' : 'low' });
    let headers = headersByName.get(name);
    if (!headers) headersByName.set(name, headers = headersOf(name, lines, macros));
    const unknown = { name, nameRange: { start: { line, character }, end: { line, character: character + name.length } } };
    const range = { start: { line, character: 0 }, end: { line, character: text.length } };
    const scopeId = findScopeAtPosition(state, line, character) ?? state.scopes[0].id;
    for (const header of headers.length > 0 && headers.length <= HEADERS_MAX ? headers : [unknown]) addDeclaration(state, { ...header, kind: 'include', range, scopeId });
  }
  return uses;
}

function macrosOf({ declarations }: BuildState): Macros {
  const macros = new Map<string, Declaration[]>();
  for (const decl of declarations) {
    if (decl.kind !== 'macro') continue;
    const known = macros.get(decl.name);
    if (known) known.push(decl);
    else macros.set(decl.name, [decl]);
  }
  return macros;
}

/** The paths in the definitions of a macro, one for each branch of an `#if`. */
function headersOf(wanted: string, lines: readonly string[], macros: Macros): Named[] {
  const headers: Named[] = [];
  const names = new Set([wanted]);
  // A Set iterates over what is added on the way, and holds each macro once.
  for (const name of names) {
    for (const { nameRange, functionLike } of macros.get(name) ?? []) {
      const { line, character } = nameRange.end;
      const body = functionLike ? null : /^([ \t]+)("[^"]*"|<[^>]*>|[A-Za-z_]\w*)/.exec(lines[line].slice(character));
      if (!body) continue;
      const start = character + body[1].length;
      const range = { start: { line, character: start }, end: { line, character: start + body[2].length } };
      if (/^\w/.test(body[2])) names.add(body[2]);
      else headers.push({ name: body[2], nameRange: range });
    }
  }
  return headers;
}

/** Is it an `#include` of a macro that the file does not define? What it brings in is not known. */
export const leadsNowhere = ({ kind, name }: Declaration): boolean => kind === 'include' && /^\w/.test(name);

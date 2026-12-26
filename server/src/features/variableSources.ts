/**
 * What says the type of a variable that is declared `object x` or `mixed x`:
 * its documentation, and the assignments near the place that reads it.
 */

import type { Declaration, Location, Reference } from "./symbolTable";
import type { DeclarationEntity, Place } from "./nameBinding";
import { scopeChain, isProgram } from "./programPaths";
import type { ReceiverSource } from "./receiverText";
import { holds } from "./scope-helpers";
import { referencesNamed } from "./tableLookup";

/** Lines of one doc comment that are read. */
const DOC_LINES_MAX = 200;
/** Assignments of one variable that are followed, the nearest first. */
const ASSIGNMENTS_MAX = 8;

const DOC_LINE = /^\s*\/\/!/;
const DOCUMENTED = /^\s*\/\/!\s*@decl\s+(?:(?:protected|private|public|final|static|local|optional|inline)\s+)*(\S.*)$/s;

/**
 * The type that the doc comment right above or below gives the variable, as in
 *
 *     object root_id;
 *     //! @decl RequestID root_id;
 */
export function documentedType(lines: readonly string[], { name, range, nameRange }: Declaration): string | null {
  for (const step of [1, -1]) {
    let line = step > 0 ? Math.max(range.end.line, nameRange.end.line) : range.start.line;
    for (let read = 0; read < DOC_LINES_MAX; read++) {
      line += step;
      if (!DOC_LINE.test(lines[line] ?? "")) break;
      const [, declaration = ""] = DOCUMENTED.exec(lines[line]) ?? [];
      const typeAndName = declaration.trimEnd().replace(/;$/, "").trimEnd();
      const [documented] = /(?<!\w)\w+$/.exec(typeAndName) ?? [];
      if (documented === name) return typeAndName.slice(0, -name.length).trimEnd() || null;
    }
  }
  return null;
}

/**
 * The expressions assigned to the variable in the function that reads it, the
 * nearest one above the reading place first. A local has no others. What
 * another function assigns to a member is left out: it says less, and there
 * can be any number.
 */
export function assignedNear(
  source: ReceiverSource, { uri, decl }: DeclarationEntity, use: Place,
): Array<{ text: string; at: Location }> {
  const { table } = use;
  const around = scopeChain(table, use.scopeId);
  const program = around.findIndex(isProgram);
  const body = around.slice(0, program < 0 ? undefined : program).at(-1);
  if (!body) return [];
  // What an inherited file declares has no place in this table, or a copy.
  const isIt = ({ resolvesTo }: Reference): boolean => uri === use.uri ? resolvesTo === decl.id
    : resolvesTo === null || table.declById.get(resolvesTo)?.sourceUri !== undefined;
  const places = referencesNamed(table, decl.name)
    .filter(ref => isIt(ref) && holds(body.range, ref.loc))
    .map(({ loc }) => loc);
  const above = places.filter(loc => isBefore(loc, use.at)).sort((a, b) => isBefore(a, b) ? 1 : -1);
  const below = places.filter(loc => !isBefore(loc, use.at)).sort((a, b) => isBefore(a, b) ? -1 : 1);
  return [...above, ...below].flatMap((at) => {
    const text = source.assignedAt(at, decl.name);
    return text === null ? [] : [{ text, at }];
  }).slice(0, ASSIGNMENTS_MAX);
}

function isBefore(a: Location, b: Location): boolean {
  return a.line < b.line || (a.line === b.line && a.character < b.character);
}

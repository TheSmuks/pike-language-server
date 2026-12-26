/**
 * Functions that look a member up by a name they are given.
 *
 * With `mixed pick(object thing, string key) { return thing[key]; }`, the
 * string in `pick(item, "cost")` names a member of `item`, though the file that
 * says it may name no program at all. Which functions do that is read from
 * their text, also through another function; what `thing` can be is asked of its
 * type, so the `key` of a mapping counts for nothing.
 */

import type { Declaration, Location, Reference } from "./symbolTable";
import { accessedMembers } from "./accessTarget";
import type { ExpressionTyper } from "./expressionType";
import { bindName, placeOfReference } from "./nameBinding";
import { isAccess, isWrittenInFile } from "./query";
import type { SourceFile } from "./programPaths";
import type { CallArgument } from "./receiverText";
import { containsRange } from "./scope-helpers";
import { declarationsNamed, referencesAt, referencesNamed } from "./tableLookup";
import type { ResolutionContext } from "./workspaceResolution";
import type { RequestTurn } from "../util/requestTurn";

/** Functions of Pike that index their first argument, or its elements, with a string. */
export const INDEXERS: ReadonlySet<string> = new Set([
  "map", "filter", "has_index", "column", "rows", "object_variablep", "`->", "`->=", "`[]", "`[]=",
]);

export interface PassedNameSearch {
  ctx: ResolutionContext;
  typer: ExpressionTyper;
  files: readonly SourceFile[];
  turn: RequestTurn;
  /** Can what is indexed at the place, as in `thing[key]`, have the member that is asked about? */
  canReach: (file: SourceFile, at: Location) => Promise<boolean>;
}

/** Parameters that one search remembers. One read again costs time and no more. */
const HANDLED_MAX_ENTRIES = 10_000;

/** One parameter of a function or macro, by its position. */
interface Parameter { file: SourceFile; decl: Declaration; argument: number }
/** What a function does with it. */
interface Handling { looksUp: boolean; passesTo: Parameter[] }

/** Does a function look up a member by what it gets as this argument? One search keeps what it has read. */
export class PassedNames {
  private readonly handled = new Map<string, Promise<Handling>>();

  constructor(private readonly search: PassedNameSearch) {}

  async areLookedUpBy(file: SourceFile, call: CallArgument): Promise<boolean> {
    const parameters = new Map((await this.called(file, call)).map(each => [keyOf(each), each]));
    // A Map iterates over what is added on the way, and holds each parameter once.
    for (const [key, next] of parameters) {
      let handling = this.handled.get(key);
      if (!handling) {
        if (this.handled.size >= HANDLED_MAX_ENTRIES) this.handled.clear();
        this.handled.set(key, handling = this.handlingOf(next));
      }
      const { looksUp, passesTo } = await handling;
      if (looksUp) return true;
      for (const other of passesTo) if (!parameters.has(keyOf(other))) parameters.set(keyOf(other), other);
    }
    return false;
  }

  /** The functions a call can mean; every one of that name when nothing says which. */
  private async called(file: SourceFile, { name, at, argument }: CallArgument): Promise<Parameter[]> {
    const { ctx, typer, files } = this.search;
    const { table, uri } = file;
    const ref = referencesAt(table, at.line, at.character)[0];
    const found = ref && isAccess(ref)
      ? (await accessedMembers(ctx, typer, table, uri, ref)).found
      : [await bindName(ctx, placeOfReference(table, uri, ref ?? { name, loc: at, kind: "call", resolvesTo: null, confidence: "low" }), name)];
    const bound = found.flatMap(entity => entity?.kind === "declaration" ? [{ file: { table: entity.table, uri: entity.uri }, decl: entity.decl, argument }] : []);
    if (bound.length > 0) return bound;
    return files.flatMap(each => declarationsNamed(each.table, name).filter(decl => isWrittenInFile(each.table, decl))
      .map(decl => ({ file: each, decl, argument })));
  }

  private async handlingOf(parameter: Parameter): Promise<Handling> {
    const { typer, turn, canReach } = this.search;
    const { file } = parameter;
    const passesTo: Parameter[] = [];
    for (const { loc, name } of usesOf(parameter)) {
      await turn.next();
      const source = await typer.sources.sourceOf(file.uri);
      if (source?.isIndex(loc, name.length)) {
        if (await canReach(file, loc)) return { looksUp: true, passesTo };
        continue;
      }
      const call = source?.argumentAt(loc, name.length);
      if (!call) continue;
      if (INDEXERS.has(call.name)) return { looksUp: true, passesTo };
      passesTo.push(...await this.called(file, call));
    }
    return { looksUp: false, passesTo };
  }
}

const keyOf = ({ file, decl, argument }: Parameter): string =>
  `${file.uri}#${decl.nameRange.start.line}:${decl.nameRange.start.character}#${argument}`;

/** Where a function or macro uses its parameter. */
function usesOf({ file: { table }, decl, argument }: Parameter): Reference[] {
  if (decl.kind !== "function" && decl.kind !== "macro") return [];
  const scope = table.scopes.find(({ kind, parentId, range }) =>
    (kind === "function" || kind === "macro") && parentId === decl.scopeId && containsRange(decl.range, range));
  const parameters = (scope?.declarations ?? []).map(id => table.declById.get(id)).filter(each =>
    each?.kind === "parameter" || each?.kind === "macro_parameter");
  const parameter = parameters[argument];
  return parameter ? referencesNamed(table, parameter.name).filter(({ resolvesTo }) => resolvesTo === parameter.id) : [];
}

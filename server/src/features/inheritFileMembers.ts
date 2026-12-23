/**
 * Members an inherit contributes, following the chain.
 *
 * `inherit "global_variables";` names a whole FILE, and in Pike that file is
 * itself a program: everything it declares at top level becomes a member, and
 * so does everything *it* inherits. `roxen.pike` calls
 * `::remove_configuration(name)` whose declaration sits two files up, in
 * `read_config.pike`, reached through `global_variables.pike`.
 *
 * `inherit User;` names a CLASS, which may live in another file too: in a
 * Roxen user database it is the one roxenloader makes global. Each inherit is
 * resolved the way Go to Definition resolves it, so `::` offers the members of
 * the program that following the inherit opens.
 */

import type { CompletionItem } from "vscode-languageserver/node";
import type { SymbolTable, Declaration, Scope } from "./symbolTable";
import { getDeclarationsInScope } from "./symbolTable";
import { declToCompletionItem } from "./completion-items";
import { findClassScope } from "./typeResolver";

/**
 * How far the inherit chain is followed.
 *
 * Roxen's deepest run is four files (`roxen.pike` → `global_variables` →
 * `read_config` → `newdecode`); the bound exists so a cyclic or pathological
 * chain cannot stall a completion request, not because depth 8 is meaningful.
 */
const MAX_INHERIT_DEPTH = 8;

/** The index surface this module needs — a subset of WorkspaceIndex. */
export interface InheritIndex {
  getOrIndexSymbolTable(uri: string): Promise<SymbolTable | null>;
  resolveInherit(path: string, isString: boolean, from: string): Promise<string | null>;
  resolveCrossFileDefinition(
    uri: string, line: number, character: number,
  ): Promise<{ uri: string; decl: Declaration } | null>;
}

/** True when an inherit path is a string literal, quotes included. */
export function isStringLiteralInherit(name: string): boolean {
  return name.length >= 2 && name.startsWith('"') && name.endsWith('"');
}

/** A program an inherit names: the scope holding its members, and its file. */
interface InheritedProgram { uri: string; table: SymbolTable; scope: Scope }

async function resolveInheritedProgram(
  index: InheritIndex,
  inherit: Declaration,
  fromUri: string,
): Promise<InheritedProgram | null> {
  // The last name of the path: the ones before it name the modules around it.
  const { line, character } = inherit.nameRange.end;
  // An inherit written in an `#include`d header carries the header's positions.
  const writtenIn = inherit.sourceUri ?? fromUri;
  const target = await index.resolveCrossFileDefinition(writtenIn, line, character - 1);
  if (target) {
    const table = await index.getOrIndexSymbolTable(target.uri);
    const scope = table && programScopeOf(table, target.decl);
    if (table && scope) return { uri: target.uri, table, scope };
  }
  if (isStringLiteralInherit(inherit.name)) return null;
  // A bare identifier can name a sibling FILE, not only a module: Pike
  // 8.0.1116 accepts `inherit base;` against a sibling `base.pike` and
  // resolves `::describe_base()` through it. The identifier route misses that
  // spelling on some layouts, so the same path is retried as a file name.
  const uri = await index.resolveInherit(`"${inherit.name}"`, true, fromUri);
  const table = uri ? await index.getOrIndexSymbolTable(uri) : null;
  const scope = table?.scopes.find(s => s.kind === "file");
  return uri && table && scope ? { uri, table, scope } : null;
}

/**
 * The class scope of `decl`, or the file scope when the target is a whole file
 * (the resolver marks that with a declaration that has no id).
 */
function programScopeOf(table: SymbolTable, decl: Declaration): Scope | null {
  if (decl.id < 0) return table.scopes.find(s => s.kind === "file") ?? null;
  return findClassScope(table, decl);
}

/**
 * Completion items for every member the program an inherit names contributes,
 * following that program's own inherits.
 *
 * Names already in `seenNames` are skipped, so a member declared closer to the
 * caller keeps its own entry — Pike resolves `::name` to the nearest
 * definition on the chain, and so does this.
 */
export async function collectInheritedMembers(
  index: InheritIndex,
  inherit: Declaration,
  fromUri: string,
  seenNames: Set<string>,
): Promise<CompletionItem[]> {
  const items: CompletionItem[] = [];
  await collectInto(index, inherit, fromUri, seenNames, items, new Set(), 0);
  return items;
}

async function collectInto(
  index: InheritIndex,
  inherit: Declaration,
  fromUri: string,
  seenNames: Set<string>,
  items: CompletionItem[],
  visited: Set<string>,
  depth: number,
): Promise<void> {
  if (depth > MAX_INHERIT_DEPTH) return;
  const program = await resolveInheritedProgram(index, inherit, fromUri);
  if (!program) return;
  const key = `${program.uri}#${program.scope.id}`;
  if (visited.has(key)) return;
  visited.add(key);

  for (const decl of getDeclarationsInScope(program.table, program.scope.id)) {
    if (seenNames.has(decl.name)) continue;
    seenNames.add(decl.name);
    items.push(declToCompletionItem(decl, 0, program.table));
  }
  for (const declId of program.scope.declarations) {
    const next = program.table.declById.get(declId);
    if (next?.kind !== "inherit") continue;
    await collectInto(index, next, program.uri, seenNames, items, visited, depth + 1);
  }
}

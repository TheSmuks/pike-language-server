/**
 * Cross-file Find References: the sweep over a declaration's dependents.
 *
 * Split from workspaceResolution.ts to keep both files under the 500-line
 * gate. A candidate is an unresolved name (or a reference to an inherited
 * clone) in a file that depends on the target's file; it is kept only when it
 * binds to the target under the same rules definition uses.
 */

import { getDefinitionAt, getReferencesTo, type SymbolTable, type Declaration, type Reference } from "./symbolTable";
import { normalizeUri } from "../util/uri";
import { resolveTypeName } from "./scope-helpers";
import { getFile, resolveUnresolvedReference, type ResolutionContext, type ResolvedPrograms } from "./workspaceResolution";

/**
 * Check whether a declaration is a class member (lives inside a class scope).
 */
function isClassMember(decl: Declaration, table: SymbolTable): boolean {
  // Only method/variable/constant/enum_member can be class members.
  if (decl.kind !== "method" && decl.kind !== "variable" &&
      decl.kind !== "constant" && decl.kind !== "enum_member") {
    return false;
  }
  // Find a class scope whose declarations[] contains this decl's ID.
  return table.scopes.some(
    s => s.kind === "class" && s.declarations.includes(decl.id),
  );
}

/**
 * Find the class name that owns a member declaration.
 * Returns the class name, or null if the declaration is not a class member.
 */
function findOwningClassName(decl: Declaration, table: SymbolTable): string | null {
  const classBodyScope = table.scopes.find(
    s => s.kind === "class" && s.declarations.includes(decl.id),
  );
  if (!classBodyScope) return null;

  const classDecl = table.declarations.find(
    d => d.kind === "class" && d.scopeId === classBodyScope.parentId,
  );
  return classDecl?.name ?? null;
}

/**
 * Collect references in a dependent file that match the target name and
 * are unresolved (inherited/imported symbols have resolvesTo=null).
 */
function findMatchingRefs(
  table: SymbolTable,
  targetName: string,
): Reference[] {
  return table.references.filter(
    ref => ref.name === targetName && ref.resolvesTo === null,
  );
}

/**
 * Check if a reference should be filtered out because the target is a
 * class member and the reference's receiver type doesn't match the
 * target's owning class.
 */
function shouldFilterClassMemberRef(
  ref: Reference,
  target: Declaration,
  table: SymbolTable,
): boolean {
  if (ref.kind !== 'arrow_access' && ref.kind !== 'dot_access') return false;
  if (!ref.lhsName) return false;

  const lhsDecl = table.declarations.find(
    d => d.name === ref.lhsName && (d.kind === 'variable' || d.kind === 'parameter'),
  );
  if (!lhsDecl) return false;

  const lhsType = resolveTypeName(lhsDecl);
  if (!lhsType) return false;

  const owningClass = findOwningClassName(target, table);
  return owningClass !== null && lhsType !== owningClass;
}

export async function getCrossFileReferences(
  ctx: ResolutionContext,
  uri: string,
  line: number,
  character: number,
): Promise<Array<{
  uri: string; ref: Reference;
}>> {
  const results: Array<{ uri: string; ref: Reference }> = [];
  const entry = getFile(ctx, uri);
  if (!entry?.symbolTable) return results;

  // Same-file references
  for (const ref of getReferencesTo(entry.symbolTable, line, character)) {
    results.push({ uri, ref });
  }

  const target = getDefinitionAt(entry.symbolTable, line, character);
  if (!target) return results;

  const targetIsMember = isClassMember(target, entry.symbolTable);

  // Tables are taken before the first await: binding a name can index a file on
  // demand, which empties its dependents' entries while this loop still needs them.
  const dependents: Array<{ depUri: string; depTable: SymbolTable }> = [];
  for (const depUri of ctx.getDependents(uri)) {
    const depEntry = getFile(ctx, depUri);
    if (!depEntry?.symbolTable) continue;
    if (!depEntry.dependencies.has(uri)) continue;
    dependents.push({ depUri, depTable: depEntry.symbolTable });
  }

  const programs: ResolvedPrograms = new Map();
  for (const { depUri, depTable } of dependents) {
    for (const ref of findMatchingRefs(depTable, target.name)) {
      if (targetIsMember && shouldFilterClassMemberRef(ref, target, entry.symbolTable)) {
        continue;
      }
      if (!await bindsToTarget(ctx, ref, depTable, depUri, uri, target, programs)) continue;
      results.push({ uri: depUri, ref });
    }
    for (const ref of refsToClonesOf(depTable, uri, target)) {
      results.push({ uri: depUri, ref });
    }
  }

  return results;
}

/**
 * References a dependent resolved to its own clone of the target.
 *
 * Inheriting a class merges that class's members into the inheriting file as
 * clones (`sourceUri` names the file they are written in), and a use of such a
 * member resolves locally to the clone, so the unresolved-name sweep never sees
 * it: `class T { inherit .M.Tag; … tagvar … }` had no reference to Tag's
 * `tagvar` although definition answers it.
 */
function refsToClonesOf(depTable: SymbolTable, targetUri: string, target: Declaration): Reference[] {
  return depTable.references.filter(ref => {
    if (ref.resolvesTo === null) return false;
    const decl = depTable.declById.get(ref.resolvesTo);
    if (!decl?.sourceUri || normalizeUri(decl.sourceUri) !== targetUri) return false;
    return decl.name === target.name &&
      decl.nameRange.start.line === target.nameRange.start.line &&
      decl.nameRange.start.character === target.nameRange.start.character;
  });
}

/**
 * Whether an unresolved name in a dependent really means the target.
 *
 * Sharing a name and a dependency edge is not enough. RXML's module.pmod
 * declares `protected object Roxen;`, and rxmltags.pike, which only inherits
 * classes from RXML, writes `Roxen.fix_relative(…)` for the Roxen module: 92
 * such false references. A bare name is kept only when definition resolution
 * — the same scope, inherit and visibility rules — lands on the target.
 * Member accesses (`x->name`, `x.name`) are not looked up through inherits;
 * the receiver-type filter above handles them. A name in a macro body binds
 * where the macro expands — `#define _(X) RXML.get_var(X, 0)` — so it keeps
 * the plain name match.
 */
async function bindsToTarget(
  ctx: ResolutionContext,
  ref: Reference,
  depTable: SymbolTable,
  depUri: string,
  targetUri: string,
  target: Declaration,
  programs: ResolvedPrograms,
): Promise<boolean> {
  if (ref.kind === "arrow_access" || ref.kind === "dot_access") return true;
  if (ref.inMacro) return true;
  const bound = await resolveUnresolvedReference(ctx, ref, depTable, depUri, programs);
  if (!bound) return false;
  if (normalizeUri(bound.uri) !== targetUri) return false;
  const start = bound.decl.nameRange.start;
  return start.line === target.nameRange.start.line &&
    start.character === target.nameRange.start.character;
}

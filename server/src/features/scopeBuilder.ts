/**
 * Scope builder: wireInheritance and tree-sitter helpers.
 *
 * Architecture:
 * - scope-helpers.ts: geometry, node, and scope utilities
 * - completion-scope.ts: position-based scope enumeration for completion
 * - scopeBuilder.ts (this file): wireInheritance only
 *
 * Extracted from symbolTable.ts.

// This file serves as a single import point for scope operations.
// Callers may import from this module rather than the underlying
// scope-helpers.ts or completion-scope.ts directly. The re-exports
// are intentional — they provide a stable API surface for the
// symbol table and completion systems.
 */
import type { Declaration, DeclKind, Range, Scope, SymbolTable } from './symbolTable';

// Re-export all helpers from the extracted modules
export {
  toLoc,
  toRange,
  getNameText,
  getNameNodes,
  extractTypeText,
  PRIMITIVE_TYPES,
  resolveTypeName,
  extractInitializerType,
  rangeSize,
  containsRange,
  findScopeForNode,
  findEnclosingClassScopeId,
  findEnclosingClassDecl,
  findDeclInScope,
} from './scope-helpers';
import {
  freshId,
  currentScopeId,
  pushScope,
  popScope,
  addDeclaration,
} from './scope-helpers-state';
import { containsRange } from './scope-helpers';

export {
  freshId,
  currentScopeId,
  pushScope,
  popScope,
  addDeclaration,
} from './scope-helpers-state';

export {
  getSymbolsInScope,
  getDeclarationsInScope,
  findClassScopeAt,
} from './completion-scope';

// ---------------------------------------------------------------------------
// Inheritance wiring
// ---------------------------------------------------------------------------

/**
 * How many ids (one for each copied scope and declaration) one table may spend
 * on classes of other files. A copy brings its own inherits, which are copied
 * in turn, and classes that inherit each other in many ways have more paths
 * between them than there is memory for. The largest table of Pike 8.0.1116's
 * library uses 489 ids, of Roxen 6.1 140; a build that uses all takes 0.2 s.
 * What a class inherits directly is copied first, so that is what remains.
 */
export const SYNTHETIC_IDS_MAX = 50_000;

/** The ids left for copied scopes and declarations. */
interface SyntheticIds { next: number; readonly limit: number }

/**
 * After building the symbol table, wire up class inheritance.
 * For each class scope that contains `inherit` declarations,
 * find the inherited class's scope and add it to `inheritedScopes`.
 *
 * Two resolution paths:
 * 1. Local: class declared in the same file (existing behavior).
 * 2. Cross-file: class brought into scope via file-level inherit/import,
 *    resolved through the WorkspaceIndex.
 *
 * Cross-file classes get a synthetic scope in the local table whose
 * declarations mirror the remote class's members. This lets all
 * inheritedScopes consumers work without modification.
 */
export function wireInheritance(
  table: SymbolTable,
  index?: {
    getSymbolTable(uri: string): SymbolTable | null;
    resolveImport(mod: string, from: string): string | null;
    resolveInherit(path: string, isString: boolean, from: string): string | null;
  },
  uri?: string,
): void {
  // Track the next synthetic ID to avoid collisions with real declarations AND scopes.
  // Both share the same freshId counter during building, so the max across both
  // sets is the correct starting point.
  const maxDeclId = table.declarations.length > 0
    ? Math.max(...table.declarations.map(d => d.id))
    : -1;
  const maxScopeId = table.scopes.length > 0
    ? Math.max(...table.scopes.map(s => s.id))
    : -1;
  const firstId = Math.max(maxDeclId, maxScopeId) + 1;
  const ids: SyntheticIds = { next: firstId, limit: firstId + SYNTHETIC_IDS_MAX };

  // The list grows while it is walked: a copied class is wired like the others,
  // so that a chain over several files is followed to its end. Bounded: no class
  // is copied below itself, and `ids` limits how much there is of the rest.
  for (const scope of table.scopes) {
    if (scope.sourceUri !== undefined && ids.next >= ids.limit) break;
    if (scope.kind !== 'class') continue;

    const inheritDecls = scope.declarations
      .map(id => table.declById.get(id))
      .filter(d => d?.kind === 'inherit');

    for (const inheritDecl of inheritDecls) {
      if (!inheritDecl) continue;

      const resolvedLocally = wireLocalInheritance(table, scope, inheritDecl);
      if (resolvedLocally) continue;

      // Cross-file resolution: look up the inherited class via WorkspaceIndex.
      if (!index || !uri) continue;
      const inheritedId = wireCrossFileInheritance(table, scope, inheritDecl, index, uri, ids);
      if (inheritedId !== null) scope.inheritedScopes.push(inheritedId);
    }
  }
  if (ids.next >= ids.limit) {
    // No connection here; console.warn reaches the client's log.
    console.warn(`[wireInheritance] ${table.uri}: stopped after ${SYNTHETIC_IDS_MAX} inherited names, some are missing`);
  }
}

/**
 * Try to wire an inherit declaration against same-file classes.
 * Returns true if a local class was found and wired.
 */
function wireLocalInheritance(
  table: SymbolTable,
  scope: { id: number; parentId: number | null; inheritedScopes: number[] },
  inheritDecl: Declaration,
): boolean {
  const parentScope = scope.parentId !== null
    ? table.scopeById.get(scope.parentId)
    : null;
  if (!parentScope) return false;

  for (const candidateId of parentScope.declarations) {
    const candidate = table.declById.get(candidateId);
    if (candidate && candidate.kind === 'class' && candidate.name === inheritDecl.name) {
      const classScope = table.scopes.find(s =>
        s.kind === 'class' &&
        s.parentId === scope.parentId &&
        containsRange(s.range, candidate.range),
      );
      if (classScope && classScope.id !== scope.id) {
        // Pike refuses classes that inherit in a circle. Everything that reads
        // `inheritedScopes` follows it to the end, so there is no circle in it.
        if (!inheritsFrom(table, classScope.id, scope.id)) scope.inheritedScopes.push(classScope.id);
        return true;
      }
    }
  }
  return false;
}

/** Does the class get anything from `ancestorId`, at any depth, as wired so far? */
function inheritsFrom(table: SymbolTable, scopeId: number, ancestorId: number): boolean {
  const reached = new Set([scopeId]);
  // Bounded: a set has each scope of the table once.
  for (const id of reached) {
    if (id === ancestorId) return true;
    for (const inheritedId of table.scopeById.get(id)?.inheritedScopes ?? []) reached.add(inheritedId);
  }
  return false;
}

/** The other paths of the file: inherits before imports, the last one written first. */
function pathsInPikeOrder(table: SymbolTable, fileScope: Scope, except: Declaration): Declaration[] {
  const decls = fileScope.declarations.map(id => table.declById.get(id));
  const last = (kind: DeclKind): Declaration[] =>
    decls.filter((d): d is Declaration => d !== undefined && d.kind === kind && d.id !== except.id).reverse();
  return [...last('inherit'), ...last('import')];
}

/**
 * Try to wire an inherit declaration against a cross-file class. Returns the
 * id of the copied scope.
 */
function wireCrossFileInheritance(
  table: SymbolTable,
  scope: Scope,
  inheritDecl: Declaration,
  index: {
    getSymbolTable(uri: string): SymbolTable | null;
    resolveImport(mod: string, from: string): string | null;
    resolveInherit(path: string, isString: boolean, from: string): string | null;
  },
  fromUri: string,
  ids: SyntheticIds,
): number | null {
  // A dotted inherit path (`inherit .Util.Counter`, `inherit Foo.Bar`) names
  // the target class by its final segment; the head segments name the module
  // file the resolver locates. Resolution below always gets the full path.
  const inheritPath = inheritDecl.name;
  const inheritName = inheritTailName(inheritPath);

  const fileScope = table.scopes.find(s => s.kind === 'file');
  if (!fileScope) return null;

  // Only a bare name comes from the file's inherits and imports. Of
  // `Some.Klass`, the tail alone says nothing: another import may have one too.
  const isBareName = inheritPath === inheritName;
  for (const fileDecl of isBareName ? pathsInPikeOrder(table, fileScope, inheritDecl) : []) {
    const isStringLit = fileDecl.name.startsWith('"') && fileDecl.name.endsWith('"');
    const targetUri = isStringLit
      ? index.resolveInherit(fileDecl.name, true, fromUri)
      : index.resolveImport(fileDecl.name, fromUri)
        ?? index.resolveInherit(fileDecl.name, false, fromUri);
    if (!targetUri) continue;

    const targetTable = index.getSymbolTable(targetUri);
    if (!targetTable) continue;

    const targetClass = targetTable.declarations.find(
      d => d.kind === 'class' && d.name === inheritName,
    );
    if (!targetClass) continue;

    const targetClassScope = targetTable.scopes.find(s =>
      s.kind === 'class' && s.parentId === targetClass.scopeId &&
      containsRange(s.range, targetClass.range),
    );
    if (!targetClassScope) continue;

    return copyInheritedClass(table, scope, targetClassScope, { table: targetTable, uri: targetUri }, ids);
  }

  if (inheritPath.startsWith('"')) return null;
  const resolvedUri = index.resolveImport(inheritPath, fromUri)
    ?? index.resolveInherit(inheritPath, false, fromUri);
  if (!resolvedUri) return null;
  const targetTable = index.getSymbolTable(resolvedUri);
  if (!targetTable) return null;
  const target = findTargetClassScope(targetTable, inheritName);
  if (!target) return null;
  return copyInheritedClass(table, scope, target.scope, { table: targetTable, uri: resolvedUri }, ids);
}

/** A class, whichever table has it. */
interface ClassPlace { uri: string; range: Range }

/** The file a class was found in, or one that has a copy of it. */
interface RemoteFile { table: SymbolTable; uri: string }

/** Where a class is written. A copy stands in the table of `uri`, and names its own file. */
function placeOf(scope: Scope, uri: string): ClassPlace {
  return { uri: scope.sourceUri ?? uri, range: scope.range };
}

function includesPlace(places: readonly ClassPlace[], place: ClassPlace): boolean {
  return places.some(({ uri, range }) =>
    uri === place.uri && containsRange(range, place.range) && containsRange(place.range, range));
}

/** A class and those it was copied for, one below the other. */
function inheritingClasses(table: SymbolTable, scope: Scope): ClassPlace[] {
  const places: ClassPlace[] = [];
  let inheriting: Scope | undefined = scope;
  // Bounded: each step moves to the parent in a finite scope tree. The parent
  // of a copy is the scope that inherits it; that of a class of this file is
  // only the scope around it.
  while (inheriting) {
    places.push(placeOf(inheriting, table.uri));
    if (inheriting.sourceUri === undefined || inheriting.parentId === null) break;
    inheriting = table.scopeById.get(inheriting.parentId);
  }
  return places;
}

/**
 * Copy a class of another file below the scope that inherits it. Not below
 * itself: in `class Simple { inherit Lib.Simple; }` of `Lib.pmod/module.pmod`
 * the name leads back to the class, and the copy has the same inherit again.
 * And not twice below one scope, or files that inherit each other copy what
 * they had from each other before, and grow with every edit.
 */
function copyInheritedClass(
  table: SymbolTable, scope: Scope, targetClassScope: Scope, from: RemoteFile, ids: SyntheticIds,
): number | null {
  const above = inheritingClasses(table, scope);
  const beside = scope.inheritedScopes.flatMap(id => table.scopeById.get(id) ?? []).map(each => placeOf(each, table.uri));
  if (includesPlace([...above, ...beside], placeOf(targetClassScope, from.uri))) return null;
  return createSyntheticScope(table, { scopeId: scope.id, above }, targetClassScope, from, ids);
}

/**
 * The class name an inherit path targets: the final segment of a dotted
 * module path (`.Util.Counter` → `Counter`), or the name itself when it has
 * no dots. String-literal paths are returned unchanged — they name files,
 * not classes.
 */
function inheritTailName(name: string): string {
  if (name.startsWith('"')) return name;
  const segments = name.split('.').filter(s => s.length > 0);
  return segments.length > 0 ? segments[segments.length - 1] : name;
}

function findTargetClassScope(
  targetTable: SymbolTable,
  inheritName: string,
): { decl: Declaration; scope: Scope } | null {
  const targetClass = targetTable.declarations.find(
    d => d.kind === 'class' && d.name === inheritName,
  );
  if (!targetClass) return null;
  const targetClassScope = targetTable.scopes.find(s =>
    s.kind === 'class' && s.parentId === targetClass.scopeId &&
    containsRange(s.range, targetClass.range),
  );
  if (!targetClassScope) return null;
  return { decl: targetClass, scope: targetClassScope };
}

/**
 * Clone the declarations of a remote class and of those it inherits into the
 * local table, each once. Returns their ids.
 */
function cloneRemoteDeclarations(
  table: SymbolTable, targetClassScope: Scope, from: RemoteFile, syntheticScopeId: number, ids: SyntheticIds,
): number[] {
  const inherited = targetClassScope.inheritedScopes.flatMap(id => from.table.scopeById.get(id) ?? []);
  const cloned = new Set<string>();
  const declIds: number[] = [];

  for (const remoteDeclId of [targetClassScope, ...inherited].flatMap(scope => scope.declarations)) {
    const remoteDecl = from.table.declById.get(remoteDeclId);
    if (!remoteDecl) continue;
    // The inherited class may itself have it from a third file.
    const sourceUri = remoteDecl.sourceUri ?? from.uri;
    const { line, character } = remoteDecl.nameRange.start;
    const place = `${line}:${character}:${remoteDecl.kind}:${remoteDecl.name}:${sourceUri}`;
    if (cloned.has(place)) continue;
    cloned.add(place);

    const decl = cloneDeclaration(remoteDecl, ids.next++, syntheticScopeId, sourceUri);
    table.declarations.push(decl);
    table.declById.set(decl.id, decl);
    declIds.push(decl.id);
  }

  return declIds;
}

function cloneDeclaration(remoteDecl: Declaration, id: number, scopeId: number, sourceUri: string): Declaration {
  return {
    id,
    name: remoteDecl.name,
    kind: remoteDecl.kind,
    nameRange: remoteDecl.nameRange,
    range: remoteDecl.range,
    scopeId,
    declaredType: remoteDecl.declaredType,
    modifiers: remoteDecl.modifiers,
    alias: remoteDecl.alias,
    sourceUri,
    ...(remoteDecl.isPrototype ? { isPrototype: true } : {}),
    ...(remoteDecl.deprecated ? { deprecated: remoteDecl.deprecated } : {}),
  };
}

/** The scope a copy is made for, and the classes that one is itself below. */
interface Inheriting { scopeId: number; above: readonly ClassPlace[] }

/** Copy a class of another file, and those it inherits there. Null when the limit is reached. */
function createSyntheticScope(
  table: SymbolTable, inheriting: Inheriting, targetClassScope: Scope, from: RemoteFile, ids: SyntheticIds,
): number | null {
  if (ids.next >= ids.limit) return null;
  const syntheticScopeId = ids.next++;
  // The remote scope may itself be a copy: its range is in a third file.
  const place = placeOf(targetClassScope, from.uri);

  // Clone all declarations (direct + inherited) from the remote scope
  const declarations = cloneRemoteDeclarations(table, targetClassScope, from, syntheticScopeId, ids);

  // Recursively create nested synthetic scopes for inherited scopes,
  // preserving the full inheritance chain (e.g., End→Middle→Base).
  const nested: Inheriting = { scopeId: syntheticScopeId, above: [...inheriting.above, place] };
  const inheritedScopes = createNestedScopes(table, nested, targetClassScope, from, ids);

  const syntheticScope: Scope = {
    id: syntheticScopeId,
    kind: 'class',
    range: place.range,
    parentId: inheriting.scopeId,
    declarations,
    inheritedScopes,
    sourceUri: place.uri,
  };
  table.scopes.push(syntheticScope);
  table.scopeById.set(syntheticScopeId, syntheticScope);

  return syntheticScopeId;
}

/**
 * Recursively create nested synthetic scopes for inherited scopes,
 * preserving the full inheritance chain depth. The recursion ends, as no class
 * is copied below itself.
 */
function createNestedScopes(
  table: SymbolTable, inheriting: Inheriting, targetClassScope: Scope, from: RemoteFile, ids: SyntheticIds,
): number[] {
  const nestedScopeIds: number[] = [];
  const taken = [...inheriting.above];

  for (const remoteInheritedId of targetClassScope.inheritedScopes) {
    const remoteInheritedScope = from.table.scopeById.get(remoteInheritedId);
    if (!remoteInheritedScope) continue;

    const { parentId, range } = remoteInheritedScope;
    const around = parentId === null ? undefined : from.table.scopeById.get(parentId);
    const isDeclared = around?.declarations.some(id => {
      const decl = from.table.declById.get(id);
      return decl?.kind === 'class' &&
        range.start.line >= decl.range.start.line && range.start.line <= decl.range.end.line;
    });
    const place = placeOf(remoteInheritedScope, from.uri);
    if (!isDeclared || includesPlace(taken, place)) continue;
    taken.push(place);

    const nestedId = createSyntheticScope(table, inheriting, remoteInheritedScope, from, ids);
    if (nestedId !== null) nestedScopeIds.push(nestedId);
  }

  return nestedScopeIds;
}

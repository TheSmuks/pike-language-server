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
import type { Declaration, DeclKind, Scope, SymbolTable } from './symbolTable';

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
  let syntheticIdCounter = Math.max(maxDeclId, maxScopeId) + 1;

  for (const scope of table.scopes) {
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
      const crossFileResult = wireCrossFileInheritance(
        table, scope, inheritDecl, index, uri, syntheticIdCounter,
      );
      if (crossFileResult !== null) {
        syntheticIdCounter = crossFileResult.nextId;
        scope.inheritedScopes.push(crossFileResult.scopeId);
      }
    }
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
    ? table.scopes.find(s => s.id === scope.parentId)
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
        scope.inheritedScopes.push(classScope.id);
        return true;
      }
    }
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
 * Try to wire an inherit declaration against a cross-file class.
 */
function wireCrossFileInheritance(
  table: SymbolTable,
  scope: { id: number; inheritedScopes: number[] },
  inheritDecl: Declaration,
  index: {
    getSymbolTable(uri: string): SymbolTable | null;
    resolveImport(mod: string, from: string): string | null;
    resolveInherit(path: string, isString: boolean, from: string): string | null;
  },
  fromUri: string,
  startId: number,
): { scopeId: number; nextId: number } | null {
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

    return createSyntheticScope(table, scope, targetClass, targetClassScope, targetTable, targetUri, startId);
  }

  if (inheritPath.startsWith('"')) return null;
  const resolvedUri = index.resolveImport(inheritPath, fromUri)
    ?? index.resolveInherit(inheritPath, false, fromUri);
  if (!resolvedUri) return null;
  const targetTable = index.getSymbolTable(resolvedUri);
  if (!targetTable) return null;
  const target = findTargetClassScope(targetTable, inheritName);
  if (!target) return null;
  return createSyntheticScope(
    table, scope, target.decl, target.scope, targetTable, resolvedUri, startId,
  );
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
 * Clone declarations from a remote scope into the local table.
 * Handles both direct declarations and declarations from inherited scopes.
 * Returns the array of cloned declaration IDs and the next available ID.
 */
function cloneRemoteDeclarations(
  table: SymbolTable,
  targetClassScope: { declarations: number[]; inheritedScopes: number[] },
  targetTable: SymbolTable,
  targetUri: string,
  syntheticScopeId: number,
  startId: number,
): { declIds: number[]; nextId: number } {
  const declIds: number[] = [];
  let nextId = startId;

  // Clone direct declarations
  const directResult = cloneDeclarationList(
    table, targetClassScope.declarations, targetTable,
    targetUri, syntheticScopeId, nextId,
  );
  declIds.push(...directResult.declIds);
  nextId = directResult.nextId;

  // Clone declarations from inherited scopes
  for (const remoteInheritedId of targetClassScope.inheritedScopes) {
    const remoteInheritedScope = targetTable.scopeById.get(remoteInheritedId);
    if (!remoteInheritedScope) continue;
    const inheritedResult = cloneDeclarationList(
      table, remoteInheritedScope.declarations, targetTable,
      targetUri, syntheticScopeId, nextId,
    );
    declIds.push(...inheritedResult.declIds);
    nextId = inheritedResult.nextId;
  }

  return { declIds, nextId };
}

/**
 * Clone a list of remote declaration IDs into the local symbol table.
 */
function cloneDeclarationList(
  table: SymbolTable,
  remoteDeclIds: number[],
  targetTable: SymbolTable,
  targetUri: string,
  syntheticScopeId: number,
  startId: number,
): { declIds: number[]; nextId: number } {
  const declIds: number[] = [];
  let nextId = startId;

  for (const remoteDeclId of remoteDeclIds) {
    const remoteDecl = targetTable.declById.get(remoteDeclId);
    if (!remoteDecl) continue;
    const d: Declaration = {
      id: nextId,
      name: remoteDecl.name,
      kind: remoteDecl.kind,
      nameRange: remoteDecl.nameRange,
      range: remoteDecl.range,
      scopeId: syntheticScopeId,
      declaredType: remoteDecl.declaredType,
      alias: remoteDecl.alias,
      // The inherited class may itself have it from a third file.
      sourceUri: remoteDecl.sourceUri ?? targetUri,
      ...(remoteDecl.isPrototype ? { isPrototype: true } : {}),
      ...(remoteDecl.deprecated ? { deprecated: remoteDecl.deprecated } : {}),
    };
    table.declarations.push(d);
    table.declById.set(nextId, d);
    declIds.push(nextId);
    nextId++;
  }

  return { declIds, nextId };
}

function createSyntheticScope(
  table: SymbolTable,
  scope: { id: number },
  targetClass: Declaration,
  targetClassScope: { declarations: number[]; inheritedScopes: number[]; range: { start: { line: number; character: number }; end: { line: number; character: number } } },
  targetTable: SymbolTable,
  targetUri: string,
  startId: number,
): { scopeId: number; nextId: number } {
  const syntheticScopeId = startId;

  // Clone all declarations (direct + inherited) from the remote scope
  const { declIds: syntheticDeclIds, nextId: afterClone } = cloneRemoteDeclarations(
    table, targetClassScope, targetTable, targetUri, syntheticScopeId, startId + 1,
  );

  // Recursively create nested synthetic scopes for inherited scopes,
  // preserving the full inheritance chain (e.g., End→Middle→Base).
  const { nestedScopeIds, nextId } = createNestedScopes(
    table, syntheticScopeId, targetClassScope, targetTable, targetUri, afterClone,
  );

  const syntheticScope = {
    id: syntheticScopeId,
    kind: 'class' as const,
    range: targetClassScope.range,
    parentId: scope.id,
    declarations: syntheticDeclIds,
    inheritedScopes: nestedScopeIds,
    sourceUri: targetUri,
  };
  table.scopes.push(syntheticScope);
  table.scopeById.set(syntheticScopeId, syntheticScope);

  return { scopeId: syntheticScopeId, nextId };
}

/**
 * Recursively create nested synthetic scopes for inherited scopes,
 * preserving the full inheritance chain depth.
 */
function createNestedScopes(
  table: SymbolTable,
  syntheticScopeId: number,
  targetClassScope: { inheritedScopes: number[] },
  targetTable: SymbolTable,
  targetUri: string,
  startId: number,
): { nestedScopeIds: number[]; nextId: number } {
  const nestedScopeIds: number[] = [];
  let nextId = startId;

  for (const remoteInheritedId of targetClassScope.inheritedScopes) {
    const remoteInheritedScope = targetTable.scopeById.get(remoteInheritedId);
    if (!remoteInheritedScope) continue;

    const remoteInheritedClass = targetTable.declarations.find(
      d => d.kind === 'class' &&
        d.scopeId === remoteInheritedScope.parentId &&
        remoteInheritedScope.range.start.line >= d.range.start.line &&
        remoteInheritedScope.range.start.line <= d.range.end.line,
    );
    if (!remoteInheritedClass) continue;

    const nestedResult = createSyntheticScope(
      table,
      { id: syntheticScopeId },
      remoteInheritedClass,
      remoteInheritedScope,
      targetTable,
      targetUri,
      nextId,
    );
    nestedScopeIds.push(nestedResult.scopeId);
    nextId = nestedResult.nextId;
  }

  return { nestedScopeIds, nextId };
}

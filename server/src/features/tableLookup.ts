/**
 * Answers about a finished symbol table, indexed the first time they are asked.
 *
 * One click asks a table for the reference at a position, a declaration by
 * name and the file's inherits several times over, and once more for every file
 * on the way to the answer. The large Roxen files have 10,000 of each, so
 * reading the lists from the top cost more than everything else a click does.
 *
 * Tables do not change once built, so an index lives as long as its table. Code
 * that runs while a table is being built must not use this.
 */

import type { Declaration, Reference, Scope, SymbolTable } from "./symbolTable";

interface TableIndex {
  referencesByLine: Map<number, Reference[]>;
  referencesByName: Map<string, Reference[]>;
  declarationsByLine: Map<number, Declaration[]>;
  declarationsByName: Map<string, Declaration[]>;
  /** Inherits, imports and includes: the declarations that name a file. */
  paths: Declaration[];
  /** Those of them that this file holds the text of, in the order of the text. */
  writtenPaths: Declaration[];
  /** The classes written in this file, in any scope. */
  classNames: string[];
}

const tableIndexes = new WeakMap<SymbolTable, TableIndex>();
const scopeIndexes = new WeakMap<Scope, Map<string, Declaration[]>>();

const NONE: readonly never[] = [];

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

function indexOf(table: SymbolTable): TableIndex {
  const known = tableIndexes.get(table);
  if (known) return known;
  const index: TableIndex = {
    referencesByLine: new Map(), referencesByName: new Map(), declarationsByLine: new Map(), declarationsByName: new Map(), paths: [], writtenPaths: [], classNames: [],
  };
  for (const ref of table.references) {
    push(index.referencesByLine, ref.loc.line, ref);
    push(index.referencesByName, ref.name, ref);
  }
  for (const decl of table.declarations) {
    push(index.declarationsByName, decl.name, decl);
    if (decl.kind === "inherit" || decl.kind === "import" || decl.kind === "include") index.paths.push(decl);
    if (decl.sourceUri !== undefined && decl.sourceUri !== table.uri) continue;
    if (decl.kind === "class") index.classNames.push(decl.name);
    const lines = new Set([decl.range.start.line, decl.nameRange.start.line]);
    // `inherit Some.\n  Klass;`: each line of the path has names of its own.
    for (let line = decl.nameRange.start.line + 1; line <= decl.nameRange.end.line; line++) lines.add(line);
    if (decl.aliasRange) lines.add(decl.aliasRange.start.line);
    for (const line of lines) push(index.declarationsByLine, line, decl);
  }
  index.writtenPaths = index.paths
    .filter(({ sourceUri }) => sourceUri === undefined || sourceUri === table.uri)
    .sort(({ range: { start: a } }, { range: { start: b } }) => a.line - b.line || a.character - b.character);
  tableIndexes.set(table, index);
  return index;
}

/** The references whose name starts on a line, in table order. */
function referencesOnLine(table: SymbolTable, line: number): readonly Reference[] {
  return indexOf(table).referencesByLine.get(line) ?? NONE;
}

/** The references that spell `name`, in table order. */
export function referencesNamed(table: SymbolTable, name: string): readonly Reference[] {
  return indexOf(table).referencesByName.get(name) ?? NONE;
}

/** The references whose name covers a position, in table order. */
export function referencesAt(table: SymbolTable, line: number, character: number): Reference[] {
  return referencesOnLine(table, line).filter(({ loc, name }) =>
    character >= loc.character && character < loc.character + name.length);
}

/**
 * The declarations written in this file that start, or have their name (which
 * can be a path over several lines) or alias, on a line. In table order.
 */
export function declarationsOnLine(table: SymbolTable, line: number): readonly Declaration[] {
  return indexOf(table).declarationsByLine.get(line) ?? NONE;
}

/** Every declaration called `name`, merged ones included, in table order. */
export function declarationsNamed(table: SymbolTable, name: string): readonly Declaration[] {
  return indexOf(table).declarationsByName.get(name) ?? NONE;
}

/** The inherits, imports and includes, merged ones included, in table order. */
export function pathDeclarations(table: SymbolTable): readonly Declaration[] {
  return indexOf(table).paths;
}

/** The inherits, imports and includes written in this file, from the top down. */
export function writtenPaths(table: SymbolTable): readonly Declaration[] {
  return indexOf(table).writtenPaths;
}

/** The name of each class written in this file, in table order. */
export function classNames(table: SymbolTable): readonly string[] {
  return indexOf(table).classNames;
}

/** The declarations of one scope called `name`, in scope order. */
export function scopeDeclarationsNamed(table: SymbolTable, scope: Scope, name: string): readonly Declaration[] {
  let byName = scopeIndexes.get(scope);
  if (!byName) {
    byName = new Map();
    for (const id of scope.declarations) {
      const decl = table.declById.get(id);
      if (decl) push(byName, decl.name, decl);
    }
    scopeIndexes.set(scope, byName);
  }
  return byName.get(name) ?? NONE;
}

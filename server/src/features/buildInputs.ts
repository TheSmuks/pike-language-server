/**
 * What a symbol-table build read from other files.
 *
 * A table is a function of its own text plus the answers the index gave while
 * `wireInheritance` and `wireIncludes` ran. Recording those answers makes it
 * possible to ask later whether a rebuild could come out any different. Being
 * downstream of a changed file is not enough for that: most files that
 * `inherit` or `import` another never read its table at build time, and
 * rebuilding them anyway made opening eight Roxen files cost 113 builds.
 *
 * See docs/decisions/0041-verified-symbol-table-reuse.md.
 */

import type { BuildIndex, Declaration, Range, SymbolTable } from "./symbolTable";

type Answer = string | number | null;

interface RecordedRead {
  ask: (index: BuildIndex) => Answer;
  answer: Answer;
}

/** Every distinct question one build asked the index, with its answer. */
export type BuildInputs = readonly RecordedRead[];

// Tables are compared by a number, not held: a recorded reference would keep a
// replaced table in memory for as long as anything built from it lives.
const tableIds = new WeakMap<SymbolTable, number>();
let lastTableId = 0;

function identityOf(table: SymbolTable | null): number | null {
  if (!table) return null;
  let id = tableIds.get(table);
  if (id === undefined) {
    id = ++lastTableId;
    tableIds.set(table, id);
  }
  return id;
}

/**
 * Let `next` count as the same table as `previous` when a dependent could not
 * tell them apart. Wiring reads a table's declarations and scopes, never its
 * references, so an edit inside a function body usually changes nothing that a
 * file inheriting or including this one was built from.
 */
export function keepIdentityIfEquivalent(previous: SymbolTable | null, next: SymbolTable): void {
  if (!previous || previous === next) return;
  const id = tableIds.get(previous);
  if (id === undefined) return; // Nothing was built from it.
  if (!sameDeclarations(previous, next) || !sameScopes(previous, next)) return;
  tableIds.set(next, id);
}

function sameDeclarations(previous: SymbolTable, next: SymbolTable): boolean {
  if (previous.declarations.length !== next.declarations.length) return false;
  return previous.declarations.every((decl, i) => sameDeclaration(decl, next.declarations[i]));
}

function sameDeclaration(a: Declaration, b: Declaration): boolean {
  const { range, nameRange, aliasRange, modifiers, ...rest } = a;
  for (const key of Object.keys(rest) as Array<keyof typeof rest>) {
    if (a[key] !== b[key]) return false;
  }
  if (Object.keys(a).length !== Object.keys(b).length) return false;
  if (!sameRange(range, b.range) || !sameRange(nameRange, b.nameRange)) return false;
  if (!sameRange(aliasRange, b.aliasRange)) return false;
  return (modifiers ?? []).join(" ") === (b.modifiers ?? []).join(" ");
}

function sameScopes(previous: SymbolTable, next: SymbolTable): boolean {
  if (previous.scopes.length !== next.scopes.length) return false;
  return previous.scopes.every((scope, i) => {
    const other = next.scopes[i];
    if (scope.id !== other.id || scope.kind !== other.kind || scope.parentId !== other.parentId) return false;
    // Wiring never reads where the file scope ends, and that moves whenever
    // a line is added.
    if (scope.kind !== "file" && !sameRange(scope.range, other.range)) return false;
    return sameIds(scope.declarations, other.declarations) && sameIds(scope.inheritedScopes, other.inheritedScopes);
  });
}

function sameIds(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

function sameRange(a: Range | undefined, b: Range | undefined): boolean {
  if (!a || !b) return a === b;
  return a.start.line === b.start.line && a.start.character === b.start.character &&
    a.end.line === b.end.line && a.end.character === b.end.character;
}

/**
 * Wrap `index` so that everything a build reads through it is recorded.
 *
 * A build is synchronous, so the index cannot change under it and a repeated
 * question gets the recorded answer. Files ask the same few questions once per
 * class, and each one costs the index a `realpath`.
 */
export function recordBuildInputs(index: BuildIndex): { index: BuildIndex; inputs: BuildInputs } {
  const inputs: RecordedRead[] = [];
  const answers = new Map<string, SymbolTable | string | null>();

  function askOnce<T extends SymbolTable | string | null>(
    question: string,
    ask: (index: BuildIndex) => T,
    toAnswer: (value: T) => Answer,
  ): T {
    const known = answers.get(question);
    if (known !== undefined) return known as T;
    const value = ask(index);
    answers.set(question, value);
    inputs.push({ ask: (later) => toAnswer(ask(later)), answer: toAnswer(value) });
    return value;
  }
  const asIs = (target: string | null): Answer => target;

  const recording: BuildIndex = {
    getSymbolTable: (uri) =>
      askOnce(`table:${uri}`, (i) => i.getSymbolTable(uri), identityOf),
    resolveImport: (mod, from) =>
      askOnce(`import:${mod}:${from}`, (i) => i.resolveImport(mod, from), asIs),
    resolveInherit: (path, isString, from) =>
      askOnce(`inherit:${isString}:${path}:${from}`, (i) => i.resolveInherit(path, isString, from), asIs),
    resolveInclude: (path, isSystem, from) =>
      askOnce(`include:${isSystem}:${path}:${from}`, (i) => i.resolveInclude(path, isSystem, from), asIs),
  };
  return { index: recording, inputs };
}

/** True when a build from the same text would read exactly what this one read. */
export function buildInputsUnchanged(inputs: BuildInputs | undefined, index: BuildIndex): boolean {
  // Unknown inputs (a table restored from the cache) cannot be verified.
  if (inputs === undefined) return false;
  return inputs.every(({ ask, answer }) => ask(index) === answer);
}

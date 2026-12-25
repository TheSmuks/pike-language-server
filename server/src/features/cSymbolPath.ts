/** Which symbol implemented in C a name in a Pike file means (ADR 0064). */

import type { Position } from "vscode-languageserver/node";
import type { Node, Tree } from "web-tree-sitter";
import { receiverTypeAt, type ResolutionContext } from "./accessResolver";
import { findCSymbol } from "./cSymbols";
import { isAccessOperator } from "./expressionType";
import type { HoverContext } from "./hoverHandler";
import { lineText, modulePathAtPosition } from "./modulePathText";
import { scopeAt } from "./nameBinding";
import { countsAt, isProgram, pathsInScope, programPaths, scopeChain } from "./programPaths";
import type { Scope, SymbolTable } from "./symbolTable";

export interface NamePosition { textDocument: { uri: string }; position: Position }

const IDENTIFIERS: ReadonlySet<string> = new Set(["identifier", "predef_identifier", "backtick_identifier"]);

/** The path in the index of the name at the position, or null when it is nothing Pike implements in C. */
export async function cSymbolPathAt(
  ctx: HoverContext, resolutionCtx: ResolutionContext, table: SymbolTable, { textDocument: { uri }, position }: NamePosition, tree: Tree,
): Promise<string | null> {
  const name = nameNodeAt(tree, position);
  if (!name) return null;
  const qualifier = scopeBefore(name);
  if (qualifier !== null) return qualifier === "predef::" ? findCSymbol(name.text) : null;
  if (isAccessOperator(name.previousSibling)) {
    const type = await receiverTypeAt(resolutionCtx, table, uri, position, tree);
    if (type) return findCSymbol(`${type}.${name.text}`);
    if (name.type === "backtick_identifier") return null;
  }
  const doc = ctx.documents.get(uri);
  const path = name.type === "backtick_identifier" ? name.text : doc && modulePathAtPosition(lineText(doc, position.line), position.character);
  if (!path || path.startsWith(".")) return null;
  return await inheritedOrImported(ctx, table, uri, position, path) ?? findCSymbol(path);
}

/**
 * What the programs around the position inherit and import, before the global
 * functions: in a class that inherits `_Stdio.Fd`, Pike 8.0.1116 takes `write`
 * for `Fd()->write`, also in a class inside it, and after `import .m;` for the
 * `write` of `m`.
 */
async function inheritedOrImported(
  ctx: HoverContext, table: SymbolTable, uri: string, position: Position, name: string,
): Promise<string | null> {
  const paths = await programPaths(ctx.index.resolutionCtx(), { table, uri });
  const scopes = scopeChain(table, scopeAt(table, position)).filter(isProgram);
  const written = scopes.map(({ id }) => pathsInScope(paths, id).filter(path => countsAt(path, position)).map(({ decl }) => decl));
  const imports = written.flat().filter(({ kind }) => kind === "import").map(decl => decl.name);
  for (const [at, decls] of written.entries()) {
    const inherits = [...decls.filter(({ kind }) => kind === "inherit").map(decl => decl.name), ...inheritedByParents(table, scopes[at])];
    // `import _Stdio; inherit Fd;`
    const parents = inherits.flatMap(parent => [parent, ...imports.map(module => `${module}.${parent}`)]);
    for (const holder of [...parents, ...decls.filter(({ kind }) => kind === "import").map(decl => decl.name)]) {
      const found = await findCSymbol(`${holder}.${name}`);
      if (found) return found;
    }
  }
  return null;
}

/** What the inherited classes that are written in Pike inherit themselves. */
function inheritedByParents(table: SymbolTable, program: Scope): string[] {
  const names: string[] = [];
  const seen = new Set<number>([program.id]);
  const parents = [...program.inheritedScopes];
  // Bounded: each scope of the table is looked at once.
  for (const id of parents) {
    const scope = table.scopeById.get(id);
    if (!scope || seen.has(id)) continue;
    seen.add(id);
    names.push(...scope.declarations.flatMap(declared => {
      const decl = table.declById.get(declared);
      return decl?.kind === "inherit" ? [decl.name] : [];
    }));
    parents.push(...scope.inheritedScopes);
  }
  return names;
}

function nameNodeAt(tree: Tree, { line, character }: Position): Node | null {
  const node = tree.rootNode.descendantForPosition({ row: line, column: character });
  if (!node) return null;
  if (IDENTIFIERS.has(node.type)) return node;
  return node.parent && IDENTIFIERS.has(node.parent.type) ? node.parent : null;
}

/** `Parent::` or `predef::` in front of the name, and null when there is none. */
function scopeBefore(name: Node): string | null {
  const scope = name.previousSibling;
  return scope?.type === "inherit_specifier" || scope?.type === "::" ? scope.text : null;
}

/**
 * Arrow/dot access resolution — shared core for definition and hover.
 *
 * Extracted from server.ts to decouple access resolution logic from the
 * server wiring.  Callers provide a `ResolutionContext` that supplies
 * the document store, parse function, workspace index, and stdlib index.
 *
 * Supports chained access (e.g. a.b.c, obj->method()->field) by
 * recursively unwrapping nested postfix_expr nodes.
 */

import { outlineUriOf } from "./fileOutline";
import type { TextDocuments } from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import type { Location as LspLocation } from "vscode-languageserver/node";
import type { SymbolTable, Declaration, Reference } from "./symbolTable";
import { isWrittenInFile } from "./query";
import { declarationsNamed, referencesAt } from "./tableLookup";
import type { TypeResolutionContext } from "./typeResolver";
import { resolveMemberAccess, resolveLhsTypeName, elementTypeOf } from "./typeResolver";
import type { WorkspaceIndex } from "./workspaceIndex";
import { ownDefinitionAt } from "./crossFileDefinition";
import { parse } from "../parser";
import { resolveAccessTarget, settledType } from "./accessTarget";
import { readSource } from "../util/sourceDecoder";
import { uriToPath } from "../util/uri";
import type { Tree, Node } from "web-tree-sitter";
// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ResolutionContext {
  documents: OpenDocuments;
  index: WorkspaceIndex;
  stdlibIndex: Record<string, { signature: string; markdown: string }>;
}

export interface AccessResult {
  decl: Declaration;
  uri: string;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const MAX_CHAIN_DEPTH = 10;

// ---------------------------------------------------------------------------
// Core resolution
// ---------------------------------------------------------------------------

/**
 * Resolve an arrow/dot access at the given position to its target declaration.
 *
 * Walks the tree-sitter tree to find the LHS operand, resolves its type,
 * then resolves the member access on that type.  For chained access
 * (a.b.c), recursively resolves each intermediate postfix_expr.
 *
 * @param tree  Optional pre-parsed tree.  If omitted, the document is parsed.
 */
export async function resolveAccessCore(
  ctx: ResolutionContext,
  table: SymbolTable,
  uri: string,
  line: number,
  character: number,
  tree?: Tree,
): Promise<AccessResult | null> {
  const ref = accessReferenceAt(table, line, character) ?? macroMemberAt(table, line, character);
  if (!ref) return null;
  const { found, isSettled } = await resolveAccessTarget(
    ctx.index.resolutionCtx(), table, uri, ref, file => readDocument(ctx, file));
  if (found || isSettled) return found;

  const site = await locateAccessSite(ctx, table, uri, line, character, tree);
  if (!site) return null;

  const lhsDecl = await resolveLhsDeclaration(site.lhsNode, table, site.typeCtx, 0);
  if (!lhsDecl) return null;

  const targetDecl = await resolveMemberAccess(
    site.lhsNode.type === 'identifier' ? site.lhsNode.text : '',
    site.memberName,
    lhsDecl,
    site.typeCtx,
    0,
    isSubscript(site.lhsNode),
  );
  if (!targetDecl) return null;

  const targetUri = findDeclUri(ctx, targetDecl, table, uri);
  return { decl: targetDecl, uri: targetUri };
}

/**
 * The declaration this file's table binds the position to. The table binds
 * `x->name` by the first value of `x`; not when the code before the access
 * says what `x` holds there (ADR 0067), which `resolveAccessCore` answers.
 */
export async function boundDefinitionAt(
  ctx: ResolutionContext, table: SymbolTable, uri: string, { line, character }: { line: number; character: number },
): Promise<Declaration | null> {
  const decl = await ownDefinitionAt(ctx.index.resolutionCtx(), table, uri, line, character);
  const ref = decl && accessReferenceAt(table, line, character);
  if (!ref) return decl;
  const { isSettled } = await resolveAccessTarget(ctx.index.resolutionCtx(), table, uri, ref, file => readDocument(ctx, file));
  return isSettled ? null : decl;
}

/**
 * The member reference under the cursor. A range match, not exact-start: the
 * cursor may sit anywhere inside the identifier (`f->op|en`).
 */
export function accessReferenceAt(table: SymbolTable, line: number, character: number): Reference | null {
  return referencesAt(table, line, character)
    .find(r => r.kind === 'arrow_access' || r.kind === 'dot_access') ?? null;
}

/** A member in a macro's text, which no expression rule collects: `ctx->id`. */
function macroMemberAt(table: SymbolTable, line: number, character: number): Reference | null {
  return referencesAt(table, line, character)
    .find(r => r.inMacro === true && r.lhsName !== undefined) ?? null;
}

/** The open documents, by URI. */
export type OpenDocuments = Pick<TextDocuments<TextDocument>, "get">;

/** A file's text as the editor shows it, else from disk; null when unreadable. */
export async function readDocument(ctx: { documents: OpenDocuments }, uri: string): Promise<string | null> {
  const open = ctx.documents.get(uri);
  if (open) return open.getText();
  try {
    return await readSource(uriToPath(uri));
  } catch (err) {
    console.debug(`[accessResolver] cannot read ${uri}:`, err);
    return null;
  }
}

/** The located pieces of an arrow/dot access, shared by the resolvers below. */
interface AccessSite {
  lhsNode: Node;
  memberName: string;
  typeCtx: TypeResolutionContext;
}

/**
 * Locate the LHS operand and member name of the arrow/dot access at a position.
 * Returns null when the position is not on an access member.
 */
async function locateAccessSite(
  ctx: ResolutionContext,
  table: SymbolTable,
  uri: string,
  line: number,
  character: number,
  tree?: Tree,
): Promise<AccessSite | null> {
  const ref = accessReferenceAt(table, line, character);
  if (!ref) return null;

  const doc = ctx.documents.get(uri);
  if (!doc) return null;

  const lhsNode = receiverNodeAt(tree ?? parse(doc.getText(), uri), uri, line, character);
  if (!lhsNode) return null;

  const typeCtx: TypeResolutionContext = { table, uri, index: ctx.index, stdlibIndex: ctx.stdlibIndex };
  return { lhsNode, memberName: ref.name, typeCtx };
}

/** What stands before the arrow or dot of the member at a position. */
function receiverNodeAt(parsedTree: Tree, uri: string, line: number, character: number): Node | null {
  // A freed tree reports a null root. Callers that keep a tree across an
  // `await` must hold it through withBorrowedTree; this says which document
  // broke that rule instead of failing anonymously three frames deeper.
  const root = parsedTree.rootNode;
  if (!root) throw new Error(`accessResolver: parse tree for ${uri} was freed while in use`);

  // LSP character and tree-sitter column are both UTF-16 code units.
  const node = root.descendantForPosition({ row: line, column: character });
  if (!node) return null;

  let postfixNode: Node = node;
  while (postfixNode.parent && postfixNode.type !== 'postfix_expr') {
    postfixNode = postfixNode.parent;
  }
  if (postfixNode.type !== 'postfix_expr') return null;

  return findLhsNode(postfixNode, node);
}

/**
 * Resolve an arrow/dot access to its qualified LHS type name and member.
 *
 * For `Stdio.File f; f->open` this returns `{ typeName: "Stdio.File",
 * memberName: "open" }`, letting hover build the precise stdlib FQN
 * `predef.Stdio.File.open` instead of the unqualified `predef.open` (which
 * does not exist). Returns null when the LHS type cannot be determined.
 */
export async function resolveAccessQualifiedType(
  ctx: ResolutionContext,
  table: SymbolTable,
  uri: string,
  line: number,
  character: number,
  tree?: Tree,
): Promise<{ typeName: string; memberName: string } | null> {
  const site = await locateAccessSite(ctx, table, uri, line, character, tree);
  if (!site) return null;
  const typeName = await typeNameOfReceiver(ctx, site, table);
  return typeName ? { typeName, memberName: site.memberName } : null;
}

/** The type of what the member at a position is asked of, also for an operator (`` value->`+ ``), which is no reference. */
export async function receiverTypeAt(
  ctx: ResolutionContext, table: SymbolTable, uri: string, { line, character }: { line: number; character: number }, tree: Tree,
): Promise<string | null> {
  const lhsNode = receiverNodeAt(tree, uri, line, character);
  if (!lhsNode) return null;
  return typeNameOfReceiver(ctx, { lhsNode, typeCtx: { table, uri, index: ctx.index, stdlibIndex: ctx.stdlibIndex } }, table);
}

async function typeNameOfReceiver(
  ctx: ResolutionContext, site: Pick<AccessSite, "lhsNode" | "typeCtx">, table: SymbolTable,
): Promise<string | null> {
  const isFunction = (path: string): boolean => !/^(?:class .*)?$/s.test(ctx.stdlibIndex[`predef.${path}`]?.signature ?? "");
  const settled = await settledType(
    ctx.index.resolutionCtx(), table, site.typeCtx.uri, site.lhsNode, file => readDocument(ctx, file), isFunction);
  if (settled !== undefined) return settled;
  const lhsDecl = await resolveLhsDeclaration(site.lhsNode, table, site.typeCtx, 0);
  const lhsName = site.lhsNode.type === 'identifier' ? site.lhsNode.text : '';
  const declaredTypeName = resolveLhsTypeName(lhsName, lhsDecl, site.typeCtx);
  if (!declaredTypeName) return null;

  // `items[k]->m` resolves the receiver to `items`, whose type is the
  // CONTAINER — but the member belongs to what the container holds. Without
  // this, every member access through a subscript looked the member up on a
  // class literally named `mapping(string:Item)` and found nothing.
  return isSubscript(site.lhsNode) ? elementTypeOf(declaredTypeName) : declaredTypeName;
}

// ---------------------------------------------------------------------------
// Convenience wrappers
// ---------------------------------------------------------------------------

/** Resolve arrow/dot access to a LSP definition location. */
export async function resolveAccessDefinition(
  ctx: ResolutionContext,
  table: SymbolTable,
  uri: string,
  line: number,
  character: number,
  tree?: Tree,
): Promise<LspLocation | null> {
  const result = await resolveAccessCore(ctx, table, uri, line, character, tree);
  if (!result) return null;
  return {
    uri: result.uri,
    range: {
      start: { line: result.decl.nameRange.start.line, character: result.decl.nameRange.start.character },
      end: { line: result.decl.nameRange.end.line, character: result.decl.nameRange.end.character },
    },
  };
}

/** Resolve arrow/dot access to a declaration (for hover). */
export async function resolveAccessDeclaration(
  ctx: ResolutionContext,
  table: SymbolTable,
  uri: string,
  line: number,
  character: number,
  tree?: Tree,
): Promise<AccessResult | null> {
  return resolveAccessCore(ctx, table, uri, line, character, tree);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const ACCESS_OPS = new Set(['->', '.', '->?', '?->']);

/**
 * Find the LHS node of the access operator whose RHS matches `target`.
 */
function findLhsNode(postfixNode: Node, target: Node): Node | null {
  const children = postfixNode.children;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (ACCESS_OPS.has(child.type) &&
        i + 1 < children.length &&
        children[i + 1].startPosition.row === target.startPosition.row &&
        children[i + 1].startPosition.column === target.startPosition.column) {
      return children[i - 1] ?? null;
    }
  }
  return null;
}

/**
 * Resolve an LHS node to its Declaration.
 *
 * For a simple identifier, looks it up in the symbol table.
 * For a nested postfix_expr (chained access like a.b.c), recursively
 * resolves the chain and returns the intermediate declaration.
 */
/**
 * True when the node is an index expression: `items[k]`, `list[0]`.
 *
 * The children are [base, '[', index…, ']'], so the closing bracket is what
 * distinguishes it from an ordinary member-access postfix_expr.
 */
function isSubscript(node: Node): boolean {
  if (node.type !== 'postfix_expr') return false;
  return node.child(node.childCount - 1)?.type === ']';
}

async function resolveLhsDeclaration(
  lhsNode: Node,
  table: SymbolTable,
  typeCtx: TypeResolutionContext,
  depth: number,
): Promise<Declaration | null> {
  if (depth >= MAX_CHAIN_DEPTH) return null;

  // Chained access: LHS is itself a postfix_expr — resolve recursively
  if (lhsNode.type === 'postfix_expr') {
    return resolvePostfixChain(lhsNode, table, typeCtx, depth);
  }

  // Simple identifier — look up in symbol table
  return resolveIdentifierDecl(lhsNode, table);
}

/**
 * Resolve a chained postfix_expr to its target Declaration.
 *
 * For `a.b.c` the outer postfix_expr has children [inner_postfix, '.', 'c'].
 * We find the rightmost operator, resolve its LHS recursively, then
 * resolve the member on that intermediate declaration.
 */
async function resolvePostfixChain(
  postfixNode: Node,
  table: SymbolTable,
  typeCtx: TypeResolutionContext,
  depth: number,
): Promise<Declaration | null> {
  if (depth >= MAX_CHAIN_DEPTH) return null;

  const children = postfixNode.children;

  // Find the rightmost access operator
  let opIdx = -1;
  for (let i = children.length - 2; i >= 1; i--) {
    if (ACCESS_OPS.has(children[i].type)) {
      opIdx = i;
      break;
    }
  }
  if (opIdx < 0) {
    // No access operator — postfix_expr wraps a simple expression (identifier,
    // call, etc.).  Drill into the first child to find the identifier.
    const firstChild = children[0];
    if (!firstChild) return null;
    if (firstChild.type === 'postfix_expr') {
      return resolvePostfixChain(firstChild, table, typeCtx, depth);
    }
    return resolveIdentifierDecl(firstChild, table);
  }

  const innerLhs = children[opIdx - 1];
  const innerRhs = children[opIdx + 1];
  if (!innerLhs || !innerRhs) return null;

  const memberName = innerRhs.text;
  const innerDecl = await resolveLhsDeclaration(innerLhs, table, typeCtx, depth + 1);
  if (!innerDecl) return null;

  return resolveMemberAccess(
    innerLhs.type === 'identifier' ? innerLhs.text : '',
    memberName,
    innerDecl,
    typeCtx,
  );
}

/**
 * Look up an identifier node in the symbol table to find its Declaration.
 */
function resolveIdentifierDecl(
  node: Node,
  table: SymbolTable,
): Declaration | null {
  const name = node.text;
  // Tree-sitter columns and LSP characters are both UTF-16 code units.
  const { row, column } = node.startPosition;
  const ref = referencesAt(table, row, column)
    .find(r => r.name === name && r.resolvesTo !== null && r.loc.character === column);
  if (ref && ref.resolvesTo !== null) {
    return table.declById.get(ref.resolvesTo) ?? null;
  }
  // An `inherit Variable;` copied in with a class of another file names nothing
  // here: the `Variable` of `Variable.StringChoice()` is still the module.
  return declarationsNamed(table, name).find(
    d => (d.kind !== 'inherit' || isWrittenInFile(table, d)),
  ) ?? null;
}

/** Find the URI of a declaration by searching the workspace index.
 *
 * For synthetic declarations from cross-file inheritance, uses sourceUri.
 */
function findDeclUri(
  ctx: ResolutionContext,
  targetDecl: Declaration,
  localTable: SymbolTable,
  localUri: string,
): string {
  // Synthetic declarations from cross-file inheritance carry their origin URI.
  if (targetDecl.sourceUri) return targetDecl.sourceUri;

  // Identity, not id. A Declaration id is a per-file counter, so `id === id`
  // across two tables compares two unrelated declarations that happen to have
  // been numbered the same. `b->get_value()` on a `Base` from base.pike came
  // back with base.pike's RANGE under child.pike's URI, because child.pike had
  // its own declaration numbered the same as base.pike's `get_value` — a
  // location pointing into the wrong file at coordinates that mean nothing
  // there. The resolver hands back the very object it found, so `includes`
  // answers the question that was actually being asked.
  if (localTable.declarations.includes(targetDecl)) return localUri;
  const outlined = outlineUriOf(targetDecl);
  if (outlined) return outlined;
  for (const uri of ctx.index.getAllUris()) {
    if (uri === localUri) continue;
    const t = ctx.index.getSymbolTable(uri);
    if (t?.declarations.includes(targetDecl)) return uri;
  }
  return localUri;
}

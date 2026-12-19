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

import type { TextDocuments } from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import type { Location as LspLocation } from "vscode-languageserver/node";
import type { SymbolTable, Declaration } from "./symbolTable";
import { isWrittenInFile } from "./query";
import type { TypeResolutionContext } from "./typeResolver";
import { resolveMemberAccess, resolveLhsTypeName, elementTypeOf } from "./typeResolver";
import type { WorkspaceIndex } from "./workspaceIndex";
import { parse } from "../parser";
import type { Tree, Node } from "web-tree-sitter";
// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ResolutionContext {
  documents: TextDocuments<TextDocument>;
  index: WorkspaceIndex;
  stdlibIndex: Record<string, { signature: string; markdown: string }>;
  /** Optional runtime type inferrer (PikeWorker.typeof_()). */
  typeInferrer?: (varName: string) => Promise<string | null>;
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
  const site = await locateAccessSite(ctx, table, uri, line, character, tree);
  if (!site) return null;

  const lhsDecl = await resolveLhsDeclaration(site.lhsNode, table, site.typeCtx, 0);
  if (!lhsDecl) {
    // The LHS names no declaration in any symbol table. It may be a module
    // reference (`.Util.member` — Pike's relative-module syntax — or a
    // module-path like `Foo.Bar.member`): resolve it as a module file and
    // look the member up among that module's top-level symbols.
    return resolveModuleMemberAccess(ctx, site, uri);
  }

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
  // Range match, not exact-start match: the cursor may sit anywhere inside
  // the member identifier (`f->op|en`), and clients send that position as-is.
  const ref = table.references.find(
    r => r.loc.line === line &&
      character >= r.loc.character &&
      character < r.loc.character + r.name.length &&
      (r.kind === 'arrow_access' || r.kind === 'dot_access'),
  );
  if (!ref) return null;

  const doc = ctx.documents.get(uri);
  if (!doc) return null;

  const parsedTree = tree ?? parse(doc.getText(), uri);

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

  const lhsNode = findLhsNode(postfixNode, node);
  if (!lhsNode) return null;

  const typeCtx: TypeResolutionContext = { table, uri, index: ctx.index, stdlibIndex: ctx.stdlibIndex, typeInferrer: ctx.typeInferrer };
  return { lhsNode, memberName: ref.name, typeCtx };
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

  const lhsDecl = await resolveLhsDeclaration(site.lhsNode, table, site.typeCtx, 0);
  const lhsName = site.lhsNode.type === 'identifier' ? site.lhsNode.text : '';
  const declaredTypeName = await resolveLhsTypeName(lhsName, lhsDecl, site.typeCtx);
  if (!declaredTypeName) return null;

  // `items[k]->m` resolves the receiver to `items`, whose type is the
  // CONTAINER — but the member belongs to what the container holds. Without
  // this, every member access through a subscript looked the member up on a
  // class literally named `mapping(string:Item)` and found nothing.
  const typeName = isSubscript(site.lhsNode)
    ? elementTypeOf(declaredTypeName)
    : declaredTypeName;
  if (!typeName) return null;

  return { typeName, memberName: site.memberName };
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
 * A module path as it appears on the LHS of a dot access: an optional
 * leading dot (relative module) followed by dot-separated identifiers.
 */
const MODULE_PATH_RE = /^\.?[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/;

const IDENT_CHAR_RE = /[A-Za-z0-9_]/;

/**
 * Extract the dotted module/type path that ENDS at the identifier under the
 * cursor: for `Stdio.File f` with the cursor on `File` this returns
 * "Stdio.File"; on `Stdio` it returns "Stdio"; for `.Util.double_it` on
 * `Util` it returns ".Util" (Pike's relative-module form). Pure text scan —
 * works the same in type positions, expressions, and inherit paths.
 * Returns null when the cursor is not on an identifier.
 */
export function modulePathAtPosition(
  lines: string[],
  line: number,
  character: number,
): string | null {
  const text = lines[line];
  if (text === undefined) return null;

  // Identifier bounds around the cursor.
  let start = character;
  let end = character;
  while (start > 0 && IDENT_CHAR_RE.test(text[start - 1])) start--;
  while (end < text.length && IDENT_CHAR_RE.test(text[end])) end++;
  if (start === end) return null;
  if (/^[0-9]/.test(text[start])) return null;

  // Extend left over `Segment.` prefixes, then over one bare leading dot
  // (the relative-module marker `.Util`).
  let pathStart = start;
  while (pathStart > 0 && text[pathStart - 1] === ".") {
    let segStart = pathStart - 1;
    while (segStart > 0 && IDENT_CHAR_RE.test(text[segStart - 1])) segStart--;
    if (segStart === pathStart - 1) {
      // Bare dot with no identifier before it: include it only when it is
      // not itself preceded by an identifier or another dot (a chained
      // member access like `a().b` must not swallow the dot).
      const before = segStart > 0 ? text[segStart - 1] : "";
      if (before === "." || IDENT_CHAR_RE.test(before) || before === ")") break;
      pathStart = segStart;
      break;
    }
    pathStart = segStart;
  }

  const path = text.slice(pathStart, end);
  return MODULE_PATH_RE.test(path) ? path : null;
}

/**
 * Resolve `Module.member` / `.Module.member` where the LHS is a module
 * reference rather than a declaration. The module resolver maps the path to
 * a file; the member is then looked up among that file's top-level symbols
 * (file scope only — `Module.member` cannot name a member of a class inside
 * the module).
 */
async function resolveModuleMemberAccess(
  ctx: ResolutionContext,
  site: AccessSite,
  uri: string,
): Promise<AccessResult | null> {
  const lhsText = site.lhsNode.text;
  if (!MODULE_PATH_RE.test(lhsText)) return null;

  const moduleUri = await ctx.index.resolveModule(lhsText, uri);
  if (!moduleUri) return null;
  // The module file may not have been opened or reached by the background
  // index yet — index it on demand so navigation works immediately.
  const moduleTable = await ctx.index.getOrIndexSymbolTable(moduleUri);
  if (!moduleTable) return null;

  const fileScope = moduleTable.scopes.find(s => s.kind === 'file');
  if (!fileScope) return null;
  for (const declId of fileScope.declarations) {
    const decl = moduleTable.declById.get(declId);
    if (decl && decl.name === site.memberName) {
      return { decl, uri: moduleUri };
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
  const nodeRow = node.startPosition.row;
  // Tree-sitter columns and LSP characters are both UTF-16 code units.
  const ref = table.references.find(
    r => r.name === name && r.resolvesTo !== null &&
      r.loc.line === nodeRow &&
      r.loc.character === node.startPosition.column,
  );
  if (ref && ref.resolvesTo !== null) {
    return table.declById.get(ref.resolvesTo) ?? null;
  }
  // An `inherit Variable;` copied in with a class of another file names nothing
  // here: the `Variable` of `Variable.StringChoice()` is still the module.
  return table.declarations.find(
    d => d.name === name && (d.kind !== 'inherit' || isWrittenInFile(table, d)),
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
  for (const uri of ctx.index.getAllUris()) {
    if (uri === localUri) continue;
    const t = ctx.index.getSymbolTable(uri);
    if (t?.declarations.includes(targetDecl)) return uri;
  }
  return localUri;
}

/**
 * True when `path` appears on this line immediately followed by a `.`.
 *
 * Distinguishes the head of a module path from an ordinary identifier, so a
 * bare name can be sent to the runtime resolver without every unresolved
 * identifier in the file costing a worker round-trip. `Image` is installed as
 * `Image.so`, a compiled C module with no `.pmod` on disk, so nothing else
 * could tell it from a local.
 */
export function headOfDottedPath(lines: string[], line: number, path: string): boolean {
  const text = lines[line] ?? "";
  let from = 0;
  // Bounded by the line length: every iteration advances `from` by at least 1.
  for (;;) {
    const at = text.indexOf(path, from);
    if (at < 0) return false;
    const before = at > 0 ? text[at - 1] : "";
    const after = text[at + path.length] ?? "";
    if (!/[A-Za-z0-9_.]/.test(before) && after === ".") return true;
    from = at + 1;
  }
}

/**
 * The last tier of Go to Definition: a symbol that has no Pike source because
 * Pike implements it in C (ADR 0064).
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { MarkupContent, type CancellationToken, type Location as LspLocation, type Position } from "vscode-languageserver/node";
import type { Node, Tree } from "web-tree-sitter";
import { parse, withBorrowedTree } from "../parser";
import { ErrorCategory, logError } from "../util/errorLog.js";
import { receiverTypeAt, type ResolutionContext } from "./accessResolver";
import { renderPage, splitHover, writePage, type HoverText } from "./cSymbolPage";
import { loadCSymbol } from "./cSymbols";
import { isAccessOperator } from "./expressionType";
import { handleHover } from "./hoverHandler";
import { lineText, modulePathAtPosition } from "./modulePathText";
import type { NavigationContext } from "./navigationHandler";
import type { SymbolTable } from "./symbolTable";

interface NamePosition { textDocument: { uri: string }; position: Position }

const IDENTIFIERS: ReadonlySet<string> = new Set(["identifier", "predef_identifier", "backtick_identifier"]);

/** The page for the C symbol at the position, or null when there is none. */
export async function cSymbolDefinition(
  ctx: NavigationContext,
  resolutionCtx: ResolutionContext,
  table: SymbolTable,
  params: NamePosition,
  token: CancellationToken,
): Promise<LspLocation | null> {
  const path = await pathAt(ctx, resolutionCtx, table, params);
  if (!path || token.isCancellationRequested) return null;
  const symbol = await loadCSymbol(path);
  if (!symbol) return null;

  const version = await installedVersion(ctx);
  const hover = await handleHover(ctx, resolutionCtx, params, token);
  // Half a hover would be written into the page.
  if (token.isCancellationRequested) return null;
  const cut = symbol.path.lastIndexOf(".");
  const text = renderPage({
    symbol, version,
    holder: symbol.positions.size === 0 && cut > 0 ? await loadCSymbol(symbol.path.slice(0, cut)) : null,
    hover: hover && MarkupContent.is(hover.contents) ? hoverOfSymbol(hover.contents.value) : null,
  });
  try {
    const uri = pathToFileURL(await writePage(symbol, version, text)).href;
    return { uri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } } };
  } catch (error) {
    logError(ctx.connection, ErrorCategory.System, `could not write the page of ${symbol.path}`, error);
    return null;
  }
}

/** What hover says about the symbol, and not how the file names it (`import Nettle`): the page is the same from everywhere. */
function hoverOfSymbol(markdown: string): HoverText | null {
  const hover = splitHover(markdown);
  return hover && /^(?:import|inherit) /.test(hover.signature) ? null : hover;
}

/** The dotted path of the name at the position: of a member, below the type of what has it. */
async function pathAt(
  ctx: NavigationContext, resolutionCtx: ResolutionContext, table: SymbolTable, { textDocument: { uri }, position }: NamePosition,
): Promise<string | null> {
  const doc = ctx.documents.get(uri);
  if (!doc) return null;
  return withBorrowedTree(parse(doc.getText(), uri), async (tree) => {
    const name = nameNodeAt(tree, position);
    if (!name || isScoped(name)) return null;
    if (isAccessOperator(name.previousSibling)) {
      const type = await receiverTypeAt(resolutionCtx, table, uri, position, tree);
      if (type) return `${type}.${name.text}`;
      if (name.type === "backtick_identifier") return null;
    }
    if (name.type === "backtick_identifier") return name.text;
    const path = modulePathAtPosition(lineText(doc, position.line), position.character);
    return path?.startsWith(".") ? null : path;
  });
}

function nameNodeAt(tree: Tree, { line, character }: Position): Node | null {
  const node = tree.rootNode.descendantForPosition({ row: line, column: character });
  if (!node) return null;
  if (IDENTIFIERS.has(node.type)) return node;
  return node.parent && IDENTIFIERS.has(node.parent.type) ? node.parent : null;
}

/** True after `Parent::`, which names a member of a class here, and not after `predef::`. */
function isScoped(name: Node): boolean {
  const scope = name.previousSibling;
  return scope?.type === "inherit_specifier" ? scope.text !== "predef::" : scope?.type === "::";
}

/** The version of the installed Pike, from its files first: that starts no process. */
async function installedVersion({ index, worker }: NavigationContext): Promise<string | null> {
  const fromFiles = index.pikePaths.pikeHome ? await versionOfHeader(join(index.pikePaths.pikeHome, "include", "pike", "version.h")) : null;
  return fromFiles ?? (worker.pikeVersion || null);
}

async function versionOfHeader(path: string): Promise<string | null> {
  let header: string;
  try {
    header = await readFile(path, "utf8");
  } catch { return null; /* A package without the headers. */ }
  const parts = ["MAJOR", "MINOR", "BUILD"].map(part => new RegExp(`^#define PIKE_${part}_VERSION (\\d+)`, "m").exec(header)?.[1]);
  return parts.every(Boolean) ? parts.join(".") : null;
}

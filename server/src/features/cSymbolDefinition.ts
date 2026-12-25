/**
 * The last tier of Go to Definition: a symbol that has no Pike source because
 * Pike implements it in C (ADR 0064).
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { CancellationToken, Location as LspLocation } from "vscode-languageserver/node";
import { parse, withBorrowedTree } from "../parser";
import { ErrorCategory, logError } from "../util/errorLog.js";
import type { ResolutionContext } from "./accessResolver";
import { renderPage, writePage } from "./cSymbolPage";
import { cSymbolPathAt, type NamePosition } from "./cSymbolPath";
import { loadCSymbol, splitPath } from "./cSymbols";
import { describeCSymbol } from "./hoverBuiltin";
import type { NavigationContext } from "./navigationHandler";
import type { SymbolTable } from "./symbolTable";

/** The page for the C symbol at the position, or null when there is none. */
export async function cSymbolDefinition(
  ctx: NavigationContext,
  resolutionCtx: ResolutionContext,
  table: SymbolTable,
  params: NamePosition,
  token: CancellationToken,
): Promise<LspLocation | null> {
  const { uri } = params.textDocument;
  const doc = ctx.documents.get(uri);
  if (!doc) return null;
  const path = await withBorrowedTree(parse(doc.getText(), uri), tree => cSymbolPathAt(ctx, resolutionCtx, table, params, tree));
  if (!path || token.isCancellationRequested) return null;
  const symbol = await loadCSymbol(path);
  if (!symbol) return null;

  const version = await installedVersion(ctx);
  const [holder] = splitPath(symbol.path);
  const text = renderPage({
    symbol, version,
    holder: symbol.positions.size === 0 && holder ? await loadCSymbol(holder) : null,
    description: describeCSymbol(ctx, symbol),
  });
  try {
    const page = pathToFileURL(await writePage(symbol, version, text)).href;
    return { uri: page, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } } };
  } catch (error) {
    logError(ctx.connection, ErrorCategory.System, `could not write the page of ${symbol.path}`, error);
    return null;
  }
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

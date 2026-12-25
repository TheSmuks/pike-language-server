/** Hover on a name that every Pike file has, and on what Pike implements in C. */

import { MarkupContent, type Hover } from "vscode-languageserver/node";
import type { Tree } from "web-tree-sitter";
import type { ResolutionContext } from "./accessResolver";
import { cSymbolPathsAt, type NamePosition } from "./cSymbolPath";
import { loadCSymbol, type CSymbol } from "./cSymbols";
import { buildPredefHoverMarkdown, formatHover, renderPredefSignature, type HoverInfo } from "./hoverContent";
import type { HoverContext } from "./hoverHandler";
import type { SymbolTable } from "./symbolTable";

type Described = Pick<HoverInfo, "signature" | "documentation" | "isAutodoc">;

/** What the bundled indexes say about a name of `predef::`. */
export function describePredef(ctx: HoverContext, name: string): Described | null {
  const type = Object.hasOwn(ctx.predefBuiltins, name) ? ctx.predefBuiltins[name] : null;
  if (type) {
    const overloads = renderPredefSignature(name, type);
    return {
      signature: overloads.join("\n"), isAutodoc: true,
      documentation: buildPredefHoverMarkdown(name, overloads, ctx.predefAutodoc?.[name]),
    };
  }
  const entry = ctx.stdlibIndex[`predef.${name}`];
  return entry ? { signature: entry.signature || `class ${name}`, documentation: entry.markdown, isAutodoc: true } : null;
}

/**
 * What hover and the page say about a symbol implemented in C. It depends on
 * the symbol alone, not on where it is named or whether Pike runs: a page is
 * written once (ADR 0064).
 */
export function describeCSymbol(ctx: HoverContext, { path, kind, signature, documentation }: CSymbol): string {
  const known = describePredef(ctx, path) ?? { signature: signature || `${kind} ${path}`, documentation, isAutodoc: false };
  const hover = formatHover({ ...known, name: path, line: 0, character: 0 });
  return hover && MarkupContent.is(hover.contents) ? hover.contents.value : "";
}

/** Hover on a symbol implemented in C, except a global function, which the next tier has. */
export async function hoverInC(
  ctx: HoverContext, resolutionCtx: ResolutionContext, table: SymbolTable, params: NamePosition, tree: Tree,
): Promise<Hover | null> {
  const isGlobal = (path: string): boolean => Object.hasOwn(ctx.predefBuiltins, path);
  const paths = await cSymbolPathsAt(ctx, resolutionCtx, table, params, tree);
  if (paths.every(isGlobal)) return null;
  const symbol = await loadCSymbol(...paths);
  if (!symbol || isGlobal(symbol.path)) return null;
  // The caller sets the range to the name under the cursor.
  return { contents: { kind: "markdown", value: describeCSymbol(ctx, symbol) } };
}

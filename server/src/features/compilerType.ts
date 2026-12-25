/**
 * Asks the compiler for the type of an expression in an open document
 * (ADR 0051), for what the syntax tree cannot type.
 */

import type { CancellationToken, Position } from "vscode-languageserver/node";
import type { TextDocuments } from "vscode-languageserver/node";
import type { TextDocument } from "vscode-languageserver-textdocument";
import type { Node } from "web-tree-sitter";
import { uriToPath } from "../util/uri";
import { collectDependencyOverlays } from "./diagnosticPropagation";
import { outlineText } from "./outlineText";
import { PikeUnavailableError, type PikeWorker } from "./pikeWorker";
import type { TypeAtResult } from "./pikeWorkerTypes";
import type { RoxenOrigin } from "./roxenActivation";
import { offsetAt } from "./typeProbe";
import type { WorkspaceIndex } from "./workspaceIndex";

export interface CompilerTypeContext {
  documents: TextDocuments<TextDocument>;
  index: WorkspaceIndex;
  worker: PikeWorker;
  /** What a document has to do with Roxen, as diagnostics decide it (ADR 0050). */
  roxenOrigin(uri: string, source: string): Promise<RoxenOrigin>;
}

/** An expression, and the source it stands in. */
export interface PlacedExpression {
  source: string;
  position: Position;
  text: string;
}

/**
 * `node` in its file without the bodies of the other functions. An error in
 * one of those would keep the compiler from reaching the expression, and
 * compiling them takes time.
 */
export function placedExpression(source: string, node: Node): PlacedExpression {
  const outline = outlineText(source, node.startIndex);
  const position = { line: node.startPosition.row, character: node.startPosition.column };
  const end = { line: node.endPosition.row, character: node.endPosition.column };
  // The outline also emptied a function written inside the expression, whose body gives its type.
  const whole = outline.slice(0, offsetAt(outline, position)) + node.text + outline.slice(offsetAt(outline, end));
  return { source: whole, position, text: node.text };
}

/** The compiler's answer, or null when it cannot be asked: no Pike, no trust, a Roxen file. */
export async function compilerTypeAt(
  ctx: CompilerTypeContext, uri: string, expression: PlacedExpression, token: CancellationToken,
): Promise<TypeAtResult | null> {
  const source = ctx.documents.get(uri)?.getText() ?? expression.source;
  // Stock Pike cannot compile Roxen code; diagnostics do not ask it either.
  if (await ctx.roxenOrigin(uri, source) === "own") return null;
  const { modulePaths, includePaths, programPaths } = ctx.index.pikePaths;
  try {
    return await ctx.worker.typeAt(expression.source, expression.position, expression.text, {
      file: uriToPath(uri), modulePaths, includePaths, programPaths,
      dependencies: collectDependencyOverlays(uri, ctx.index, ctx.documents),
    }, token);
  } catch (err) {
    if (err instanceof PikeUnavailableError || token.isCancellationRequested) return null;
    // The type is an addition: without it the request still has its other answers.
    console.debug(`[compilerType] no type for an expression in ${uri}:`, err);
    return null;
  }
}

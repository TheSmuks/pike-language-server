/**
 * Asks the compiler for the type of an expression in an open document
 * (ADR 0051), for what the syntax tree cannot type.
 */

import { CancellationTokenSource, type CancellationToken, type Position } from "vscode-languageserver/node";
import type { TextDocuments } from "vscode-languageserver/node";
import type { TextDocument } from "vscode-languageserver-textdocument";
import type { Node } from "web-tree-sitter";
import { basename } from "node:path";
import { uriToPath } from "../util/uri";
import { collectDependencyOverlays } from "./diagnosticPropagation";
import { outlineText } from "./outlineText";
import { isPikeAllowed } from "./pikeTrust";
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
 * An expression in its file without the bodies of the other functions. An error
 * in one of those would keep the compiler from reaching the expression, and
 * compiling them takes time.
 */
export function placedExpression(source: string, expression: Node | { start: Position; text: string }): PlacedExpression {
  const { text } = expression;
  const position = "start" in expression ? expression.start
    : { line: expression.startPosition.row, character: expression.startPosition.column };
  const lines = text.split("\n");
  const end = {
    line: position.line + lines.length - 1,
    character: lines[lines.length - 1].length + (lines.length === 1 ? position.character : 0),
  };
  const outline = outlineText(source, offsetAt(source, position));
  // The outline also emptied a function written inside the expression, whose body gives its type.
  const whole = outline.slice(0, offsetAt(outline, position)) + text + outline.slice(offsetAt(outline, end));
  return { source: whole, position, text };
}

/** A type with the classes by name: `object(is Stdio.File)` → `Stdio.File`, and those of `uri` without its file. */
export function readableType(type: string, uri: string): string {
  return type
    .replace(/\{ (\w+) = [^{}]* \}/g, "$1")
    .replace(/object\((?:is|implements) ([^()]*(?:\(\)[^()]*)*)\)/g, "$1")
    .replaceAll(`${basename(uriToPath(uri))}()->`, "");
}

/**
 * Whether the compiler can say anything about a document: not without trust, and
 * not about Roxen code, which stock Pike cannot compile. Diagnostics do not ask
 * it either. To be known before the work of placing an expression.
 */
export async function canAskCompiler(ctx: CompilerTypeContext, uri: string): Promise<boolean> {
  const document = ctx.documents.get(uri);
  return isPikeAllowed() && document !== undefined && await ctx.roxenOrigin(uri, document.getText()) !== "own";
}

/**
 * How long a request waits for the compiler. What it was asked goes on, and the
 * answer is kept: whoever asks again has it.
 */
export const COMPILE_WAIT_MS_MAX = 500;

/**
 * Longest text to compile. Without its function bodies a file is far shorter;
 * one whose braces do not balance keeps them all (#315).
 */
const COMPILED_LENGTH_MAX = 200_000;

/** The compiler's answer, "timedOut" when it takes too long, or null when it has none. */
export async function compilerTypeAt(
  ctx: CompilerTypeContext, uri: string, expression: PlacedExpression, token: CancellationToken,
): Promise<TypeAtResult | null> {
  if (expression.source.length > COMPILED_LENGTH_MAX) return null;
  const question = new CancellationTokenSource();
  const cancelled = token.onCancellationRequested(() => question.cancel());
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<TypeAtResult>(resolve => {
    timer = setTimeout(() => { ctx.worker.keepLate(question); resolve({ status: "timedOut" }); }, COMPILE_WAIT_MS_MAX);
  });
  try {
    return await Promise.race([askWorker(ctx, uri, expression, question.token), late]);
  } finally {
    clearTimeout(timer);
    cancelled.dispose();
  }
}

async function askWorker(
  ctx: CompilerTypeContext, uri: string, expression: PlacedExpression, token: CancellationToken,
): Promise<TypeAtResult | null> {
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

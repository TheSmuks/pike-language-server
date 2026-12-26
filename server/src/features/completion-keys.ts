/** Completion of the keys of a mapping, after `args->` and in `args["` (ADR 0067). */

import { CompletionItemKind, type CompletionItem } from "vscode-languageserver/node";
import type { Node, Tree } from "web-tree-sitter";
import { padSortKey } from "./completion-items";
import type { Caret } from "./completion-members";
import { readText, resolutionFor } from "./completion-resolution";
import { openBracketsBefore } from "./completionReceiver";
import type { CompletionContext } from "./completionTrigger";
import { ExpressionTyper } from "./expressionType";
import { chainAtEnd, keyUses, mappingValueType, type KeyFile, type KeyReceiver } from "./mappingKeys";
import { scopeAt } from "./nameBinding";
import { codeOf } from "./receiverText";
import { outlineText } from "./outlineText";
import { buildSymbolTable, type Location } from "./symbolTable";
import { parse } from "../parser";

const KEY_PRIORITY = 0;

/** The keys used elsewhere in the function, the ones used most first. The one being typed at `at` is none yet. */
export function keyItems(file: KeyFile, receiver: KeyReceiver, at: Location, valueType: string): CompletionItem[] {
  const uses = new Map<string, number>();
  for (const { key, start } of keyUses(file, receiver)) {
    const isTyped = start.line === at.line && start.character <= at.character && at.character <= start.character + key.length;
    if (!isTyped && key !== "") uses.set(key, (uses.get(key) ?? 0) + 1);
  }
  return [...uses].map(([key, count]) => ({
    label: key, kind: CompletionItemKind.Property, filterText: key, sortText: padSortKey(KEY_PRIORITY) + key,
    detail: `${valueType} (key this function uses ${count === 1 ? "once" : `${count} times`})`,
  }));
}

/** An index whose string is being typed: `args["ti`. */
interface OpenIndex { receiver: KeyReceiver; /** Where the text of the string starts. */ start: number }

/**
 * Read from the caret back, a part at a time: this is asked at every completion,
 * and a pattern tried from each character of the line took 4 s for 40 KB of hex.
 */
function openIndexAt(lineText: string, line: number, character: number): OpenIndex | null {
  const before = lineText.slice(0, character);
  const start = before.lastIndexOf('"') + 1;
  if (start === 0 || before.includes("\\", start)) return null;
  const index = before.slice(0, start - 1).trimEnd();
  if (!index.endsWith("[")) return null;
  const text = chainAtEnd(index.slice(0, -1).trimEnd());
  if (text === null) return null;
  // In `"args["` the last quote closes a string, and after `//` there is none.
  if (codeOf(before.slice(0, start)).at(-1) !== '"') return null;
  return { receiver: { text, start: { line, character: before.lastIndexOf(text, index.length) } }, start };
}

/** The keys to offer in `args["…`, or null where the caret is in no such index. */
export async function completeKeys(caret: Caret, lineText: string, ctx: CompletionContext): Promise<CompletionItem[] | null> {
  const { at, offset, root } = caret;
  const index = openIndexAt(lineText, at.line, at.character);
  if (!index) return null;
  const [, rest, quote] = /^([^"\\]*)(")?/.exec(lineText.slice(at.character)) ?? ["", ""];
  const isClosed = quote !== undefined;
  if (isClosed && !root.hasError) return await keysFor({ ...caret, source: ctx.source }, index, rest.length, isClosed, ctx);
  const receiverStart = offset - at.character + index.receiver.start.character;
  const source = outlineText(finishedIndex(root, ctx.source, offset, receiverStart), offset);
  const tree = parse(source);
  try {
    const table = buildSymbolTable(tree, ctx.uri, 0, undefined, source);
    return await keysFor({ at, source, root: tree.rootNode, table }, index, isClosed ? rest.length : 0, isClosed, ctx, () => tree.copy());
  } finally {
    tree.delete();
  }
}

/** The items, each in the place of the string from its start to `restLength` after the caret. `read` gives the tree of a source that is not the document's. */
async function keysFor(
  { at, source, root, table }: KeyFile & { at: Location; source: string }, { receiver, start }: OpenIndex,
  restLength: number, isClosed: boolean, ctx: CompletionContext, read?: () => Tree,
): Promise<CompletionItem[]> {
  const typer = new ExpressionTyper(resolutionFor(table, ctx), async uri => uri === ctx.uri ? source : await readText(ctx, uri), { flow: {} });
  try {
    await typer.sources.treeOf(ctx.uri, ctx.uri, read);
    const place = { table, uri: ctx.uri, scopeId: scopeAt(table, receiver.start), at: { line: at.line, character: start } };
    const valueType = await mappingValueType(typer, await typer.written(receiver.text, place));
    if (valueType === null) return [];
    const range = { start: { line: at.line, character: start }, end: { line: at.line, character: at.character + restLength } };
    return keyItems({ root, table }, receiver, at, valueType)
      .map(item => ({ ...item, textEdit: { range, newText: isClosed ? item.label : `${item.label}"]` } }));
  } finally {
    typer.dispose();
  }
}

/** The source with the string, the brackets around it and the statement closed, where the line ends after them. */
function finishedIndex(root: Node, source: string, offset: number, receiverStart: number): string {
  const closed = /^[^"\\\n]*"\s*\]?/.exec(source.slice(offset, offset + 200))?.[0].length ?? 0;
  const after = source.slice(offset + closed);
  const isLineEnd = /^[^\S\n]*(?:[)\]]+[^\S\n]*)?(?:\n|$)/.exec(after);
  const closers = isLineEnd ? `${openBracketsBefore(root, source, receiverStart)};` : "";
  return `${source.slice(0, offset)}"]${closers}${after.slice(isLineEnd ? isLineEnd[0].trimEnd().length : 0)}`;
}

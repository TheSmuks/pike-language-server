/**
 * Completion handlers — textDocument/completion + completionItem/resolve.
 *
 * Extracted from navigationHandler.ts to keep file sizes under 500 lines.
 */

import {
  type Connection,
  type CancellationToken,
  type CompletionItem,
  type CompletionParams,
  MarkupKind,
} from "vscode-languageserver/node";
import type { NavigationContext } from "./navigationHandler";
import { readDocument } from "./accessResolver";
import { canAskCompiler, COMPILE_WAIT_MS_MAX, compilerTypeAt } from "./compilerType";
import type { ResolveResult } from "./pikeWorker";
import { getCompletions } from "./completion";
import type { AskCompiler } from "./completion-compiler";
import { findIdentifierPrefixRange } from "./completion-items";
import { deprecatedFieldsRead, entryDeprecatedBy } from "./deprecation";
import { parse, UnreadableText, withBorrowedTree } from "../parser";
import { logError, ErrorCategory } from "../util/errorLog.js";

/**
 * Attach textEdit to each completion item that doesn't already have one,
 * replacing the identifier prefix being typed instead of inserting at cursor.
 */
function attachPrefixTextEdits(
  items: CompletionItem[],
  prefixRange: { start: { line: number; character: number }; end: { line: number; character: number } },
): void {
  for (const item of items) {
    if (!item.textEdit) {
      const newText = item.insertText ?? item.label;
      item.textEdit = { range: prefixRange, newText };
      // insertText is redundant when textEdit is present; clear it.
      delete item.insertText;
    }
  }
}

/** Tag what the library's documentation calls deprecated too, and say it the way the client reads it. */
function markDeprecatedItems(ctx: NavigationContext, items: CompletionItem[]): void {
  const fields = deprecatedFieldsRead(ctx.clientFeatures).completion;
  for (const item of items) {
    const { fqn } = (item.data as CompletionResolveData | undefined) ?? {};
    const entry = fqn === undefined ? undefined : ctx.stdlibIndex[fqn];
    if (item.tags === undefined && !(entry && entryDeprecatedBy(entry))) continue;
    delete item.tags;
    Object.assign(item, fields);
  }
}

interface CompletionResolveData {
  source: "stdlib" | "autoimport" | "predef";
  fqn?: string;
  name?: string;
  module?: string;
  symbolName?: string;
}

/**
 * Register completion handlers on the connection.
 */
export function registerCompletionHandlers(
  connection: Connection,
  ctx: NavigationContext,
): void {
  // Getters, not value captures: registration runs before `initialize`
  // replaces ctx.index / the stdlib data with the real instances. A value
  // capture here would freeze the empty placeholders into every request.
  const completionBase = {
    get index() { return ctx.index; },
    get stdlibIndex() { return ctx.stdlibIndex; },
    get predefBuiltins() { return ctx.predefBuiltins; },
    get predefAutodoc() { return ctx.predefAutodoc; },
    get roxenIndex() { return ctx.roxenIndex; },
  };

  // -----------------------------------------------------------------------
  // textDocument/completion (decision 0012)
  // -----------------------------------------------------------------------

  connection.onCompletion((params, token: CancellationToken) =>
    handleCompletion(connection, ctx, completionBase, params, token),
  );

  // -----------------------------------------------------------------------
  // completionItem/resolve — lazy stdlib markdown docs (Tier 3.2)
  // -----------------------------------------------------------------------

  connection.onCompletionResolve((item: CompletionItem) =>
    resolveCompletionItem(ctx, item),
  );
}

/**
 * What the running Pike knows about a path, for one completion. That waits as
 * long for all paths together as for one compile (ADR 0051): a module can hang
 * while it loads (#342). `isLate` when it did not wait for an answer: the
 * worker still gets it, for the next completion.
 */
class MemberResolver {
  isLate = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private limit: Promise<null> | undefined;
  constructor(private readonly worker: NavigationContext["worker"]) {}

  readonly resolve = async (path: string): Promise<ResolveResult | null> => {
    if (this.isLate) return null;
    this.limit ??= new Promise(resolve => {
      this.timer = setTimeout(() => { this.isLate = true; resolve(null); }, COMPILE_WAIT_MS_MAX);
    });
    // Without a worker or Pike there is less to offer, and no error to show.
    const answer = this.worker.resolve(path).then(result => result.resolved ? result : null, () => null);
    return await Promise.race([answer, this.limit]);
  };

  dispose(): void { clearTimeout(this.timer); }
}

function compilerFor(ctx: NavigationContext, uri: string, token: CancellationToken): AskCompiler {
  return async (place) => {
    if (!(await canAskCompiler(ctx, uri))) return null;
    const expression = await place();
    return expression && compilerTypeAt(ctx, uri, expression, token);
  };
}

/** Handle textDocument/completion requests. */
async function handleCompletion(
  connection: Connection,
  ctx: NavigationContext,
  completionBase: { index: typeof ctx.index; stdlibIndex: typeof ctx.stdlibIndex; predefBuiltins: typeof ctx.predefBuiltins; predefAutodoc: typeof ctx.predefAutodoc; roxenIndex: typeof ctx.roxenIndex },
  params: CompletionParams,
  token: CancellationToken,
): Promise<{ isIncomplete: boolean; items: CompletionItem[] }> {
  const empty: { isIncomplete: false; items: CompletionItem[] } = { isIncomplete: false, items: [] };
  if (token.isCancellationRequested) return empty;

  const doc = ctx.documents.get(params.textDocument.uri);
  if (!doc) return empty;

  const table = await ctx.getSymbolTable(params.textDocument.uri);
  if (!table || token.isCancellationRequested) return empty;

  try {
    const source = doc.getText();
    if (token.isCancellationRequested) return empty;

    // getCompletions walks the tree after awaiting other files, so the
    // tree must outlive the parser cache's next eviction of this URI.
    return await withBorrowedTree(parse(source, params.textDocument.uri), async (tree) => {
      const members = new MemberResolver(ctx.worker);
      const prefixRange = findIdentifierPrefixRange(
        tree, params.position.line, params.position.character,
      );

      const result = await getCompletions(
        table, tree, params.position.line, params.position.character,
        {
          ...completionBase,
          memberResolver: members.resolve,
          uri: params.textDocument.uri,
          source,
          triggerCharacter: params.context?.triggerCharacter,
          // Read, not recomputed: activation was decided when the document last
          // changed, so completion never touches the filesystem.
          roxenActive: ctx.roxenActive.get(params.textDocument.uri) === true,
          readText: uri => readDocument(ctx, uri),
          askCompiler: compilerFor(ctx, params.textDocument.uri, token),
        },
      ).finally(() => members.dispose());

      markDeprecatedItems(ctx, result.items);
      if (prefixRange) attachPrefixTextEdits(result.items, prefixRange);
      return { ...result, isIncomplete: result.isIncomplete || members.isLate };
    });
  } catch (err) {
    if (err instanceof UnreadableText) throw err;
    logError(connection, ErrorCategory.Diagnostics, "navigationHandler.handleCompletion", err);
    return { isIncomplete: false, items: [] };
  }
}

/** Resolve a completion item with lazy stdlib markdown docs. */
function resolveCompletionItem(
  ctx: NavigationContext,
  item: CompletionItem,
): CompletionItem {
  const data = item.data as CompletionResolveData | undefined;
  if (!data) return item;
  if (data.source === "predef" && data.name) {
    const autodoc = ctx.predefAutodoc[data.name];
    if (autodoc?.markdown) {
      item.documentation = { kind: MarkupKind.Markdown, value: autodoc.markdown };
    }
  } else if ((data.source === "stdlib" || data.source === "autoimport") && data.fqn) {
    const entry = ctx.stdlibIndex[data.fqn];
    if (entry?.markdown) {
      item.documentation = { kind: MarkupKind.Markdown, value: entry.markdown };
    }
    if (data.source === "autoimport" && entry?.signature) {
      item.detail = entry.signature + ` (auto-import from ${data.module})`;
    }
  }
  return item;
}

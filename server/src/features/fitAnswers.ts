/**
 * Answers as this client can use them (ADR 0056).
 *
 * The features answer in the richest form: snippets, markdown, a tree of
 * symbols. Here, on the way out, an answer loses what the client did not
 * announce. One place, because a producer that forgets to ask shows `${1:x}`
 * to a user whose editor has no snippets, and there are seven of them.
 */

import {
  CompletionItemKind, InsertTextFormat, MarkupKind, SymbolKind,
  type CodeAction, type Command, type CompletionItem, type CompletionList, type Connection,
  type DocumentSymbol, type Hover, type MarkupContent, type SymbolInformation, type TextDocuments, type WorkspaceSymbol,
} from "vscode-languageserver/node";
import type { TextDocument } from "vscode-languageserver-textdocument";
import type { ClientFeatures } from "../clientFeatures";
import { markdownToPlainText } from "../util/plainText";
import { AUTODOC_SKELETON_LABEL } from "./completion-autodoc";

/** Nearest kind of the first LSP version, for a client that knows no later ones. */
const FIRST_COMPLETION_KIND: Partial<Record<CompletionItemKind, CompletionItemKind>> = {
  [CompletionItemKind.Folder]: CompletionItemKind.File,
  [CompletionItemKind.EnumMember]: CompletionItemKind.Value,
  [CompletionItemKind.Constant]: CompletionItemKind.Variable,
  [CompletionItemKind.Struct]: CompletionItemKind.Class,
  [CompletionItemKind.TypeParameter]: CompletionItemKind.Class,
};
const FIRST_SYMBOL_KIND: Partial<Record<SymbolKind, SymbolKind>> = {
  [SymbolKind.EnumMember]: SymbolKind.Constant,
  [SymbolKind.Struct]: SymbolKind.Class,
  [SymbolKind.TypeParameter]: SymbolKind.Class,
};

const fitCompletionKind = (kind: CompletionItemKind, known: ReadonlySet<number>): CompletionItemKind =>
  known.has(kind) ? kind : FIRST_COMPLETION_KIND[kind] ?? CompletionItemKind.Text;
const fitSymbolKind = (kind: SymbolKind, known: ReadonlySet<number>): SymbolKind =>
  known.has(kind) ? kind : FIRST_SYMBOL_KIND[kind] ?? SymbolKind.Variable;

function fitMarkup(content: MarkupContent, markup: MarkupKind): MarkupContent {
  if (content.kind === markup || content.kind === MarkupKind.PlainText) return content;
  return { kind: MarkupKind.PlainText, value: markdownToPlainText(content.value) };
}

/** `${1:text}` as its text and `$0` as nothing. */
function withoutPlaceholders(snippet: string): string {
  return snippet
    .replace(/\\.|\$\{\d+:((?:\\.|(?!\$\{)[^}\\])*)\}/g, (all, text?: string) => text ?? all)
    .replace(/\$\d+|\$\{\d+\}/g, "")
    .replace(/\\([$}\\])/g, "$1");
}

/**
 * The item without its snippet, or null when it was nothing else.
 *
 * A name is inserted as the name alone. Its parameters are types and names of
 * the declaration, which the user would have to delete before typing.
 */
function withoutSnippet(item: CompletionItem): CompletionItem | null {
  if (item.insertTextFormat !== InsertTextFormat.Snippet) return item;
  const plain: CompletionItem = { ...item, insertTextFormat: InsertTextFormat.PlainText };
  if (item.label === AUTODOC_SKELETON_LABEL && item.textEdit) {
    return { ...plain, textEdit: { ...item.textEdit, newText: withoutPlaceholders(item.textEdit.newText) } };
  }
  // The arguments of a call, all of them placeholders.
  if (item.kind === CompletionItemKind.Snippet) return null;
  if (item.textEdit) return { ...plain, textEdit: { ...item.textEdit, newText: item.label } };
  return { ...plain, insertText: item.label };
}

function fitCompletionItem(item: CompletionItem, client: ClientFeatures): CompletionItem | null {
  const fitted = client.completionSnippets ? { ...item } : withoutSnippet({ ...item });
  if (fitted === null) return null;
  if (fitted.kind !== undefined) fitted.kind = fitCompletionKind(fitted.kind, client.completionKinds);
  if (!client.completionCommitCharacters) delete fitted.commitCharacters;
  if (!client.completionPreselect) delete fitted.preselect;
  return fitDocumentation(fitted, client);
}

function fitDocumentation(item: CompletionItem, client: ClientFeatures): CompletionItem {
  if (typeof item.documentation !== "object") return item;
  return { ...item, documentation: fitMarkup(item.documentation, client.completionMarkup) };
}

function fitCompletions(list: CompletionList, client: ClientFeatures): CompletionList {
  return { ...list, items: list.items.flatMap((item) => fitCompletionItem(item, client) ?? []) };
}

/** What the client lets the server add late; the rest stays as the list had it. */
function fitResolved(item: CompletionItem, client: ClientFeatures, asked: CompletionItem): CompletionItem {
  const fitted = fitDocumentation(item, client);
  if (!client.completionResolves.has("documentation")) fitted.documentation = asked.documentation;
  if (!client.completionResolves.has("detail")) fitted.detail = asked.detail;
  return fitted;
}

function fitHover(hover: Hover, client: ClientFeatures): Hover {
  if (!isMarkupContent(hover.contents)) return hover;
  return { ...hover, contents: fitMarkup(hover.contents, client.hoverMarkup) };
}

const isMarkupContent = (contents: Hover["contents"]): contents is MarkupContent =>
  typeof contents === "object" && "kind" in contents;

function fitSymbolTree(symbols: DocumentSymbol[], known: ReadonlySet<number>): DocumentSymbol[] {
  return symbols.map((symbol) => ({
    ...symbol,
    kind: fitSymbolKind(symbol.kind, known),
    ...(symbol.children && { children: fitSymbolTree(symbol.children, known) }),
  }));
}

/** The tree as the list that clients had before it, each name with its container's. */
function flatSymbols(symbols: DocumentSymbol[], uri: string, containerName?: string): SymbolInformation[] {
  return symbols.flatMap(({ name, kind, range, tags, deprecated, children }) => [
    { name, kind, ...(tags && { tags }), ...(deprecated && { deprecated }), location: { uri, range }, ...(containerName && { containerName }) },
    ...flatSymbols(children ?? [], uri, name),
  ]);
}

function fitOutline(
  symbols: DocumentSymbol[], client: ClientFeatures, asked: { textDocument: { uri: string } },
): DocumentSymbol[] | SymbolInformation[] {
  const fitted = fitSymbolTree(symbols, client.documentSymbolKinds);
  return client.documentSymbolTree ? fitted : flatSymbols(fitted, asked.textDocument.uri);
}

const fitWorkspaceSymbols = (symbols: WorkspaceSymbol[], client: ClientFeatures): WorkspaceSymbol[] =>
  symbols.map((symbol) => ({ ...symbol, kind: fitSymbolKind(symbol.kind, client.workspaceSymbolKinds) }));

/** Without literals only commands are allowed, and a command is text in `command`. */
const fitCodeActions = (actions: (CodeAction | Command)[], client: ClientFeatures): (CodeAction | Command)[] =>
  client.codeActionLiterals ? actions : actions.filter((action) => typeof action.command === "string");

// The answer's type follows from the request, which the registration names.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Fit = (answer: any, client: ClientFeatures, asked: any) => unknown;

/** By the name or the method a handler is registered under. */
const FITS = new Map<unknown, Fit>(Object.entries({
  onCompletion: fitCompletions,
  onCompletionResolve: fitResolved,
  onHover: fitHover,
  onDocumentSymbol: fitOutline,
  onCodeAction: fitCodeActions,
  "workspace/symbol": fitWorkspaceSymbols,
}));

type Handler = (...args: unknown[]) => unknown;

function fitting(handler: Handler, fit: Fit, client: () => ClientFeatures): Handler {
  return async (params, ...rest) => {
    // A handler may change the item it was given and answer with it.
    const asked = { ...(params as object) };
    const answer = await handler(params, ...rest);
    if (answer === null || answer === undefined || answer instanceof Error) return answer;
    return fit(answer, client(), asked);
  };
}

/** The same connection, except that the answers of handlers registered through it fit the client. */
export function fitAnswers(connection: Connection, client: () => ClientFeatures): Connection {
  return new Proxy(connection, {
    get(target, property) {
      const member: unknown = Reflect.get(target, property);
      if (typeof member !== "function") return member;
      if (!/^on[A-Z]/.test(String(property))) return member;
      return (...args: unknown[]) => {
        const handler = args.pop();
        const fit = FITS.get(args[0] ?? property);
        if (fit === undefined || typeof handler !== "function") return member.call(target, ...args, handler);
        return member.call(target, ...args, fitting(handler as Handler, fit, client));
      };
    },
  });
}

/**
 * The connection, with diagnostics that say which text they are about. Whoever
 * publishes for an open document does so for its newest text only
 * (DiagnosticManager), and a closed one has no version.
 */
export function withDocumentVersions(
  connection: Connection, documents: TextDocuments<TextDocument>, client: () => ClientFeatures,
): Connection {
  const sendDiagnostics: Connection["sendDiagnostics"] = (params) => {
    const version = client().diagnosticVersion ? documents.get(params.uri)?.version : undefined;
    return connection.sendDiagnostics(version === undefined ? params : { ...params, version });
  };
  return new Proxy(connection, {
    get: (target, name) => name === "sendDiagnostics" ? sendDiagnostics : Reflect.get(target, name),
  });
}

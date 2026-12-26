/**
 * What the client said it can do, read once from its initialize parameters.
 *
 * A capability that is missing is a capability the client does not have (LSP
 * 3.17, `initialize`). Nothing here guesses from the client's name.
 */

import { MarkupKind, type ClientCapabilities } from "vscode-languageserver/node";

export interface ClientFeatures {
  /** Texts with `$1` and `${1:name}` in completion items. */
  completionSnippets: boolean;
  completionCommitCharacters: boolean;
  completionPreselect: boolean;
  completionDeprecated: boolean;
  completionTags: ReadonlySet<number>;
  completionLabelDetails: boolean;
  completionInsertReplace: boolean;
  completionKinds: ReadonlySet<number>;
  /** What `completionItem/resolve` may still add to an item. */
  completionResolves: ReadonlySet<string>;
  completionMarkup: MarkupKind;
  hoverMarkup: MarkupKind;
  signatureMarkup: MarkupKind;

  documentSymbolTree: boolean;
  documentSymbolKinds: ReadonlySet<number>;
  documentSymbolTags: ReadonlySet<number>;
  workspaceSymbolKinds: ReadonlySet<number>;
  workspaceSymbolTags: ReadonlySet<number>;
  definitionLinks: boolean;

  /** Code actions as objects. Without it only commands may be sent. */
  codeActionLiterals: boolean;
  codeActionResolves: ReadonlySet<string>;
  renamePrepare: boolean;
  /** Snippets in workspace edits (LSP 3.18). */
  editSnippets: boolean;

  diagnosticRelatedInformation: boolean;
  diagnosticCodeDescription: boolean;
  diagnosticVersion: boolean;
  diagnosticTags: ReadonlySet<number>;
  /** Asks for diagnostics, and asks again when it is told to. One without the other is not enough (ADR 0065). */
  diagnosticPull: boolean;

  workDoneProgress: boolean;
  /** Buttons under a message, and a page opened outside the editor. */
  messageActions: boolean;
  showDocument: boolean;
  configuration: boolean;
  configurationRegistration: boolean;
  fileWatcherRegistration: boolean;
  /** Tells which folders are added and removed. */
  workspaceFolders: boolean;
  /** Asks before it renames a file, and applies the edits of the answer. */
  fileWillRename: boolean;
  codeLensRefresh: boolean;
  semanticTokensRefresh: boolean;
}

/** The kinds of the first LSP version, which a client without a `valueSet` knows. */
const FIRST_KINDS = Array.from({ length: 18 }, (_, index) => index + 1);
/** What every client could resolve before `resolveSupport` came with LSP 3.16. */
const FIRST_RESOLVES = ["documentation", "detail"];

/** The client's first choice of those the server writes; plain text if it has none. */
function preferredMarkup(formats: MarkupKind[] | undefined): MarkupKind {
  return formats?.find((format) => format === MarkupKind.Markdown || format === MarkupKind.PlainText)
    ?? MarkupKind.PlainText;
}

type Fields<Prefix extends string> = Pick<ClientFeatures, Extract<keyof ClientFeatures, `${Prefix}${string}`>>;

function completionFeatures(capabilities: ClientCapabilities): Fields<"completion"> {
  const completion = capabilities.textDocument?.completion;
  const item = completion?.completionItem;
  return {
    completionSnippets: item?.snippetSupport === true,
    completionCommitCharacters: item?.commitCharactersSupport === true,
    completionPreselect: item?.preselectSupport === true,
    completionDeprecated: item?.deprecatedSupport === true,
    completionTags: new Set(item?.tagSupport?.valueSet),
    completionLabelDetails: item?.labelDetailsSupport === true,
    completionInsertReplace: item?.insertReplaceSupport === true,
    completionKinds: new Set(completion?.completionItemKind?.valueSet ?? FIRST_KINDS),
    completionResolves: new Set(item?.resolveSupport?.properties ?? FIRST_RESOLVES),
    completionMarkup: preferredMarkup(item?.documentationFormat),
  };
}

function diagnosticFeatures(capabilities: ClientCapabilities): Fields<"diagnostic"> {
  const diagnostics = capabilities.textDocument?.publishDiagnostics;
  return {
    diagnosticRelatedInformation: diagnostics?.relatedInformation === true,
    diagnosticCodeDescription: diagnostics?.codeDescriptionSupport === true,
    diagnosticVersion: diagnostics?.versionSupport === true,
    diagnosticTags: new Set(diagnostics?.tagSupport?.valueSet),
    diagnosticPull: capabilities.textDocument?.diagnostic !== undefined && capabilities.workspace?.diagnostics?.refreshSupport === true,
  };
}

function symbolFeatures(capabilities: ClientCapabilities): Fields<"documentSymbol" | "workspaceSymbol"> {
  const outline = capabilities.textDocument?.documentSymbol;
  const search = capabilities.workspace?.symbol;
  return {
    documentSymbolTree: outline?.hierarchicalDocumentSymbolSupport === true,
    documentSymbolKinds: new Set(outline?.symbolKind?.valueSet ?? FIRST_KINDS),
    documentSymbolTags: new Set(outline?.tagSupport?.valueSet),
    workspaceSymbolKinds: new Set(search?.symbolKind?.valueSet ?? FIRST_KINDS),
    workspaceSymbolTags: new Set(search?.tagSupport?.valueSet),
  };
}

export function readClientFeatures(capabilities: ClientCapabilities = {}): ClientFeatures {
  const { textDocument, window, workspace } = capabilities;
  const edits = workspace?.workspaceEdit;
  return {
    ...completionFeatures(capabilities),
    ...diagnosticFeatures(capabilities),
    ...symbolFeatures(capabilities),
    hoverMarkup: preferredMarkup(textDocument?.hover?.contentFormat),
    signatureMarkup: preferredMarkup(textDocument?.signatureHelp?.signatureInformation?.documentationFormat),
    definitionLinks: textDocument?.definition?.linkSupport === true,
    codeActionLiterals: textDocument?.codeAction?.codeActionLiteralSupport !== undefined,
    codeActionResolves: new Set(textDocument?.codeAction?.resolveSupport?.properties),
    renamePrepare: textDocument?.rename?.prepareSupport === true,
    // These snippets travel in `documentChanges`; `changes` holds plain edits only.
    editSnippets: edits?.snippetEditSupport === true && edits.documentChanges === true,
    workDoneProgress: window?.workDoneProgress === true,
    messageActions: window?.showMessage?.messageActionItem !== undefined,
    showDocument: window?.showDocument?.support === true,
    configuration: workspace?.configuration === true,
    configurationRegistration: workspace?.didChangeConfiguration?.dynamicRegistration === true,
    fileWatcherRegistration: workspace?.didChangeWatchedFiles?.dynamicRegistration === true,
    workspaceFolders: workspace?.workspaceFolders === true,
    fileWillRename: workspace?.fileOperations?.willRename === true,
    codeLensRefresh: workspace?.codeLens?.refreshSupport === true,
    semanticTokensRefresh: workspace?.semanticTokens?.refreshSupport === true,
  };
}

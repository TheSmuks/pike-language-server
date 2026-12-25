/** A client that can do everything the server knows how to use. */

import type { ClientCapabilities } from "vscode-languageserver-protocol";

const upTo = (last: number): number[] => Array.from({ length: last }, (_, index) => index + 1);

export function everyCapability(): ClientCapabilities {
  const markup: ["markdown", "plaintext"] = ["markdown", "plaintext"];
  return {
    general: { positionEncodings: ["utf-16"] },
    window: { workDoneProgress: true, showMessage: { messageActionItem: {} }, showDocument: { support: true } },
    workspace: {
      codeLens: { refreshSupport: true },
      configuration: true,
      diagnostics: { refreshSupport: true },
      didChangeConfiguration: { dynamicRegistration: true },
      didChangeWatchedFiles: { dynamicRegistration: true, relativePatternSupport: true },
      semanticTokens: { refreshSupport: true },
      symbol: { symbolKind: { valueSet: upTo(26) as never }, tagSupport: { valueSet: [1] } },
      workspaceEdit: { documentChanges: true, snippetEditSupport: true } as never,
      workspaceFolders: true,
    },
    textDocument: {
      codeAction: {
        codeActionLiteralSupport: { codeActionKind: { valueSet: [""] } },
        dataSupport: true, disabledSupport: true, isPreferredSupport: true,
        resolveSupport: { properties: ["edit"] },
      },
      completion: {
        completionItem: {
          commitCharactersSupport: true, deprecatedSupport: true, documentationFormat: markup,
          insertReplaceSupport: true, labelDetailsSupport: true, preselectSupport: true,
          resolveSupport: { properties: ["documentation", "detail"] },
          snippetSupport: true, tagSupport: { valueSet: [1] },
        },
        completionItemKind: { valueSet: upTo(25) as never },
      },
      declaration: { linkSupport: true },
      diagnostic: { dynamicRegistration: true, relatedDocumentSupport: false },
      definition: { linkSupport: true },
      documentLink: { tooltipSupport: true },
      documentSymbol: {
        hierarchicalDocumentSymbolSupport: true,
        symbolKind: { valueSet: upTo(26) as never }, tagSupport: { valueSet: [1] },
      },
      hover: { contentFormat: markup },
      implementation: { linkSupport: true },
      publishDiagnostics: {
        codeDescriptionSupport: true, dataSupport: true, relatedInformation: true,
        tagSupport: { valueSet: [1, 2] }, versionSupport: true,
      },
      rename: { prepareSupport: true },
      signatureHelp: {
        signatureInformation: {
          activeParameterSupport: true, documentationFormat: markup,
          parameterInformation: { labelOffsetSupport: true },
        },
      },
      typeDefinition: { linkSupport: true },
    },
  };
}

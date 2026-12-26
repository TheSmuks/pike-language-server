/**
 * Server capabilities definition for the Pike Language Server.
 *
 * Extracted from server.ts so the main file stays under the 500-line
 * project convention.
 */

import {
  FileOperationPatternKind,
  TextDocumentSyncKind,
  SemanticTokensOptions,
} from "vscode-languageserver/node";
import type { InitializeResult } from "vscode-languageserver/node";
import { SEMANTIC_TOKENS_LEGEND } from "./features/semanticTokens";
import type { ClientFeatures } from "./clientFeatures";
import { INSERT_PRAGMA_KIND } from "./features/strictTypesPreview";
import { SERVER_COMMANDS } from "./serverCommands";
import { PIKE_FILE_GLOBS } from "./features/pikeFiles";

// ---------------------------------------------------------------------------
// Sub-helpers
// ---------------------------------------------------------------------------

function buildTextDocumentSync(): object {
  return {
    openClose: true,
    change: TextDocumentSyncKind.Incremental,
    save: { includeText: true },
  };
}

function buildCompletionProvider(): object {
  return {
    // '.' — module/dot member access; '>' — the second char of the `->`
    // object-access operator (Pike's primary member operator); ':' — the
    // second char of the `::` inherit-scope operator. Without '>' and ':'
    // the client never auto-invokes completion after `->`/`::`; the trigger
    // context is disambiguated by tree-sitter in completionTrigger.ts.
    // '!' — the third char of the `//!` autodoc doc-comment marker; lets the
    // autodoc-skeleton completion auto-popup when `//!` is typed above a
    // declaration (see completion-autodoc.ts). Outside that context it just
    // re-invokes the normal completion list.
    // '"' — opens the key of `args["`; for any other string the answer is empty.
    triggerCharacters: ['.', '>', ':', '!', '"'],
    resolveProvider: true,
  };
}

function buildSemanticTokensProvider(): SemanticTokensOptions {
  return {
    legend: SEMANTIC_TOKENS_LEGEND,
    // Delta support: the client sends the resultId it holds and we reply with
    // only the changed slice of the token array instead of the whole file.
    full: { delta: true },
    range: true,
  };
}

function buildCodeActionProvider(): object {
  return {
    codeActionKinds: [
      "quickfix",
      "source.fixAll",
      "source.organizeImports",
      INSERT_PRAGMA_KIND,
      "refactor.extract.variable",
      "refactor.rewrite",
    ],
  };
}

function buildWorkspaceCapabilities(willRename: boolean): object {
  const renamed = {
    filters: [
      ...PIKE_FILE_GLOBS.map((glob) => ({
        scheme: "file", pattern: { glob, matches: FileOperationPatternKind.file },
      })),
      // A folder may be a module, and its new name is the module's.
      { scheme: "file", pattern: { glob: "**/*.pmod", matches: FileOperationPatternKind.folder } },
    ],
  };
  return {
    workspaceFolders: { supported: true, changeNotifications: true },
    fileOperations: { didRename: renamed, ...(willRename && { willRename: renamed }) },
  };
}

// ---------------------------------------------------------------------------
// Main export
// ---------------------------------------------------------------------------

/**
 * Build the InitializeResult (including the capabilities object) returned
 * to the client during the `initialize` handshake. Without a client, what the
 * server offers to one that can do everything.
 */
export function buildServerCapabilities(
  client: Pick<ClientFeatures, "codeActionLiterals" | "renamePrepare" | "diagnosticPull" | "fileWillRename"> =
  { codeActionLiterals: true, renamePrepare: true, diagnosticPull: true, fileWillRename: true },
): InitializeResult {
  return {
    capabilities: {
      textDocumentSync: buildTextDocumentSync(),
      documentSymbolProvider: true,
      definitionProvider: true,
      declarationProvider: true,
      typeDefinitionProvider: true,
      referencesProvider: true,
      // The options may be sent only to a client that prepares renames.
      renameProvider: client.renamePrepare ? { prepareProvider: true } : true,
      hoverProvider: true,
      completionProvider: buildCompletionProvider(),
      semanticTokensProvider: buildSemanticTokensProvider(),
      documentHighlightProvider: true,
      foldingRangeProvider: true,
      signatureHelpProvider: {
        triggerCharacters: ['(', ','],
        // Re-resolve the active parameter as the user moves between arguments
        // while the popup is already open.
        retriggerCharacters: [','],
      },
      inlayHintProvider: { resolveProvider: false },
      // Every code action here is an edit, and such a client takes only commands.
      ...(client.codeActionLiterals && { codeActionProvider: buildCodeActionProvider() }),
      // To any other client diagnostics are pushed, as those of closed files are to all.
      ...(client.diagnosticPull && { diagnosticProvider: { interFileDependencies: true, workspaceDiagnostics: false } }),
      workspaceSymbolProvider: true,
      documentLinkProvider: { resolveProvider: false },
      documentFormattingProvider: true,
      documentRangeFormattingProvider: true,
      documentOnTypeFormattingProvider: {
        firstTriggerCharacter: "}",
        moreTriggerCharacter: [";"],
      },
      selectionRangeProvider: true,
      callHierarchyProvider: true,
      typeHierarchyProvider: true,
      codeLensProvider: { resolveProvider: true },
      implementationProvider: true,
      executeCommandProvider: { commands: [...SERVER_COMMANDS] },
      workspace: buildWorkspaceCapabilities(client.fileWillRename),
    },
  } satisfies InitializeResult;
}

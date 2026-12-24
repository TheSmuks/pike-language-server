/** What the quick fix producers share. */

import type { Diagnostic, SnippetTextEdit, TextEdit } from "vscode-languageserver/node";
import type { Tree } from "web-tree-sitter";
import type { SymbolTable } from "./symbolTable";
import type { StdlibEntry } from "./completion-stdlib";

export interface QuickFixContext {
  text: string;
  tree: Tree;
  table: SymbolTable | null;
  stdlibIndex: Record<string, StdlibEntry>;
  predefBuiltins: Record<string, string>;
  /** The client applies `SnippetTextEdit`s. */
  snippetEdits: boolean;
}

/** One way to fix a diagnostic, not yet compiled. */
export interface QuickFixCandidate {
  title: string;
  /** What is compiled, and applied unless there is a snippet. */
  edits: TextEdit[];
  /** The same change with tab stops. */
  snippet?: SnippetTextEdit;
}

/** Candidates for a diagnostic, best first; none when the message is not theirs. */
export type QuickFixProducer = (diag: Diagnostic, ctx: QuickFixContext) => QuickFixCandidate[];

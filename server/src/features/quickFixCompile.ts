/**
 * Compiles for code actions, remembered while the document stands still.
 *
 * Editors ask for code actions on every cursor move, and each answer compiles
 * the file once per proposal.
 */

import type { TextDocument } from "vscode-languageserver-textdocument";
import type { DiagnosticManager } from "./diagnosticManager";
import type { DiagnoseResult } from "./pikeWorkerTypes";
import { isPikeUnavailable } from "./pikeWorkerTypes";
import type { Compile } from "./quickFixVerify";

/** No answer: a proposal that cannot be checked is not offered. */
const NOT_COMPILED: DiagnoseResult = { diagnostics: [], exit_code: 1, timedOut: true };
/** Texts remembered for one version of one document. */
const RESULTS_MAX = 64;

export class QuickFixCompiler {
  private state = "";
  private readonly results = new Map<string, DiagnoseResult>();

  constructor(
    private readonly manager: DiagnosticManager,
    private readonly reportError: (where: string, err: unknown) => void,
  ) {}

  /** Compile texts in place of `document`. */
  inPlaceOf(document: TextDocument): Compile {
    return source => this.compile(document, source);
  }

  private async compile(document: TextDocument, source: string): Promise<DiagnoseResult> {
    // The time of the last diagnose stands for the other files: it runs again
    // when one that this document uses has changed.
    const state = `${document.uri} ${document.version} ${this.manager.diagnosedAt(document.uri)}`;
    if (state !== this.state || this.results.size >= RESULTS_MAX) this.results.clear();
    this.state = state;
    const known = this.results.get(source);
    if (known) return known;
    try {
      const result = await this.manager.compile(document.uri, source);
      if (!result.timedOut && state === this.state) this.results.set(source, result);
      return result;
    } catch (err) {
      if (!isPikeUnavailable(err)) this.reportError(`quickFixCompile(${document.uri})`, err);
      return NOT_COMPILED;
    }
  }
}

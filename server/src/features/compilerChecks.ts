/**
 * When a Roxen file is not compiled, and telling the user so (ADR 0049).
 *
 * Roxen's runtime (`Roxen`, `RXML`, `inherit "module"`, the globals its loader
 * adds) exists only inside a running Roxen server. Compiling such code with
 * the stock binary reports the environment, not the code: one 709-line module
 * produced 75 errors, led by "Undefined identifier Roxen." So the compiler is
 * skipped for Roxen code. That must never look like a file without errors.
 */

import type { Connection } from "vscode-languageserver/node";
import type { PikeDiagnostic } from "./pikeWorkerTypes";
import { lookupRoxenIdentifier, roxenMembersOf, type RoxenIndexData } from "./roxenIndex";
import { logInfo, logError, ErrorCategory } from "../util/errorLog.js";
import { isConnectionClosed } from "../util/connectionClosed";
import { uriToPath } from "../util/uri";

/** `pike/compilerChecks`: sent when the compiler is skipped for a document, and when it no longer is. */
export interface CompilerChecksNotification {
  uri: string;
  /** True while the document counts as Roxen code and is not compiled. */
  off: boolean;
}

const UNDEFINED_IDENTIFIER = /Undefined identifier ([A-Za-z_]\w*)\./g;

/**
 * True when the compiler misses a name that Roxen provides.
 *
 * Ask this only for a file beside a marked Roxen file. `capitalize` and
 * `query` are among the names, and in a plain project leaving one undefined is
 * an ordinary mistake.
 *
 * One such name decides for the whole file, because Pike adds follow-up errors
 * that name nothing ("Calling a void expression."). Of the 149 files of Roxen
 * 6.1 without a marker, 34 have both.
 */
export function missesRoxenGlobal(diagnostics: readonly PikeDiagnostic[], index: RoxenIndexData): boolean {
  return diagnostics.some(({ message }) =>
    [...message.matchAll(UNDEFINED_IDENTIFIER)].some(([, name]) =>
      lookupRoxenIdentifier(index, name) !== null || roxenMembersOf(index, name).length > 0));
}

/** Tells the client and the log, once per change, which open documents are not compiled. */
export class CompilerChecksNotice {
  private readonly off = new Set<string>();

  constructor(private readonly connection: Connection) {}

  report(uri: string, off: boolean): void {
    if (this.off.has(uri) === off) return;
    if (off) {
      this.off.add(uri);
      logInfo(this.connection, `[roxen] compiler checks off for ${uriToPath(uri)}: Roxen code needs names that only a running Roxen server has`);
    } else {
      this.off.delete(uri);
    }
    void this.send({ uri, off });
  }

  private async send(params: CompilerChecksNotification): Promise<void> {
    try {
      await this.connection.sendNotification("pike/compilerChecks", params);
    } catch (err) {
      // Nobody is left to tell once the client is gone.
      if (!isConnectionClosed(err)) logError(this.connection, ErrorCategory.Diagnostics, "pike/compilerChecks", err);
    }
  }
}

/**
 * What the compiler may say about Roxen code, and telling the user when it says
 * nothing (ADR 0050).
 *
 * Roxen's runtime (`Roxen`, `RXML`, `inherit "module"`, the globals its loader
 * adds) exists only inside a running Roxen server. Compiling such code with
 * the stock binary reports the environment, not the code: one 709-line module
 * produced 75 errors, led by "Undefined identifier Roxen." So a file that is
 * Roxen code itself is skipped, and in every other file the lines that miss a
 * name of Roxen are taken out. Neither may look like code without errors.
 */

import { basename } from "node:path";
import { LogMessageNotification, MessageType, ShowMessageNotification, type Connection } from "vscode-languageserver/node";
import type { PikeDiagnostic } from "./pikeWorkerTypes";
import type { RoxenOrigin } from "./roxenActivation";
import { EMPTY_ROXEN_INDEX, lookupRoxenIdentifier, roxenMembersOf, type RoxenIndexData } from "./roxenIndex";
import type { ServerCode } from "./diagnosticCodes";
import { logInfo, logError, ErrorCategory } from "../util/errorLog.js";
import { isConnectionClosed } from "../util/connectionClosed";
import { maskLiteralsAndComments } from "../util/maskLiterals";
import { uriToPath } from "../util/uri";

/** `pike/compilerChecks`: sent when the compiler is skipped for a document, and when it no longer is. */
export interface CompilerChecksNotification {
  uri: string;
  /** True while the document counts as Roxen code and is not compiled. */
  off: boolean;
}

export interface CompilerChecksOptions {
  /** What this document has to do with Roxen. */
  origin(uri: string, source: string): Promise<RoxenOrigin>;
  /** The bundled Roxen names. Read late: it is loaded after the manager is built. */
  roxenIndex(): RoxenIndexData;
  /** The client handles `pike/compilerChecks`. Read late: `initialize` tells. */
  clientHandlesNotification(): boolean;
}

// ---------------------------------------------------------------------------
// Files that are compiled: the lines that miss a name of Roxen
// ---------------------------------------------------------------------------

const UNDEFINED_IDENTIFIER = /Undefined identifier ([A-Za-z_]\w*)\./g;

/** Pike names no identifier when `RXML.Tag` stands where a type is expected. */
const ILLEGAL_TYPE = "Indexing on illegal type.";
/** What may stand there: `RXML.Tag`, not a call such as `cache.get()` on the same line. */
const DOTTED_TYPE = /(?<![\w.])([A-Z]\w*)\s*\.\s*[A-Za-z_]/g;

/**
 * The names that mean Roxen even in a project without Roxen code. The others,
 * `query` and `capitalize` among them, are ordinary mistakes there.
 */
const RUNTIME_MODULES = new Set(["Roxen", "RXML"]);

/** Every name Pike misses in `diagnostic`, as far as its text or its line tells. */
function missingNames(diagnostic: PikeDiagnostic, codeLines: () => string[]): string[] {
  const named = [...diagnostic.message.matchAll(UNDEFINED_IDENTIFIER)].map(([, name]) => name);
  // The line of an included file is not in this text.
  if (diagnostic.message !== ILLEGAL_TYPE || diagnostic.file !== undefined) return named;
  const line = codeLines()[diagnostic.line - 1] ?? "";
  return [...line.matchAll(DOTTED_TYPE)].map(([, name]) => name);
}

const lineOf = (diagnostic: PikeDiagnostic) => `${diagnostic.file ?? ""}:${diagnostic.line}`;

/**
 * Replace the messages on every line that misses a name of Roxen with one
 * note per name. All other messages stay.
 *
 * The whole line goes, because Pike adds errors to it that name nothing
 * ("Calling a void expression."). ADR 0050 has what it adds to other lines.
 */
export function withoutRoxenNames(
  diagnostics: PikeDiagnostic[], source: string, origin: RoxenOrigin, index: RoxenIndexData,
): PikeDiagnostic[] {
  if (origin === "off") return diagnostics;
  const isRoxenName = (name: string): boolean => RUNTIME_MODULES.has(name)
    || (origin === "neighbour" && (lookupRoxenIdentifier(index, name) !== null || roxenMembersOf(index, name).length > 0));
  let lines: string[] | undefined;
  const codeLines = (): string[] => lines ??= maskLiteralsAndComments(source).split("\n");

  const notes = new Map<string, PikeDiagnostic>();
  const uncheckedLines = new Set<string>();
  for (const diagnostic of diagnostics) {
    for (const name of missingNames(diagnostic, codeLines).filter(isRoxenName)) {
      uncheckedLines.add(lineOf(diagnostic));
      notes.set(`${lineOf(diagnostic)}:${name}`, roxenNameNote(diagnostic, name));
    }
  }
  if (notes.size === 0) return diagnostics;
  return [...diagnostics.filter((diagnostic) => !uncheckedLines.has(lineOf(diagnostic))), ...notes.values()];
}

function roxenNameNote({ line, file }: PikeDiagnostic, name: string): PikeDiagnostic {
  return {
    line,
    severity: "information",
    code: "roxen-name" satisfies ServerCode,
    message: `${name} is provided by Roxen when the module runs. This line is not checked, and Pike may leave other lines unchecked.`,
    ...(file === undefined ? {} : { file }),
  };
}

// ---------------------------------------------------------------------------
// Files that are not compiled
// ---------------------------------------------------------------------------

const COMPILE_EVERYTHING: CompilerChecksOptions = {
  origin: async () => "off",
  roxenIndex: () => EMPTY_ROXEN_INDEX,
  clientHandlesNotification: () => false,
};

/** Tells the client and the log, once per change, which open documents are not compiled. */
export class CompilerChecks {
  private readonly off = new Set<string>();
  /** The files a client without `pike/compilerChecks` was told about. */
  private readonly told = new Set<string>();

  constructor(private readonly connection: Connection, private readonly options: CompilerChecksOptions = COMPILE_EVERYTHING) {}

  /** What the document has to do with Roxen. `own` means: do not compile it. */
  origin(uri: string, source: string): Promise<RoxenOrigin> {
    return this.options.origin(uri, source);
  }

  /** What to show of the compiler's messages for a document that was compiled. */
  relevant(diagnostics: PikeDiagnostic[], source: string, origin: RoxenOrigin): PikeDiagnostic[] {
    return withoutRoxenNames(diagnostics, source, origin, this.options.roxenIndex());
  }

  report(uri: string, off: boolean): void {
    if (this.off.has(uri) === off) return;
    if (off) {
      this.off.add(uri);
      logInfo(this.connection, `[roxen] ${skippedText(uri)}`);
    } else {
      this.off.delete(uri);
    }
    if (this.options.clientHandlesNotification()) void this.send("pike/compilerChecks", { uri, off });
    else if (off) this.tell(uri);
  }

  /** The same in the two notifications every editor shows: a log line per file, a message per session. */
  private tell(uri: string): void {
    if (this.told.has(uri)) return;
    const params = { type: MessageType.Info, message: skippedText(uri) };
    void this.send(LogMessageNotification.method, params);
    if (this.told.size === 0) void this.send(ShowMessageNotification.method, params);
    this.told.add(uri);
  }

  private async send(method: string, params: object): Promise<void> {
    try {
      await this.connection.sendNotification(method, params);
    } catch (err) {
      // Nobody is left to tell once the client is gone.
      if (!isConnectionClosed(err)) logError(this.connection, ErrorCategory.Diagnostics, method, err);
    }
  }
}

function skippedText(uri: string): string {
  return `Compiler checks are off for ${basename(uriToPath(uri))}: it is Roxen code, and Pike cannot compile that outside a running Roxen. To compile it anyway, set the Roxen mode ("pike.roxen.mode", or the initialization option "roxenMode") to "off".`;
}

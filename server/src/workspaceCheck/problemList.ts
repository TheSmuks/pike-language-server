/**
 * The problems found in files that are not open (ADR 0065).
 */

import { DiagnosticSeverity, type Diagnostic } from "vscode-languageserver-types";
import { normalizeUri, uriToPath } from "../util/uri";

/** About 10 MB, and more lines than anybody reads. */
export const PROBLEMS_MAX = 10_000;

export interface ListedFile {
  path: string;
  uri: string;
  diagnostics: Diagnostic[];
}

/** One name for a file, however many links lead to it. None for what is no file here, such as `file://host/share` on Linux. */
export function realPathOf(uri: string): string | undefined {
  if (!uri.startsWith("file:")) return undefined;
  try {
    return uriToPath(normalizeUri(uri));
  } catch {
    // An editor may have it open all the same. A check cannot find it.
    return undefined;
  }
}

export class ProblemList {
  /** By real path. */
  private readonly files = new Map<string, ListedFile>();
  private problems = 0;

  get size(): number { return this.files.size; }
  get(realPath: string): ListedFile | undefined { return this.files.get(realPath); }
  entries(): [string, ListedFile][] { return [...this.files]; }

  /** Errors before warnings before hints: in this order a check answers first what somebody waits for. */
  worstFirst(): [string, ListedFile][] {
    const worst = new Map(this.entries().map(([path, { diagnostics }]) =>
      [path, Math.min(...diagnostics.map(({ severity }) => severity ?? DiagnosticSeverity.Error))]));
    return this.entries().sort(([a], [b]) => worst.get(a)! - worst.get(b)!);
  }

  /** False when there is no room for it. The file is not in the list then. */
  set(realPath: string, file: ListedFile): boolean {
    this.delete(realPath);
    if (this.problems + file.diagnostics.length > PROBLEMS_MAX) return false;
    this.files.set(realPath, file);
    this.problems += file.diagnostics.length;
    return true;
  }

  delete(realPath: string): ListedFile | undefined {
    const file = this.files.get(realPath);
    if (!file) return undefined;
    this.files.delete(realPath);
    this.problems -= file.diagnostics.length;
    return file;
  }
}

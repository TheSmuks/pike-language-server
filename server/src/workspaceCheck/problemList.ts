/**
 * The problems found in files that are not open, and when each has to be
 * looked at again (ADR 0064).
 */

import type { Diagnostic } from "vscode-languageserver-types";
import { normalizeUri, uriToPath } from "../util/uri";

/** About 10 MB, and more lines than anybody reads. */
export const PROBLEMS_MAX = 10_000;
/** Names of files that files depend on. Past it a file is looked at again after every change. */
const USES_KEPT_MAX = 200_000;

export interface ListedFile {
  path: string;
  uri: string;
  diagnostics: Diagnostic[];
  /** Real paths. Null: any. */
  uses: ReadonlySet<string> | null;
}

/** One name for a file, however many links lead to it. */
export const realPathOf = (uri: string): string => uriToPath(normalizeUri(uri));

export class ProblemList {
  /** By real path. */
  private readonly files = new Map<string, ListedFile>();
  private problems = 0;
  private usesKept = 0;

  get size(): number { return this.files.size; }
  get(realPath: string): ListedFile | undefined { return this.files.get(realPath); }
  entries(): [string, ListedFile][] { return [...this.files]; }

  /** False when there is no room for it. The file is not in the list then. */
  set(realPath: string, { path, uri, diagnostics, uses }: Omit<ListedFile, "uses"> & { uses: readonly string[] | null }): boolean {
    this.delete(realPath);
    if (this.problems + diagnostics.length > PROBLEMS_MAX) return false;
    const isKept = uses !== null && this.usesKept + uses.length <= USES_KEPT_MAX;
    this.files.set(realPath, { path, uri, diagnostics, uses: isKept ? new Set(uses) : null });
    this.problems += diagnostics.length;
    this.usesKept += isKept ? uses.length : 0;
    return true;
  }

  delete(realPath: string): ListedFile | undefined {
    const file = this.files.get(realPath);
    if (!file) return undefined;
    this.files.delete(realPath);
    this.problems -= file.diagnostics.length;
    this.usesKept -= file.uses?.size ?? 0;
    return file;
  }

  /** The files whose problems can be others now that these have changed. */
  dependingOn(changed: ReadonlySet<string>): [string, ListedFile][] {
    return this.entries().filter(([, { uses }]) => uses === null || [...changed].some((path) => uses.has(path)));
  }
}

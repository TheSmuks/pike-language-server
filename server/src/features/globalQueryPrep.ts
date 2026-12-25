/**
 * Global query preparation for WorkspaceIndex.
 *
 * Extracted from workspaceResolution.ts to keep that file under the 500-line
 * TigerStyle limit. The first global query (workspace symbol, find references,
 * rename, call hierarchy) must block to build the complete index; this module
 * owns that on-demand full-scan orchestration.
 *
 * Re-exported from workspaceResolution.ts so existing import sites keep
 * working unchanged.
 */

import type { Connection } from "vscode-languageserver/node";
import type { CancellationToken } from "vscode-jsonrpc";
import type { SymbolTable } from "./symbolTable";
import type { WorkspaceIndex } from "./workspaceIndex";
import type { NavigationContext } from "./navigationHandler";
import { HEADER_EXTENSIONS, indexWorkspaceFiles, PROGRAM_EXTENSIONS } from "./backgroundIndex";
import { restoreEmptyLiveEntries, type RestoreNameFilter } from "./restoreLiveEntries";

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

/**
 * Options for ensuring the workspace is indexed before a global query.
 */
export interface GlobalQueryPrepOptions {
  connection: Connection;
  index: WorkspaceIndex;
  workspaceRoot: string;
  cancellationToken?: CancellationToken;
  ignoreGlobs?: string[];
  maxFileSizeBytes?: number;
  fullScanFileLimit?: number;
  /**
   * The name a name-based query matches on (references, rename, incoming
   * calls, subtypes, implementations). Such a query
   * only needs the files that spell the name (see BackgroundIndexOptions.
   * contentMustInclude), so only those are indexed — on Roxen's 448 files the
   * first references query went from ~10 s to well under one. The scan is
   * then not a full one, so it is not recorded as done.
   */
  identifier?: string;
}

// ---------------------------------------------------------------------------
// prepareGlobalQuery
// ---------------------------------------------------------------------------

/**
 * Ensure the workspace is fully indexed before a global query proceeds.
 *
 * In `openFiles` mode, the first global query (workspace symbol, find
 * references, rename, call hierarchy) must block to build the complete index.
 * This function triggers a full workspace scan via indexWorkspaceFiles, which
 * discovers and indexes any unindexed files. The scan itself handles batching,
 * yielding between batches, workDoneProgress reporting, and cancellation at
 * safe boundaries.
 *
 * Per contracts/lsp-resource-state.md:
 * - The first request reports workDoneProgress and supports cancellation.
 * - Without cancellation, results must be complete — never partial.
 * - Cancelled preparation is NOT marked done; the next query retries.
 * - Entries emptied by memory-pressure demotion are not rebuilt here: the
 *   caller restores them (restoreEmptyLiveEntries) with demotion held (#205).
 *
 * Idempotent: if the index has already been globally prepared, returns 0
 * immediately without re-scanning.
 *
 * Returns the total number of indexed entries after preparation.
 */
export async function prepareGlobalQuery(
  options: GlobalQueryPrepOptions,
): Promise<number> {
  const { connection, index, workspaceRoot } = options;

  // Idempotency: skip if a full scan has already completed.
  const isScanned = index.isGlobalPrepDone();
  if (isScanned && options.identifier === undefined) return index.size;

  if (!workspaceRoot) {
    index.markGlobalPrepDone();
    if (options.identifier !== undefined) await resolveDependenciesOfUsers(index, options.identifier);
    return index.size;
  }

  // A header is indexed with the files that include it, and those need not
  // spell the name. A full scan reads none, so a name still needs them.
  const extensions = options.identifier === undefined ? PROGRAM_EXTENSIONS
    : isScanned ? HEADER_EXTENSIONS : [...PROGRAM_EXTENSIONS, ...HEADER_EXTENSIONS];

  // Delegate to backgroundIndex — it handles discovery, filtering, batching,
  // yielding, progress, and cancellation between batches.
  await indexWorkspaceFiles({
    connection,
    index,
    workspaceRoot,
    indexingMode: "full",
    cancellationToken: options.cancellationToken,
    ignoreGlobs: options.ignoreGlobs,
    maxFileSizeBytes: options.maxFileSizeBytes,
    fullScanFileLimit: options.fullScanFileLimit,
    contentMustInclude: options.identifier,
    extensions,
  });

  // Per contract: cancelled preparation must NOT be cached as complete.
  // Leave globalPrepDone false so the next global query retries.
  if (options.cancellationToken?.isCancellationRequested) {
    return index.size;
  }

  // A full scan leaves edges unresolved, so the name's users still need theirs.
  // A name-filtered scan skipped every file without the name; marking it done
  // would make the next query for another name skip them too.
  if (options.identifier === undefined) {
    index.markGlobalPrepDone();
  } else {
    await resolveDependenciesOfUsers(index, options.identifier);
  }
  return index.size;
}

/**
 * Prepare the index for a query that matches entries by `name` only: index,
 * resolve and restore the files that spell it. Without a name, every file.
 *
 * Returns false when the request was cancelled meanwhile.
 */
export async function prepareNameQuery(
  ctx: NavigationContext,
  name: string | undefined,
  token: CancellationToken,
): Promise<boolean> {
  await prepareGlobalQuery({
    connection: ctx.connection,
    index: ctx.index,
    workspaceRoot: ctx.index.workspaceRoot,
    cancellationToken: token,
    identifier: name,
  });
  if (token.isCancellationRequested) return false;
  // An entry the sweep finds empty is a reference missing from a rename, not a
  // slower answer. Restored after preparing, because preparing re-indexes files
  // and that empties their dependents again.
  const filter: RestoreNameFilter | undefined = name === undefined
    ? undefined
    : { name, openText: (uri) => ctx.documents.get(uri)?.getText() };
  await restoreEmptyLiveEntries(ctx.index, filter);
  return !token.isCancellationRequested;
}

/**
 * Resolve the dependency edges of every indexed file that inherits `name` or
 * uses it without resolving it locally. Cross-file references travel only along those edges
 * (getDependents), and a scanned file is inserted with them unresolved (ADR
 * 0023), so a reference in a file the user had not opened was never found,
 * however long the scan ran. Stubs restored from the persistent cache carry
 * their cached edges (depsResolved); restoreEmptyLiveEntries gives them tables.
 * Bounded by the number of index entries; each file resolves once.
 */
async function resolveDependenciesOfUsers(index: WorkspaceIndex, name: string): Promise<void> {
  for (const entry of index.getAllEntries()) {
    if (entry.depsResolved === true) continue;
    if (!entry.symbolTable || !usesName(entry.symbolTable, name)) continue;
    await index.ensureDependenciesResolved(entry.uri);
  }
}

function usesName(table: SymbolTable, name: string): boolean {
  return table.references.some((ref) => ref.name === name && ref.resolvesTo === null) ||
    table.declarations.some((decl) => decl.kind === "inherit" && decl.name === name);
}

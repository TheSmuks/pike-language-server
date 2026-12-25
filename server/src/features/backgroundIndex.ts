/**
 * Background workspace indexing.
 *
 * On startup, discovers and indexes all .pike/.pmod files in the workspace.
 * Reports progress via window/workDoneProgress.
 *
 * Files are read and parsed in parallel batches for throughput, then fed to
 * WorkspaceIndex.upsertFile() sequentially (it mutates shared maps). This
 * keeps the index consistent while maximizing I/O and CPU parallelism.
 */

import type { Connection } from "vscode-languageserver/node";
import type { CancellationToken } from "vscode-jsonrpc";
import { ProgressType } from "vscode-jsonrpc";
import { readdir } from "node:fs/promises";
import { join, extname, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { minimatch } from "minimatch";
import { parse } from "../parser";
import type { WorkspaceIndex } from "./workspaceIndex";
import type { IndexingMode } from "./resourceTypes";
import { resolveAutoMode } from "./resourceConfiguration";
import { logError, logInfo, logWarn, ErrorCategory, logUnsupportedCharset } from "../util/errorLog.js";
import { readSource } from "../util/sourceDecoder.js";
import { filterByContent, filterByFileSize } from "./indexFileFilters";
import { startSpan, stopSpan, bump, measureAsync } from "./profiler";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

const workDoneProgress = new ProgressType<{
  kind: string;
  title?: string;
  message?: string;
  percentage?: number;
}>();


export interface BackgroundIndexOptions {
  connection: Connection;
  index: WorkspaceIndex;
  workspaceRoot: string;
  /** Number of files to index concurrently. Default: 8. */
  batchSize?: number;
  /** Token to cancel background indexing between batches. */
  cancellationToken?: CancellationToken;
  /**
   * Called after each file is inserted into the index. Callers must debounce
   * UI refresh work so workspace scans remain O(batches), not O(files).
   */
  onFileIndexed?: (uri: string) => void;
  /**
   * Startup indexing mode. Default: "openFiles" (no full scan).
   * "full": discover and index all workspace files.
   * "auto": full only when discovery count <= fullScanFileLimit.
   */
  indexingMode?: IndexingMode;
  /** Glob patterns to exclude from discovery. */
  ignoreGlobs?: string[];
  /** Skip files larger than this many bytes. 0 = no limit. */
  maxFileSizeBytes?: number;
  /** Max files to index in full/auto mode. 0 = no cap. */
  fullScanFileLimit?: number;
  /**
   * Index only files whose decoded source contains this text. Name-based
   * queries (references, rename) pass the target's name: a reference matches
   * only when its name equals the target's, so a file that never spells the
   * name cannot hold one, and building its symbol table is wasted work.
   */
  contentMustInclude?: string;
  /** The files to look at. Default: programs, without headers. */
  extensions?: readonly string[];
}

export const PROGRAM_EXTENSIONS: readonly string[] = [".pike", ".pmod"];
/** Files that are only ever part of the ones that `#include` them. */
export const HEADER_EXTENSIONS: readonly string[] = [".h", ".inc"];

/** Parsed file ready for insertion into the index. */
interface ParsedFile {
  filepath: string;
  uri: string;
  content: string;
  tree: import("web-tree-sitter").Tree | null;
}

// ---------------------------------------------------------------------------

// Tuning
// ---------------------------------------------------------------------------

/**
 * Maximum number of files to read and parse concurrently.
 *
 * Tree-sitter parsing is CPU-bound; file reads are I/O-bound. A batch size
 * of ~8 saturates both without excessive memory pressure (each parsed tree
 * is small — typically 10–500 KB).
 */
const BATCH_SIZE = 8;

/**
 * Yield to the event loop between batches.
 *
 * Uses setImmediate so I/O callbacks (hover, completion, diagnostics
 * requests sitting in the JSON-RPC transport) are serviced before the next
 * batch begins. setImmediate fires after the I/O polling phase, whereas
 * setTimeout(0) fires after a minimum 1ms timer — setImmediate is the
 * correct primitive for yielding between I/O-heavy batches.
 *
 * In on-demand mode (triggered by prepareGlobalQuery), this yield is what
 * keeps the server responsive while a full workspace scan is in progress.
 */
function yieldToEventLoop(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve));
}

// ---------------------------------------------------------------------------
// T052: Ignore-glob and file-size filtering (US2)
// ---------------------------------------------------------------------------

/** Check if a relative path matches any ignore-glob pattern. */
function isIgnored(relPath: string, ignoreGlobs?: string[]): boolean {
  if (!ignoreGlobs || ignoreGlobs.length === 0) return false;
  return ignoreGlobs.some(glob => minimatch(relPath, glob));
}

// ---------------------------------------------------------------------------
// Progress helpers
// ---------------------------------------------------------------------------

/**
 * Create a work-done-progress token and send the "begin" notification.
 * Returns `undefined` if the client doesn't support progress reporting.
 */
async function createProgressReporter(
  connection: Connection,
  totalFiles: number,
): Promise<string | number | undefined> {
  let token: string | number | undefined;
  try {
    token = `pike-index-${Date.now()}`;
    await connection.sendRequest("window/workDoneProgress/create", { token });
  } catch {
    // Client doesn't support workDoneProgress — that's fine
  }

  if (token) {
    try {
      connection.sendProgress(workDoneProgress, token, {
        kind: "begin",
        title: "Indexing workspace",
        message: `Found ${totalFiles} files`,
      });
    } catch {
      // Ignore progress errors
    }
  }
  return token;
}

/** Send a progress "report" tick (percentage complete). */
function reportProgress(
  connection: Connection,
  token: string | number | undefined,
  indexed: number,
  totalFiles: number,
): void {
  if (!token || indexed <= 0) return;
  try {
    connection.sendProgress(workDoneProgress, token, {
      kind: "report",
      message: `Indexed ${indexed}/${totalFiles} files`,
      percentage: Math.round((indexed / totalFiles) * 100),
    });
  } catch {
    // Ignore progress errors
  }
}

/** Send a progress "end" notification. */
function reportProgressDone(
  connection: Connection,
  token: string | number | undefined,
  indexed: number,
  errors: number,
): void {
  if (!token) return;
  try {
    connection.sendProgress(workDoneProgress, token, {
      kind: "end",
      message: `Indexed ${indexed} files (${errors} errors)`,
    });
  } catch {
    // Ignore progress errors
  }
}

// ---------------------------------------------------------------------------
// Batch processing
// ---------------------------------------------------------------------------

/** Read + parse a single file; returns null on failure. */
async function parseFile(
  filepath: string,
  connection: Connection,
): Promise<ParsedFile | null> {
  const uri = pathToFileURL(filepath).href;
  try {
    startSpan("readFile");
    const content = await measureAsync("readFile", () =>
      readSource(filepath, (declared) =>
        logUnsupportedCharset(connection, `readFile(${filepath})`, declared),
      ),
    );
    stopSpan("readFile");
    bump("fileReads");
    const tree = parse(content);
    return { filepath, uri, content, tree };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EACCES" || code === "EPERM" || code === "ENOENT") {
      logWarn(connection, `skipping ${filepath}: ${code}`);
    } else {
      logError(connection, ErrorCategory.Index, `indexWorkspaceFiles:readFile(${filepath})`, err);
    }
    return null;
  }
}

/**
 * Insert parsed files into the index using the fast background path.
 *
 * Uses upsertBackgroundFile() which is synchronous and skips async dependency
 * resolution. Dependencies are resolved lazily when files are opened or queried.
 * This makes bulk indexing ~10× faster by eliminating per-file async fs ops.
 */
function upsertParsedBatch(
  parsed: (ParsedFile | null)[],
  index: WorkspaceIndex,
  connection: Connection,
  onFileIndexed?: (uri: string) => void,
): { indexed: number; errors: number; uris: string[] } {
  let indexed = 0;
  let errors = 0;
  const uris: string[] = [];

  for (const file of parsed) {
    if (!file || !file.tree) continue;
    // Opened since the scan listed it: its text in the editor counts.
    if (index.documents.get(file.uri)) {
      file.tree.delete();
      continue;
    }

    try {
      index.upsertBackgroundFile(
        file.uri,
        0,
        file.tree,
        file.content,
      );
      uris.push(file.uri);
      onFileIndexed?.(file.uri);
    } catch (err) {
      errors++;
      logError(connection, ErrorCategory.Index, `indexWorkspaceFiles:upsertBackgroundFile(${file.filepath})`, err);
    }

    // Release tree memory — these are not cached (parsed without URI).
    file.tree.delete();
    indexed++;
  }
  return { indexed, errors, uris };
}

/**
 * Process all pending files in batches.
 * Reads + parses concurrently per batch, upserts sequentially.
 * Checks cancellation token between batches — stops cleanly if cancelled.
 */
async function processBatches(
  connection: Connection,
  index: WorkspaceIndex,
  pending: string[],
  batchSize: number,
  progressToken: string | number | undefined,
  totalFiles: number,
  cancellationToken?: CancellationToken,
  onFileIndexed?: (uri: string) => void,
): Promise<{ indexed: number; errors: number; cancelled: boolean }> {
  let indexed = 0;
  let errors = 0;

  for (let start = 0; start < pending.length; start += batchSize) {
    // Check cancellation between batches — exit early without error.
    if (cancellationToken?.isCancellationRequested) {
      logInfo(connection, `background indexing cancelled after ${indexed}/${totalFiles} files`);
      return { indexed, errors, cancelled: true };
    }

    const batch = pending.slice(start, start + batchSize);

    // Phase 1: Read and parse concurrently (no URI to avoid cache eviction)
    startSpan("batchParse");
    const parsed: (ParsedFile | null)[] = await measureAsync("batchParse", () =>
      Promise.all(batch.map(fp => parseFile(fp, connection))),
    );
    stopSpan("batchParse");

    // Phase 2: Insert sequentially (shared mutable state, now synchronous)
    startSpan("batchUpsert");
    const result = upsertParsedBatch(parsed, index, connection, onFileIndexed);
    stopSpan("batchUpsert");
    indexed += result.indexed;
    errors += result.errors;

    reportProgress(connection, progressToken, indexed, totalFiles);

    // Yield to the event loop between batches so interactive requests
    // (hover, completion, diagnostics) remain responsive during both
    // background startup scans and on-demand global query preparation.
    await yieldToEventLoop();

    // Re-check cancellation after yielding — the client may have cancelled
    // while we were waiting for the event loop.
    if (cancellationToken?.isCancellationRequested) {
      logInfo(connection, `background indexing cancelled after ${indexed}/${totalFiles} files (post-yield)`);
      return { indexed, errors, cancelled: true };
    }
  }
  return { indexed, errors, cancelled: false };
}

/** Leave out what is too large, or does not spell the name that is asked about. */
async function withoutUnwanted(
  files: string[], { connection, maxFileSizeBytes = 0, contentMustInclude }: BackgroundIndexOptions,
): Promise<string[]> {
  const small = maxFileSizeBytes > 0 ? await filterByFileSize(files, maxFileSizeBytes, connection) : files;
  if (contentMustInclude === undefined) return small;
  const wanted = await filterByContent(small, contentMustInclude, connection);
  logInfo(connection, `${wanted.length} of ${small.length} unindexed files mention "${contentMustInclude}"`);
  return wanted;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Index .pike and .pmod files in the workspace.
 *
 * Behavior depends on indexingMode:
 * - "openFiles" (default): no workspace scan. Files are indexed on-demand
 *   when opened. Safe for arbitrarily large workspaces.
 * - "full": discover and index all files subject to ignoreGlobs,
 *   maxFileSizeBytes, and fullScanFileLimit caps.
 * - "auto": discover first, then resolve to "full" only when the discovered
 *   count is at or below fullScanFileLimit; otherwise fall back to "openFiles".
 *
 * This is fire-and-forget — errors are logged to the connection console.
 */
export async function indexWorkspaceFiles(
  options: BackgroundIndexOptions,
): Promise<void> {
  startSpan("backgroundIndex");

  const { connection, index, workspaceRoot } = options;
  const batchSize = options.batchSize ?? BATCH_SIZE;
  const onFileIndexed = options.onFileIndexed;
  const mode = options.indexingMode ?? "openFiles";
  const ignoreGlobs = options.ignoreGlobs;
  const fullScanFileLimit = options.fullScanFileLimit ?? 0;

  if (!workspaceRoot || mode === "openFiles") {
    if (!workspaceRoot) {
      logInfo(connection, "no workspace root, skipping background indexing");
    } else {
      logInfo(connection, "openFiles indexing mode — skipping workspace scan");
    }
    stopSpan("backgroundIndex");
    return;
  }

  const extensions = options.extensions ?? PROGRAM_EXTENSIONS;
  const files = await index.filesOnDisk.list([mode, fullScanFileLimit, ...extensions, ...ignoreGlobs ?? []].join("\n"), () =>
    discoverAndFilterFiles(connection, workspaceRoot, ignoreGlobs, mode, fullScanFileLimit, extensions));
  if (files === null) {
    stopSpan("backgroundIndex");
    return;
  }

  const missing = files.filter(fp => !index.hasFile(index.filesOnDisk.uriOf(fp)));
  // Most queries by name: nothing to say, and nothing to show progress of.
  if (missing.length === 0) {
    stopSpan("backgroundIndex");
    return;
  }
  logInfo(connection, `indexing ${missing.length} of ${files.length} workspace files (batch size ${batchSize})`);
  const progressToken = await createProgressReporter(connection, files.length);

  const pending = await withoutUnwanted(missing, options);
  const { indexed, errors } = await processBatches(
    connection, index, pending, batchSize, progressToken, files.length,
    options.cancellationToken, onFileIndexed,
  );

  reportProgressDone(connection, progressToken, indexed, errors);
  logInfo(connection, `background indexing complete — ${indexed} files indexed, ${errors} errors`);
  bump("filesDiscovered", files.length);
  stopSpan("backgroundIndex");
}

/**
 * Discover files, resolve auto mode, and apply fullScanFileLimit cap.
 * Returns null if indexing should be skipped (no files, or auto→openFiles).
 */
async function discoverAndFilterFiles(
  connection: Connection,
  workspaceRoot: string,
  ignoreGlobs: string[] | undefined,
  mode: string,
  fullScanFileLimit: number,
  extensions: readonly string[],
): Promise<string[] | null> {
  const files: string[] = [];
  try {
    await measureAsync("discoverFiles", () =>
      discoverFiles(workspaceRoot, files, workspaceRoot, ignoreGlobs, extensions),
    );
  } catch (err) {
    logError(connection, ErrorCategory.Index, `indexWorkspaceFiles:discoverFiles(${workspaceRoot})`, err);
    return null;
  }

  if (files.length === 0) {
    logInfo(connection, `no ${extensions.join("/")} files found in workspace`);
    return null;
  }

  // auto mode: resolve based on discovered count vs. fullScanFileLimit.
  if (mode === "auto") {
    const resolved = resolveAutoMode("auto", files.length, fullScanFileLimit);
    if (resolved === "openFiles") {
      logInfo(
        connection,
        `auto mode: ${files.length} files exceed fullScanFileLimit ${fullScanFileLimit} — falling back to openFiles`,
      );
      return null;
    }
  }

  // full mode (or auto resolved to full): cap discovered file count.
  if (fullScanFileLimit > 0 && files.length > fullScanFileLimit) {
    logInfo(connection, `capping full scan to ${fullScanFileLimit} of ${files.length} discovered files`);
    files.length = fullScanFileLimit;
  }

  return files;
}

/**
 * Recursively discover the files with one of the extensions in a directory.
 * Skip dot-files, dot-directories, and paths matching ignoreGlobs.
 */
async function discoverFiles(
  dir: string,
  results: string[],
  workspaceRoot: string,
  ignoreGlobs: string[] | undefined,
  extensions: readonly string[],
): Promise<void> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    // Directory unreadable (permissions, deleted during scan) — skip silently.
    return;
  }

  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;

    const fullPath = join(dir, entry.name);
    const relPath = relative(workspaceRoot, fullPath);

    if (entry.isDirectory()) {
      if (isIgnored(relPath, ignoreGlobs)) continue;
      await discoverFiles(fullPath, results, workspaceRoot, ignoreGlobs, extensions);
    } else if (entry.isFile()) {
      if (!extensions.includes(extname(entry.name))) continue;
      if (isIgnored(relPath, ignoreGlobs)) continue;
      results.push(fullPath);
    }
  }
}

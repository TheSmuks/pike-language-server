/**
 * URI utilities — standardized file URI <-> path conversion.
 *
 * All server code MUST use these functions instead of manual `.slice(7)`
 * or `.replace("file://", "")`. Node's `fileURLToPath` handles
 * percent-encoding, Windows drive letters, and host authorities correctly.
 *
 * Canonicalization: `normalizeUri` resolves symlinks via `fs.realpathSync`
 * and rebuilds the URI via `pathToFileURL`. This ensures that files
 * reached through different paths (e.g., a symlink vs the real path)
 * always map to the same index key in WorkspaceIndex.
 */

import { fileURLToPath, pathToFileURL } from "node:url";
import { realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/**
 * Convert a file:// URI to a filesystem path.
 * Handles percent-encoding, Windows drive letters, and host authorities.
 * If the URI is not a file:// URI, returns it unchanged.
 */
export function uriToPath(uri: string): string {
  if (!uri.startsWith("file://")) return uri;
  let path = pathsByUri.get(uri);
  if (path === undefined) {
    path = fileURLToPath(uri);
    if (pathsByUri.size >= PATHS_BY_URI_MAX) pathsByUri.clear();
    pathsByUri.set(uri, path);
  }
  return path;
}

/**
 * Paths already converted. One click resolves every header of a file, each from
 * that file's URI, and parsing the URL took most of that time. The conversion
 * reads no disk, so an entry never goes stale.
 */
const pathsByUri = new Map<string, string>();
const PATHS_BY_URI_MAX = 20_000;

/**
 * Convert a filesystem path to a file:// URI.
 */
export function pathToUri(path: string): string {
  return pathToFileURL(path).href;
}

/**
 * Real URIs already looked up. Every index access goes through `normalizeUri`,
 * so one click asked the disk for the same few paths a hundred times. Like the
 * module resolver's answers, these stay until the workspace's files change. A
 * file that does not exist is asked for again: it may be created.
 */
const realUris = new Map<string, string>();
const REAL_URIS_MAX = 20_000;

/** Ask the disk again from now on: files or links may have moved. */
export function forgetRealUris(): void {
  realUris.clear();
}

/**
 * Canonicalize a file:// URI by resolving symlinks via realpath.
 *
 * This is the critical normalization that ensures the WorkspaceIndex
 * always uses the same key for a given file, regardless of how it was
 * reached. Without this, a file opened via VSCode (which may resolve
 * symlinks) and the same file resolved by ModuleResolver (which uses
 * the path as reported by Pike) could produce different URIs.
 *
 * For non-file:// URIs, returns the URI unchanged.
 * If realpath fails (file deleted, permissions), returns the original URI
 * so the caller can still use it for removal/cleanup.
 */
export function normalizeUri(uri: string): string {
  if (!uri.startsWith("file://")) return uri;
  const known = realUris.get(uri);
  if (known !== undefined) return known;
  try {
    const filePath = fileURLToPath(uri);
    const realPath = realpathSync(filePath);
    const realUri = pathToFileURL(realPath).href;
    if (realUris.size >= REAL_URIS_MAX) realUris.clear();
    realUris.set(uri, realUri);
    return realUri;
  } catch {
    // File may not exist yet (e.g., created event before file is written).
    // Fall back to path normalization only.
    try {
      const filePath = fileURLToPath(uri);
      return pathToFileURL(filePath).href;
    } catch {
      return uri;
    }
  }
}

/** The URI of a path whose folders are the real ones. A link keeps its own name: renaming it leaves alone what it leads to. */
export function canonicalUri(uri: string): string {
  const path = uriToPath(uri);
  return pathToUri(join(uriToPath(normalizeUri(pathToUri(dirname(path)))), basename(path)));
}

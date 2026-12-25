/** Clears the index cache of the open workspace, and nothing beside it. */

import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { getCachePath, leaveIndexCacheAlone } from "./cachePaths";

/** `<label>-<hash>` directly below `pike-lsp`: what getCachePath names, and the only thing deleted here. */
function assertCacheDirectory(directory: string): void {
  assert.match(basename(directory), /^[a-zA-Z0-9._-]+-[0-9a-f]{16}$/);
  assert.equal(basename(dirname(directory)), "pike-lsp");
}

/**
 * Delete the workspace's cache and return its directory, or null without a
 * workspace, which has none.
 *
 * This process then leaves the cache alone. It would otherwise write the index
 * it holds back at shutdown, and the next start would load what the user wanted
 * to be rid of. The next process builds a new cache.
 */
export async function clearIndexCache(workspaceRoot: Parameters<typeof getCachePath>[0]): Promise<string | null> {
  if (![workspaceRoot].flat().some(Boolean)) return null;
  const directory = resolve(getCachePath(workspaceRoot));
  assertCacheDirectory(directory);
  leaveIndexCacheAlone();
  await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  return directory;
}

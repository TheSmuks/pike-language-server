import type { WorkspaceIndex } from "./workspaceIndex";
import { readSource } from "../util/sourceDecoder.js";
import { uriToPath } from "../util/uri";

/**
 * Restricts a restore to the entries that spell `name`. A name-based sweep
 * (references, rename) matches only references named like its target, so an
 * emptied entry without the name cannot contribute, and rebuilding it was
 * most of the cost of a references query on Roxen (stdlib modules such as
 * Standards.pmod/X509.pmod, rewired by an unrelated upsert, rebuilt every
 * time). It stays empty and stale; the on-demand path rebuilds it when asked.
 */
export interface RestoreNameFilter {
  name: string;
  /** The open buffer's text, which wins over the disk copy. */
  openText: (uri: string) => string | undefined;
}

async function mentions(uri: string, filter: RestoreNameFilter): Promise<boolean> {
  const open = filter.openText(uri);
  if (open !== undefined) return open.includes(filter.name);
  try {
    return (await readSource(uriToPath(uri))).includes(filter.name);
  } catch {
    // Unreadable: keep it, so the rebuild reports the failure as it always has.
    return true;
  }
}

/**
 * Indexing a file rewires its dependents, which drops their symbol tables so
 * the wiring can be rebuilt against the symbols now available; the rebuild is
 * deferred and coalesced so that typing stays cheap. For the length of that
 * window an index entry exists but holds nothing.
 *
 * Readers that resolve one URI through the on-demand indexer — hover,
 * go-to-definition, completion — never see the window, because that path
 * rebuilds what it is asked for. Readers that sweep every entry cannot: they
 * skip what is empty, so the file simply does not participate. For a file the
 * user has open that is not a delay, it is a wrong answer — its references are
 * missing from a rename, its class is missing from a hierarchy — and no cached
 * snapshot can stand in, because a snapshot holds what is on disk and never the
 * unsaved buffer.
 *
 * The memory governor empties entries too: a demoted entry keeps its identity
 * and dependency edges but drops its symbol table, and is not stale. The
 * workspace scan skips it because it has an entry, so it must be restored here
 * or its references silently drop out of the answer (#205). The caller holds
 * demotion (`withSweepableIndex`) across this and the sweep, or the
 * governor's next tick empties what was just restored.
 *
 * Restoring the emptied entries before such a sweep is bounded by how many were
 * invalidated or demoted, and each one is a file the on-demand indexer would
 * have rebuilt the moment it was asked for it.
 */
export async function restoreEmptyLiveEntries(
  index: WorkspaceIndex,
  filter?: RestoreNameFilter,
): Promise<void> {
  const emptied: string[] = [];
  for (const entry of index.getAllEntries()) {
    if (entry.symbolTable) continue;
    if (entry.stale || entry.lifecycle === "demoted") emptied.push(entry.uri);
  }
  for (const uri of emptied) {
    if (filter !== undefined && !(await mentions(uri, filter))) continue;
    try {
      await index.getOrIndexSymbolTable(uri);
    } catch {
      // A file that cannot be re-indexed stays out of the results, which is
      // what it would have done anyway.
    }
  }
}

/**
 * Run a query that sweeps every index entry, on an index it can trust.
 *
 * Demotion is held, so what the query restores stays resident until it has read
 * it (#205). Documents being indexed right now are waited for: a sweep reads
 * entries directly, and one just opened or edited has no entry for its current
 * text yet.
 */
export async function withSweepableIndex<T>(
  ctx: { index: WorkspaceIndex; upsertInFlight: ReadonlyMap<string, Promise<unknown>> },
  run: () => Promise<T>,
): Promise<T> {
  const release = ctx.index.demotionHold.take();
  try {
    await Promise.allSettled(ctx.upsertInFlight.values());
    return await run();
  } finally {
    release();
  }
}

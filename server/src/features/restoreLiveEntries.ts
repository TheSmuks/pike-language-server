import type { CancellationToken } from "vscode-jsonrpc";
import type { WorkspaceIndex } from "./workspaceIndex";
import { readSource } from "../util/sourceDecoder.js";
import { uriToPath } from "../util/uri";

/**
 * Restricts a restore to the entries a query needs: those that spell its name,
 * and for a rename those that find a member without it (`findersOf`). A sweep
 * matches only references named like its target, so an
 * emptied entry without the name cannot contribute, and rebuilding it was
 * most of the cost of a references query on Roxen (stdlib modules such as
 * Standards.pmod/X509.pmod, rewired by an unrelated upsert, rebuilt every
 * time). It stays empty and stale; the on-demand path rebuilds it when asked.
 */
export interface RestoreNameFilter {
  isWanted: (text: string) => boolean;
  /** The open buffer's text, which wins over the disk copy. */
  openText: (uri: string) => string | undefined;
}

/** Restoring wires the files up, and what is wired is not emptied again: two rounds have been enough. */
const RESTORE_ROUNDS_MAX = 5;

async function mentions(uri: string, filter: RestoreNameFilter): Promise<boolean> {
  const open = filter.openText(uri);
  if (open !== undefined) return filter.isWanted(open);
  try {
    return filter.isWanted(await readSource(uriToPath(uri)));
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
 * A stub is a file an earlier session cached: edges, and no table either. The
 * scan skips it for the same reason, so a second session renamed half of the
 * uses, or did not see the place for which the first one refused.
 *
 * Restoring the emptied entries before such a sweep is bounded by how many were
 * invalidated, demoted or cached, and each one is a file the on-demand indexer
 * would have rebuilt the moment it was asked for it.
 */
export async function restoreEmptyLiveEntries(
  index: WorkspaceIndex,
  filter?: RestoreNameFilter,
): Promise<IsSteady> {
  // Without the name, or impossible to index: left out of the answer.
  const skipped = new Set<string>();
  // Emptied again while it was read, or impossible to index: the second time tells.
  const failed = new Set<string>();
  // Indexing one file can empty another, also one restored a moment ago.
  for (let round = 0; round < RESTORE_ROUNDS_MAX; round++) {
    const emptied = [...index.getAllEntries()].filter(({ uri, symbolTable, stale, lifecycle }) =>
      !symbolTable && !skipped.has(uri) && (stale || lifecycle === "demoted" || lifecycle === "stub"));
    if (emptied.length === 0) return steadyFrom(index);
    for (const { uri } of emptied) {
      const isWanted = filter === undefined || await mentions(uri, filter);
      if (!isWanted) skipped.add(uri);
      else if (!await isRestored(index, uri)) (failed.has(uri) ? skipped : failed).add(uri);
    }
  }
  return () => false;
}

/** Does the index still hold every table that it held when all were there? */
export type IsSteady = () => boolean;

function steadyFrom(index: WorkspaceIndex): IsSteady {
  const held = index.getAllEntries().filter(({ symbolTable }) => symbolTable).map(({ uri, symbolTable }) => ({ uri, symbolTable }));
  return () => held.every(({ uri, symbolTable }) => index.getFile(uri)?.symbolTable === symbolTable);
}

/** What is indexed in the background empties tables once at its end, and typing does at every key. */
const STEADY_ROUNDS_MAX = 4;

/** Why a rename that no round could answer is refused. */
export const FILES_CHANGING = "The files were changing while the server looked for the places that name this. Try again.";

/**
 * An answer from tables that all stayed while it was worked out. A document
 * that opens is indexed with all that it inherits, in the background, and that
 * empties the tables of who inherits those. A search that ran into it did not
 * see their uses: a rename then edited `twice` in one class and left the one
 * it overrides. So the search is made again. Null when it was cancelled, and
 * `whenUnsteady` makes something of the last answer when no round was quiet.
 */
export async function fromSteadyTables<T>(
  token: CancellationToken, prepare: () => Promise<IsSteady | null>, answer: (token: CancellationToken) => Promise<T>, whenUnsteady: (last: T) => T,
): Promise<T | null> {
  for (let round = 1; round < STEADY_ROUNDS_MAX; round++) {
    const isSteady = await prepare();
    if (!isSteady) return null;
    try {
      const found = await answer(whileSteady(token, isSteady));
      if (isSteady()) return found;
    } catch (error) {
      // Stopped for the tables, or failed over one that was gone: that is what the next round is for.
      if (token.isCancellationRequested || isSteady()) throw error;
    }
  }
  const isSteady = await prepare();
  if (!isSteady) return null;
  const found = await answer(token);
  return isSteady() ? found : whenUnsteady(found);
}

/** Stops a search too when its tables are gone, since what it finds from there on is thrown away. */
const whileSteady = (token: CancellationToken, isSteady: IsSteady): CancellationToken => ({
  get isCancellationRequested() { return token.isCancellationRequested || !isSteady(); },
  onCancellationRequested: token.onCancellationRequested,
});

async function isRestored(index: WorkspaceIndex, uri: string): Promise<boolean> {
  try {
    return await index.getOrIndexSymbolTable(uri) !== null;
  } catch {
    // It stays out of the results, which is what it would have done anyway.
    return false;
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

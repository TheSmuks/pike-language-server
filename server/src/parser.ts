// Tree-sitter parser with an LRU cache of parsed documents.
//
// A changed document is parsed from scratch, never from its previous tree.
// Re-parsing incrementally is ten times faster, but where the grammar is
// ambiguous tree-sitter can settle on another reading than a fresh parse does,
// even far away from the edit: one blank line changed the tree of 35 out of
// 1,199 Roxen and Pike library files. An answer must depend on the text, not
// on how it was typed (ADR 0042).

import { Language, type Tree } from 'web-tree-sitter';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { getEmbeddedAssets } from './embeddedAssets';
import { initRuntime, parseWithinLimits, UnreadableText, useLanguage, type Parsed } from './parserRuntime';
import { LRUCache } from './util/lruCache';
import { startSpan, stopSpan, bump, measureSync, measureAsync } from './features/profiler';

// ---------------------------------------------------------------------------
// Parser singleton
// ---------------------------------------------------------------------------

let language: Language | null = null;
let initPromise: Promise<void> | null = null;
let parserReady = false;

/**
 * Initialize the tree-sitter parser.  Safe to call multiple times — subsequent
 * calls return the same promise and do not re-initialize.
 *
 * If initialization fails (e.g., WASM file transiently unavailable on NFS),
 * the cached promise is cleared so the next call retries. Without this, a
 * one-time I/O error makes the parser permanently unusable for the entire
 * server lifetime.
 */
export function initParser(wasmPath?: string): Promise<void> {
  if (initPromise) return initPromise;
  initPromise = doInit(wasmPath);
  // Allow retry on failure — transient I/O errors should not be permanent.
  initPromise.catch(() => { initPromise = null; });
  return initPromise;
}

async function doInit(wasmPath?: string): Promise<void> {
  await measureAsync("parserInit", async () => {
    const embedded = getEmbeddedAssets();

    // In the compiled binary there is no .wasm on disk, so its bytes are at hand.
    await initRuntime(embedded.runtimeWasm);

    if (embedded.grammarWasm) {
      language = await Language.load(embedded.grammarWasm);
      useLanguage(language);
      parserReady = true;
      return;
    }

    // Try WASM in multiple locations:
    // 1. Explicit path provided by caller
    // 2. Same directory as this module (standalone bundle)
    // 3. One level up (tsc output: dist/server/src/ -> dist/server/)
    // 4. Sibling to server/ directory (extension bundle: server/dist/ -> server/)
    // Resolve __dirname equivalent that works in both CJS (tsc) and ESM (esbuild)
    const thisDir = typeof __dirname !== 'undefined'
      ? __dirname
      : dirname(fileURLToPath(import.meta.url));
    const candidates = wasmPath ? [wasmPath] : [
      resolve(thisDir, 'tree-sitter-pike.wasm'),
      resolve(thisDir, '..', 'tree-sitter-pike.wasm'),
      resolve(thisDir, '..', '..', 'tree-sitter-pike.wasm'),
    ];
    for (const candidate of candidates) {
      try {
        language = await Language.load(candidate);
        break;
      } catch {
        // Try next location
      }
    }
    if (!language) {
      throw new Error(`tree-sitter-pike.wasm not found. Searched: ${candidates.join(', ')}`);
    }
    useLanguage(language);
    parserReady = true;
  });
}

// ---------------------------------------------------------------------------
// Tree cache — LRUCache with memory ceiling
// ---------------------------------------------------------------------------

interface TreeEntry extends Parsed {
  source: string;
}

/**
 * WASM memory per syntax node, measured on trees of 100,000–250,000 nodes (86
 * bytes). At the 200 assumed before, one 8,000-line file filled the cache, so
 * with two open every request that alternated between them parsed again.
 */
const TREE_BYTES_PER_NODE = 90;

/** Estimate of the WASM memory a tree occupies. */
export function treeBytes(tree: Tree): number {
  return tree.rootNode.descendantCount * TREE_BYTES_PER_NODE;
}

function estimateTreeBytes(entry: TreeEntry): number {
  return Math.max(entry.source.length, treeBytes(entry.tree));
}

const treeCache = new LRUCache<TreeEntry>({
  maxEntries: 50,
  maxBytes: 96 * 1024 * 1024,
  estimateSize: estimateTreeBytes,
  onEvict(_key, entry) { entry.tree.delete(); },
});

/**
 * The last texts that were refused, because each request asks for the same one
 * again, and refusing takes as long as the limit allows.
 */
const refused: { source: string; refusal: UnreadableText }[] = [];
const REFUSED_MAX = 8;
/** Files whose last text was refused. Bounded by the files of the workspace, and only those that no real code is like. */
const unreadable = new Set<string>();

function parseOrRefuse(source: string, uri: string): Parsed {
  try {
    const parsed = parseUnlessKnown(source, uri);
    unreadable.delete(uri);
    return parsed;
  } catch (error) {
    if (uri && error instanceof UnreadableText) unreadable.add(uri);
    throw error;
  }
}

function parseUnlessKnown(source: string, uri: string): Parsed {
  const known = refused.find(each => each.source === source);
  if (known) throw known.refusal;
  try {
    return parseWithinLimits(source, uri);
  } catch (error) {
    if (error instanceof UnreadableText) {
      refused.unshift({ source, refusal: error });
      refused.length = Math.min(refused.length, REFUSED_MAX);
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Returns true after the parser has been initialized and is ready to parse.
 * Use this to check readiness without awaiting the init promise.
 */
export function isParserReady(): boolean {
  return parserReady;
}

/**
 * Parse source text, or return the cached tree when `uri` was last parsed from
 * the same text.
 *
 * With a `uri` the tree goes into the cache, which owns and frees it. Without
 * one it belongs to the caller, who must delete it.
 *
 * Throws an `UnreadableText` for a text that would hold the server for seconds.
 */
export function parse(source: string, uri?: string): Tree {
  bump("parseCalls");
  return measureSync("parse", () => {
    if (!parserReady) throw new Error('Parser not initialized — call initParser() first');

    // Many feature handlers (hover, completion, definition, links…) call
    // parse(doc.getText(), uri) on every request, mostly for text that has not
    // changed. The cached tree must NOT be stored again here: treeCache.set()
    // on the same key frees the previous tree, the one being handed back.
    const cached = uri ? treeCache.get(uri) : undefined;
    if (cached?.source === source) {
      bump("parseCacheHits");
      return cached.tree;
    }

    const parsed = parseOrRefuse(source, uri ?? "");

    if (uri) {
      treeCache.set(uri, { ...parsed, source });
    }

    return parsed.tree;
  });
}

/**
 * Parse the text of a file that is not being edited. The tree belongs to the
 * caller: the cache is for documents, and other files must not push them out.
 * Null when the parser refuses the text: whoever asked about another file gets
 * the answer without this one, and `unreadableFiles` names it.
 */
export function parseUnopened(source: string, uri: string): Tree | null {
  if (!parserReady) throw new Error('Parser not initialized — call initParser() first');
  bump("parseCalls");
  return unlessUnreadable(() => measureSync("parse", () => parseOrRefuse(source, uri).tree));
}

/** Null instead of a refusal, for a text without which there is still an answer. */
export function unlessUnreadable<T>(read: () => T): T | null {
  try {
    return read();
  } catch (error) {
    if (error instanceof UnreadableText) return null;
    throw error;
  }
}

/** The files that have no tree, so that an answer over all files lacks them. */
export function unreadableFiles(): readonly string[] {
  return [...unreadable];
}

/**
 * Run `fn` with a handle on `tree` that the tree cache cannot invalidate.
 *
 * `parse()` hands back a tree the cache owns, and the cache frees it — via
 * `onEvict` — when the same URI is re-parsed, when the LRU ceiling is hit by
 * any other document, when the document closes, and when the memory governor
 * sweeps. web-tree-sitter reports `rootNode === null` for a freed tree, so
 * everything downstream then fails on null. Any of those frees can land while
 * a handler is suspended on an `await`, so a tree that outlives an `await`
 * needs an owner of its own.
 *
 * `Tree.copy()` is O(1): it takes a reference on the root subtree. That keeps
 * the nodes alive independently of the cache.
 *
 * Purely synchronous users do not need this — nothing can free a tree without
 * an intervening `await`. Nodes die with the borrow, so `fn` must not return
 * them.
 */
export async function withBorrowedTree<T>(
  tree: Tree,
  fn: (tree: Tree) => Promise<T> | T,
): Promise<T> {
  const borrowed = tree.copy();
  try {
    return await fn(borrowed);
  } finally {
    borrowed.delete();
  }
}

/**
 * Remove a cached tree.  Called on didClose to free memory immediately.
 */
export function deleteTree(uri: string): void {
  treeCache.delete(uri);
}

/**
 * Get the cached tree for a URI without re-parsing, or null.
 */
export function getCachedTree(uri: string): Tree | null {
  const entry = treeCache.get(uri);
  return entry?.tree ?? null;
}

/** Was the document's text so slow to parse that another form of it should not be parsed for one request? */
export function isSlowToParse(uri: string): boolean {
  return treeCache.get(uri)?.isSlow === true;
}

/**
 * Clear all cached trees.  Called on shutdown.
 */
export function clearTreeCache(): void {
  treeCache.clear();
}

/**
 * Return cache statistics for memory monitoring.
 */
export function getTreeCacheStats(): { size: number; bytes: number } {
  return { size: treeCache.size, bytes: treeCache.bytes };
}

/**
 * Evict the oldest `count` entries from the tree cache.
 * Returns the number of entries actually evicted.
 */
export function evictTreeCacheOldest(count: number): number {
  let evicted = 0;
  for (const [key] of treeCache.entries()) {
    if (evicted >= count) break;
    treeCache.delete(key);
    evicted++;
  }
  return evicted;
}

export function getLanguage(): Language {
  if (!language) throw new Error('Language not loaded — call initParser() first');
  return language;
}

export type { Tree } from 'web-tree-sitter';
export { UnreadableText };

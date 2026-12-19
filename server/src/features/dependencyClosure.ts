/**
 * Index the transitive dependency closure of an opened file (T053).
 *
 * In openFiles mode only the opened file is indexed, while cross-file features
 * need what it inherits, imports and includes as well.
 *
 * Two phases, because inheritance and include wiring runs inside the table
 * build and reads the dependency's table. The first phase finds the files from
 * their syntax; the second builds them dependencies-first. Building them in the
 * order they were found wired every file against tables that did not exist yet,
 * and each one indexed later then emptied the files already built on top of it.
 */

import { fileURLToPath } from "node:url";
import type { Tree } from "web-tree-sitter";
import type { ServerContext } from "../serverContext";
import { parse, treeBytes } from "../parser";
import { logUnsupportedCharset } from "../util/errorLog";
import { readSource } from "../util/sourceDecoder";
import { hydrateFromCache } from "./cacheHydrate";
import { orderDependenciesFirst } from "./openDocumentRepair";
import { letRequestsGoFirst, yieldToRequests } from "./requestPriority";
import type { TreeDependencies } from "./workspaceDependencies";
import { ModificationSource } from "./workspaceTypes";

/**
 * How much the trees a walk holds may take. Past it a file is parsed again when
 * its turn to be built comes: WASM memory never shrinks, so what three walks
 * hold at once for a second stays with the process.
 */
const WALK_TREE_BYTES_MAX = 32 * 1024 * 1024;

/** A dependency found on disk, waiting for its symbol table. */
export interface FoundFile {
  content: string;
  /** Owned by the walk. Null once built, and when it was not kept. */
  tree: Tree | null;
  dependencies: TreeDependencies;
}

interface Walk {
  ctx: ServerContext;
  found: Map<string, FoundFile>;
  /** Files a request indexed before any walk got to them, met on the way. */
  requested: Set<string>;
  /** Which of a found file's dependencies to follow. */
  follow: keyof TreeDependencies;
  /** Awaited before each file: reading, parsing and building block the thread. */
  pause: () => Promise<void>;
  treeBytesHeld: number;
}

/**
 * Index what `rootUri` depends on, breadth-first within the configured depth
 * and count. Files that already have a symbol table are skipped, except that
 * the walk goes on through `included`, the result of `indexIncludedFiles`, and
 * through files a request indexed: nobody has followed those yet.
 *
 * Returns the number of newly indexed files.
 */
export async function indexDependencyClosure(
  ctx: ServerContext,
  rootUri: string,
  included: ReadonlySet<string>,
): Promise<number> {
  await ctx.index.ensureDependenciesResolved(rootUri);
  const walk: Walk = {
    ctx, found: new Map(), requested: new Set(), follow: "all", pause: () => letRequestsGoFirst(ctx), treeBytesHeld: 0,
  };
  await indexWalk(walk, rootUri, ctx.index.getFile(rootUri)?.dependencies ?? [], included);

  // The opened file was built before these had tables. Whatever would now be
  // wired differently is invalidated once, after all of them.
  for (const uri of [...walk.found.keys(), ...walk.requested]) ctx.index.invalidateChangedDependents(uri);
  return walk.found.size;
}

/**
 * Index the files `rootUri` includes, directly or through another include,
 * before its own table is built.
 *
 * Includes are merged into the table at build time, so a table built without
 * them cannot resolve a macro and has to be built again. They are headers,
 * small enough to wait for, unlike the modules a file inherits or imports.
 *
 * Returns the included files.
 */
export async function indexIncludedFiles(
  ctx: ServerContext,
  rootUri: string,
  rootTree: Tree,
  rootContent: string,
): Promise<ReadonlySet<string>> {
  // Most library files include nothing, and the text says so without a walk
  // over the tree.
  if (!/#\s*include\b/.test(rootContent)) return new Set();
  const { includes } = await ctx.index.resolveTreeDependencies(rootTree, rootUri);
  const walk: Walk = { ctx, found: new Map(), requested: new Set(), follow: "includes", pause: yieldToRequests, treeBytesHeld: 0 };
  await indexWalk(walk, rootUri, includes, new Set());
  return new Set([...includes, ...walk.found.keys()]);
}

async function indexWalk(
  walk: Walk,
  rootUri: string,
  rootDependencies: Iterable<string>,
  passThrough: ReadonlySet<string>,
): Promise<void> {
  const { ctx, found, requested, follow } = walk;
  ctx.dependencyWalks.add(found);
  try {
    await findFiles(walk, rootUri, rootDependencies, passThrough);
    const order = orderDependenciesFirst([...found.keys(), ...requested], (uri) =>
      found.get(uri)?.dependencies[follow] ?? ctx.index.getFile(uri)?.dependencies ?? []);
    for (const uri of order) {
      const file = found.get(uri);
      if (file) await buildFoundFile(walk, uri, file);
      // A request may also have built a found file before its turn.
      if (requested.has(uri) || ctx.indexedOnDemand.has(uri)) await refreshRequestedFile(walk, uri);
    }
  } finally {
    ctx.dependencyWalks.delete(found);
    for (const file of found.values()) file.tree?.delete();
  }
}

/**
 * A file some walk has parsed and not built yet. A request that needs its table
 * now can build it from there instead of reading and parsing it again.
 */
export function findWalkedFile(ctx: ServerContext, uri: string): { tree: Tree; content: string } | null {
  for (const found of ctx.dependencyWalks) {
    const file = found.get(uri);
    if (file?.tree) return { tree: file.tree, content: file.content };
  }
  return null;
}

async function findFiles(
  walk: Walk,
  rootUri: string,
  rootDependencies: Iterable<string>,
  passThrough: ReadonlySet<string>,
): Promise<void> {
  const { ctx, found, requested, follow } = walk;
  const { dependencyClosureDepth, dependencyClosureCount } = ctx.resourceConfig.indexing;
  const visited = new Set<string>([rootUri]);
  let frontier = [...rootDependencies];

  for (let depth = 0; depth < dependencyClosureDepth && frontier.length > 0; depth++) {
    const nextFrontier: string[] = [];
    for (const uri of frontier) {
      if (visited.has(uri)) continue;
      visited.add(uri);
      const entry = ctx.index.getFile(uri);
      // Stubs have no table and fall through, to be restored from the cache.
      if (entry?.symbolTable) {
        const isRequested = follow === "all" && ctx.indexedOnDemand.delete(uri);
        if (isRequested) requested.add(uri);
        if (isRequested || passThrough.has(uri)) nextFrontier.push(...entry.dependencies);
        continue;
      }
      if (found.size >= dependencyClosureCount) return;
      const file = await readDependency(walk, uri);
      if (!file) continue;
      found.set(uri, file);
      keepTreeWithinBudget(walk, file);
      nextFrontier.push(...file.dependencies[follow]);
    }
    frontier = nextFrontier;
  }
}

/** Read and parse one dependency; null when it cannot be read from disk. */
async function readDependency(walk: Walk, uri: string): Promise<FoundFile | null> {
  const { ctx } = walk;
  // An open document is indexed from its buffer, never from disk.
  if (ctx.documents.get(uri)) return null;

  await walk.pause();
  // Another document's walk may be holding the same file.
  for (const found of ctx.dependencyWalks) {
    const file = found.get(uri);
    if (file?.tree) return { ...file, tree: file.tree.copy() };
  }

  let content: string;
  try {
    const filePath = fileURLToPath(uri);
    content = await readSource(filePath, (declared) =>
      logUnsupportedCharset(ctx.connection, `indexDependencyClosure(${filePath})`, declared),
    );
  } catch {
    // Not a file:// URI, or a resolved import that is a built-in module.
    return null;
  }

  // Cheaper than a parse and a build when the source is unchanged.
  if (await hydrateFromCache(ctx.index, ctx.index.workspaceRoot, uri, content)) {
    // Which of them are includes is not cached; indexing one too many is harmless.
    const dependencies = ctx.index.getFile(uri)?.dependencies ?? new Set<string>();
    return { content, tree: null, dependencies: { all: dependencies, includes: dependencies } };
  }

  // Parsed without a URI: the tree cache is for documents being edited, and
  // one closure used to push them all out of it.
  const tree = parse(content);
  try {
    return { content, tree, dependencies: await ctx.index.resolveTreeDependencies(tree, uri) };
  } catch (err) {
    tree.delete();
    throw err;
  }
}

function keepTreeWithinBudget(walk: Walk, file: FoundFile): void {
  if (!file.tree) return;
  const bytes = treeBytes(file.tree);
  if (walk.treeBytesHeld + bytes <= WALK_TREE_BYTES_MAX) {
    walk.treeBytesHeld += bytes;
    return;
  }
  file.tree.delete();
  file.tree = null;
}

async function buildFoundFile(walk: Walk, uri: string, file: FoundFile): Promise<void> {
  const { ctx } = walk;
  // Restored from the cache, or built by another closure, a query or the editor.
  const isDone = (): boolean => Boolean(ctx.index.getFile(uri)?.symbolTable) || ctx.documents.get(uri) !== undefined;
  if (isDone()) return;
  await walk.pause();
  if (isDone()) return;
  if (!file.tree) {
    file.tree = parse(file.content);
    await walk.pause();
    if (isDone()) return;
  }
  await ctx.index.upsertFile(uri, 1, file.tree, file.content, ModificationSource.BackgroundIndex);
  file.tree.delete();
  file.tree = null;
}

/** Build a requested file again if it was built before what it depends on. */
async function refreshRequestedFile(walk: Walk, uri: string): Promise<void> {
  const { index, indexedOnDemand } = walk.ctx;
  indexedOnDemand.delete(uri);
  await walk.pause();
  if (index.isUpToDate(uri)) return;
  index.invalidate(uri);
  await index.getOrIndexSymbolTable(uri);
  indexedOnDemand.delete(uri);
}

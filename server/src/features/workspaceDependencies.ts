/**
 * Dependency extraction functions for WorkspaceIndex.
 *
 * Extracted from workspaceIndex.ts to keep file sizes manageable.
 * These functions operate on a dependency context provided by WorkspaceIndex.
 */

import { type ModuleResolver } from "./moduleResolver";
import type { SymbolTable } from "./symbolTable";
import { normalizeUri, uriToPath as uriToPathUtil } from "../util/uri";
import type { Node, Tree } from "web-tree-sitter";
import { inheritPathText } from "./declarationBlockCollectors";
import { typedDescendants, type TypedNode } from "./typedDescendants";

// ---------------------------------------------------------------------------
// Context interface
// ---------------------------------------------------------------------------

/**
 * Context provided by WorkspaceIndex for dependency extraction.
 * All methods/properties are bound to the index instance.
 */
export interface DependencyContext {
  readonly resolver: ModuleResolver;
  readonly resolveImport: (importPath: string, fromUri: string) => Promise<string | null>;
  readonly resolveInherit: (pathText: string, isStringLiteral: boolean, fromUri: string) => Promise<string | null>;
  readonly resolveInclude: (pathText: string, isSystem: boolean, fromUri: string) => Promise<string | null>;
}

// ---------------------------------------------------------------------------
// Dependency extraction
// ---------------------------------------------------------------------------

type WarmPromise = { key: string; promise: Promise<import("./moduleResolver").ResolveResult | null> };

/**
 * Queue resolution promises for one inherit/import/include node, keyed
 * identically to how extractDependencies reads them back.
 */
function collectWarmPromises(node: Node, ctx: DependencyContext, fromPath: string, promises: WarmPromise[]): void {
  const pathNode = node.childForFieldName('path');
  if (!pathNode) return;
  const name = node.type === 'preproc_include' ? pathNode.text : inheritPathText(pathNode);
  if (node.type === 'preproc_include') {
    const isSystem = name.startsWith('<');
    promises.push({ key: `inc:${name}:${isSystem}`, promise: ctx.resolver.resolveInclude(name, isSystem, fromPath) });
  } else if (name.startsWith('"') && name.endsWith('"')) {
    promises.push({ key: `inh:${name}:true`, promise: ctx.resolver.resolveInherit(name, true, fromPath) });
  } else {
    promises.push({ key: `imp:${name}`, promise: ctx.resolver.resolveImport(name, fromPath) });
    promises.push({ key: `inh:${name}:false`, promise: ctx.resolver.resolveInherit(name, false, fromPath) });
  }
}

/** The nodes that name another file. */
const DEPENDENCY_NODE_TYPES: ReadonlySet<string> = new Set([
  "inherit_decl", "import_decl", "preproc_include",
]);

/**
 * Pre-warm the ModuleResolver cache by resolving all inherit/import/include
 * declarations. Returns a map from resolution key to resolved URI for
 * extractDependencies.
 *
 * `nodes` is any list that holds the tree's dependency nodes; an upsert passes
 * the one it builds the table from, so the tree is walked once.
 */
export async function warmResolverCache(
  ctx: DependencyContext,
  nodes: TypedNode[],
  uri: string,
): Promise<Map<string, string | null>> {
  const fromPath = uriToPathUtil(uri);
  const promises: WarmPromise[] = [];
  for (const { node, type } of nodes) {
    if (DEPENDENCY_NODE_TYPES.has(type)) collectWarmPromises(node, ctx, fromPath, promises);
  }

  // Bounded by function execution scope (evict-eligible on GC after return).
  const resolved = new Map<string, string | null>();
  const results = await Promise.all(promises.map(p => p.promise));
  for (let i = 0; i < promises.length; i++) {
    const uri = results[i]?.uri ?? null;
    resolved.set(promises[i].key, uri);
  }
  return resolved;
}

/**
 * The files a tree includes, as resolved URIs.
 *
 * The text says where the directives can be and the tree whether they are.
 * Walking the whole tree for them took 30 ms on a large file, and indexing the
 * file walks it once more.
 */
export async function resolveTreeIncludes(
  ctx: DependencyContext,
  tree: Tree,
  content: string,
  uri: string,
): Promise<Set<string>> {
  const nodes = [...content.matchAll(/#\s*include\b/g)].flatMap(({ index }): TypedNode[] => {
    let node = tree.rootNode.descendantForIndex(index);
    // Bounded by the depth of the tree.
    while (node && node.type !== "preproc_include") node = node.parent;
    return node ? [{ node, type: node.type }] : [];
  });
  const targets = [...(await warmResolverCache(ctx, nodes, uri)).values()];
  return new Set(targets.filter((target): target is string => target !== null && target !== uri));
}

/** The files a tree names, as resolved URIs. */
export interface TreeDependencies {
  /** Every inherited, imported and included file. */
  all: Set<string>;
  /** The included ones. */
  includes: Set<string>;
}

/**
 * The files a tree depends on, resolved from the syntax alone.
 *
 * Lets a caller order a set of files before any of them has a symbol table.
 * Leaves the resolver cache warm, so the build that follows resolves the same
 * names synchronously.
 */
export async function resolveTreeDependencies(
  ctx: DependencyContext,
  tree: Tree,
  uri: string,
): Promise<TreeDependencies> {
  const nodes = typedDescendants(tree.rootNode, DEPENDENCY_NODE_TYPES);
  const resolved = await warmResolverCache(ctx, nodes, uri);
  const all = new Set<string>();
  const includes = new Set<string>();
  for (const [key, target] of resolved) {
    if (!target || target === uri) continue;
    // A bare name is an import first and an inherit only when that fails,
    // as in extractDependencies.
    const bareInherit = /^inh:(.*):false$/.exec(key);
    if (bareInherit && resolved.get(`imp:${bareInherit[1]}`)) continue;
    all.add(target);
    if (key.startsWith("inc:")) includes.add(target);
  }
  const directoryModule = await ctx.resolver.findDirectoryModulePmod(uri);
  if (directoryModule && directoryModule !== uri) all.add(directoryModule);
  return { all, includes };
}

/** The resolved `#include` targets in a map from warmResolverCache. */
export function includedUris(warmCache: Map<string, string | null>): string[] {
  return [...warmCache].flatMap(([key, uri]) => key.startsWith("inc:") && uri !== null ? [normalizeUri(uri)] : []);
}

/**
 * Extract forward dependencies (inherit/import targets) from a symbol table.
 * Uses the pre-warmed cache from warmResolverCache to avoid double resolution.
 */
export async function extractDependencies(
  ctx: DependencyContext,
  table: SymbolTable,
  currentUri: string,
  warmCache: Map<string, string | null>,
): Promise<Set<string>> {
  const deps = new Set<string>();

  // Collect all inherit/import/include declarations and resolve them in parallel.
  const resolutions = table.declarations
    .filter(decl => decl.kind === "inherit" || decl.kind === "import" || decl.kind === "include")
    .map(async (decl): Promise<string | null> => {
      if (decl.kind === "include") {
        const isSystem = decl.name.startsWith('<');
        const cached = warmCache.get(`inc:${decl.name}:${isSystem}`);
        if (cached !== undefined) return cached;
        return ctx.resolveInclude(decl.name, isSystem, currentUri);
      }

      const isStringLit = decl.name.startsWith('"') && decl.name.endsWith('"');

      if (isStringLit) {
        const cached = warmCache.get(`inh:${decl.name}:true`);
        if (cached !== undefined) return cached;
        return ctx.resolveInherit(decl.name, true, currentUri);
      }

      const cachedImp = warmCache.get(`imp:${decl.name}`);
      const cachedInh = warmCache.get(`inh:${decl.name}:false`);
      if (cachedImp !== undefined || cachedInh !== undefined) {
        return cachedImp ?? cachedInh ?? null;
      }
      return (await ctx.resolveImport(decl.name, currentUri))
        ?? await ctx.resolveInherit(decl.name, false, currentUri);
    });

  const results = await Promise.all(resolutions);
  for (const targetUri of results) {
    if (targetUri && targetUri !== currentUri) {
      deps.add(targetUri);
    }
  }

  // Implicit dependency: files inside a Foo.pmod/ directory inherit from
  // Foo.pmod/module.pmod. This is Pike's directory module convention —
  // symbols in module.pmod are automatically visible to siblings.
  const directoryModule = await ctx.resolver.findDirectoryModulePmod(currentUri);
  if (directoryModule && directoryModule !== currentUri) {
    deps.add(directoryModule);
  }

  return deps;
}

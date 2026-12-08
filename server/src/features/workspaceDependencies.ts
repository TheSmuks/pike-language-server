/**
 * Dependency extraction functions for WorkspaceIndex.
 *
 * Extracted from workspaceIndex.ts to keep file sizes manageable.
 * These functions operate on a dependency context provided by WorkspaceIndex.
 */

import { type ModuleResolver } from "./moduleResolver";
import type { SymbolTable } from "./symbolTable";
import { uriToPath as uriToPathUtil } from "../util/uri";
import { Query, type Language, type Node, type Tree } from "web-tree-sitter";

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
  const name = node.childForFieldName('path')?.text;
  if (name === undefined) return;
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

/**
 * The nodes that name another file. A native Query finds them in one call;
 * the recursive `node.child(i)` walk it replaces paid a WASM round trip per
 * node and was ~1 s of every first references query on Roxen.
 */
let cachedDependencyQuery: { language: Language; query: Query } | null = null;
function dependencyQuery(language: Language): Query {
  if (cachedDependencyQuery?.language !== language) {
    cachedDependencyQuery = {
      language,
      query: new Query(language, "[(inherit_decl) (import_decl) (preproc_include)] @dependency"),
    };
  }
  return cachedDependencyQuery.query;
}

/**
 * Pre-warm the ModuleResolver cache by resolving all inherit/import/include
 * declarations. Returns a map from resolution key to resolved URI for
 * extractDependencies.
 */
export async function warmResolverCache(
  ctx: DependencyContext,
  tree: Tree,
  uri: string,
): Promise<Map<string, string | null>> {
  const fromPath = uriToPathUtil(uri);
  const promises: WarmPromise[] = [];
  for (const { node } of dependencyQuery(tree.language).captures(tree.rootNode)) {
    collectWarmPromises(node, ctx, fromPath, promises);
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

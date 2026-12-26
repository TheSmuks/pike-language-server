/**
 * Internal helpers for WorkspaceIndex.
 *
 * Extracted from workspaceIndex.ts to keep file sizes manageable.
 * These methods are tightly coupled to WorkspaceIndex and are not intended
 * for external consumption.
 */

import type { Tree } from "web-tree-sitter";
import type { PikeVersionDirective } from "./workspaceTypes";
import type { FileEntry } from "./workspaceTypes";
import { ModificationSource } from "./workspaceTypes";
import { buildSymbolTable, type SymbolTable } from "./symbolTable";
import { buildInputsUnchanged, recordBuildInputs, type BuildInputs } from "./buildInputs";
import type { TypedNode } from "./typedDescendants";
import { hashContent } from "./cacheHash";
import { uriToPath as uriToPathUtil, normalizeUri, pathToUri } from "../util/uri";
import { ModuleResolver, type PikePaths } from "./moduleResolver";
import { ScopedResolverCache } from "./versionResolverCache";
import { mergeRoxenIntoPikePaths } from "./roxenResolution";
import { foldersOf, type WorkspaceRoot } from "../util/workspaceFolders";

// ---------------------------------------------------------------------------
// URI normalization
// ---------------------------------------------------------------------------

/**
 * Normalize a URI for use as an index key.
 *
 * Resolves symlinks via realpath so that the same file always maps to the
 * same key, regardless of how the URI was obtained (VSCode didOpen,
 * ModuleResolver resolution, background indexing, file watcher).
 *
 * This prevents the "two entries for one file" bug where:
 * - ModuleResolver resolves `import CoreModule` -> `/opt/pike/modules/Core.pmod`
 *   (the path reported by Pike, which may contain symlinks)
 * - VSCode opens the same file -> `/opt/pike-8.0.1116/modules/Core.pmod`
 *   (the real path, after resolving symlinks)
 * Without normalization these produce two different URIs, two index entries,
 * and cross-file references between them break silently.
 */
export function normUri(uri: string): string {
  return normalizeUri(uri);
}

// ---------------------------------------------------------------------------
// Sync resolution adapter for symbol table building
// ---------------------------------------------------------------------------

/**
 * Interface required by buildSymbolTable for cross-file resolution during parsing.
 * Provided by WorkspaceIndex via createSyncIndexAdapter.
 */
export interface SyncIndexAdapter {
  getSymbolTable(uri: string): import("./symbolTable").SymbolTable | null;
  resolveImport(mod: string, from: string): string | null;
  resolveInherit(path: string, isString: boolean, from: string): string | null;
  resolveInclude(path: string, isSystem: boolean, from: string): string | null;
}

/**
 * Create a sync index adapter for use during symbol table building.
 *
 * The adapter bridges WorkspaceIndex's async resolution API and the synchronous
 * symbol table builder. When the resolver cache is warm (post-warmResolverCache),
 * sync methods return correct results; when cold (background indexing), they
 * return null and cross-file resolution happens at query time instead.
 */
export function createSyncIndexAdapter(
  self: {
    getSymbolTable(uri: string): import("./symbolTable").SymbolTable | null;
    resolveImportSync(importPath: string, fromUri: string): string | null;
    resolveInheritSync(pathText: string, isStringLiteral: boolean, fromUri: string): string | null;
    resolveIncludeSync(pathText: string, isSystem: boolean, fromUri: string): string | null;
  },
): SyncIndexAdapter {
  return {
    getSymbolTable(uri: string) { return self.getSymbolTable(uri); },
    resolveImport(mod: string, from: string) { return self.resolveImportSync(mod, from); },
    resolveInherit(path: string, isString: boolean, from: string) { return self.resolveInheritSync(path, isString, from); },
    resolveInclude(path: string, isSystem: boolean, from: string) { return self.resolveIncludeSync(path, isSystem, from); },
  };
}

/** Build a table, recording what the build read from other files. */
export function buildTrackedTable(
  adapter: SyncIndexAdapter,
  tree: Tree,
  uri: string,
  version: number,
  content: string,
  nodes?: TypedNode[],
): { symbolTable: SymbolTable; buildInputs: BuildInputs } {
  const { index, inputs } = recordBuildInputs(adapter);
  const symbolTable = buildSymbolTable(tree, uri, version, { index, nodes }, content);
  return { symbolTable, buildInputs: inputs };
}

/**
 * The table `entry` already holds, when a rebuild from this text would produce
 * the same one; null when it has to be built. A stale mark alone does not force
 * a build: it says a dependency moved, the recorded inputs say whether it
 * mattered.
 */
export function reuseTrackedTable(
  entry: FileEntry | undefined,
  adapter: SyncIndexAdapter,
  version: number,
  contentHash: string,
): { symbolTable: SymbolTable; buildInputs: BuildInputs } | null {
  if (!entry?.symbolTable || !entry.buildInputs) return null;
  if (entry.contentHash !== contentHash) return null;
  if (!buildInputsUnchanged(entry.buildInputs, adapter)) return null;
  entry.symbolTable.version = version;
  return { symbolTable: entry.symbolTable, buildInputs: entry.buildInputs };
}

/** True when a rebuild from the same text would give the table `entry` holds. */
export function isEntryUpToDate(entry: FileEntry | undefined, adapter: SyncIndexAdapter): boolean {
  if (!entry?.symbolTable || entry.stale) return false;
  return buildInputsUnchanged(entry.buildInputs, adapter);
}

// ---------------------------------------------------------------------------
// Dependency graph helpers
// ---------------------------------------------------------------------------

/**
 * Register forward dependencies as reverse (dependents) edges.
 * Called whenever new forward deps are computed so cross-file queries
 * can efficiently find all files that depend on a given file.
 */
export function registerReverseDeps(
  dependents: Map<string, Set<string>>,
  uri: string,
  dependencies: Set<string>,
  normFn: (uri: string) => string,
): void {
  for (const depUri of dependencies) {
    const normalizedDepUri = normFn(depUri);
    let depSet = dependents.get(normalizedDepUri);
    if (!depSet) { depSet = new Set(); dependents.set(normalizedDepUri, depSet); }
    depSet.add(uri);
  }
}

/**
 * Remove a file's entries from the reverse-dependency graph.
 * Called before replacing or removing a file entry to keep the graph consistent.
 */
export function removeDependencies(
  dependents: Map<string, Set<string>>,
  entry: FileEntry,
  normFn: (uri: string) => string,
): void {
  for (const depUri of entry.dependencies) {
    const normalizedDepUri = normFn(depUri);
    const depSet = dependents.get(normalizedDepUri);
    if (depSet) {
      depSet.delete(entry.uri);
      if (depSet.size === 0) dependents.delete(normalizedDepUri);
    }
  }
}

// ---------------------------------------------------------------------------
// Pike version parsing
// ---------------------------------------------------------------------------

/**
 * Parse #pike version directive from file content.
 * Format: #pike <major>[.<minor>]
 *
 * Special case: `#pike __REAL_VERSION__` resolves to the Pike home version.
 */
export function parsePikeVersion(
  tree: Tree,
  content: string,
  pikeHome: string,
): PikeVersionDirective | null {
  const root = tree.rootNode;
  if (!root) return null;

  if (content.match(/#pike\s+__REAL_VERSION__/)) {
    const homeVersion = pikeHome.match(/(?<!\d)(\d+)\.(\d+)/);
    if (homeVersion) {
      return { major: parseInt(homeVersion[1], 10), minor: parseInt(homeVersion[2], 10) };
    }
  }

  const match = content.match(/#pike\s+(\d+)(?:\.(\d+))?/);
  if (!match) return null;
  return { major: parseInt(match[1], 10), minor: match[2] ? parseInt(match[2], 10) : 0 };
}

// ---------------------------------------------------------------------------
// Content hashing
// ---------------------------------------------------------------------------

/** Content hash for cache validity -- delegates to shared DJB2. */
export function hashContentFile(content: string): string {
  return hashContent(content);
}

// ---------------------------------------------------------------------------
// FileEntry construction (pure builders)
// ---------------------------------------------------------------------------

/**
 * Build a fully-resolved file entry (didOpen / didChange path).
 * Dependencies are already computed; the entry is query-ready.
 */
export function buildFullFileEntry(
  uri: string,
  version: number,
  symbolTable: SymbolTable,
  pikeVersion: PikeVersionDirective | null,
  dependencies: Set<string>,
  modSource: ModificationSource,
  contentHash: string,
  buildInputs: BuildInputs,
): FileEntry {
  return {
    uri, version, symbolTable, pikeVersion, dependencies, buildInputs,
    lastModSource: modSource, contentHash, stale: false,
    depsResolved: true, lifecycle: "full",
  };
}

/**
 * Build a background-indexed entry.
 *
 * Skips dependency resolution for speed; depsResolved is left unset so
 * ensureDependenciesResolved upgrades the entry lazily on first cross-file query.
 */
export function buildBackgroundFileEntry(
  uri: string,
  version: number,
  symbolTable: SymbolTable,
  pikeVersion: PikeVersionDirective | null,
  contentHash: string,
  buildInputs: BuildInputs,
): FileEntry {
  return {
    uri, version, symbolTable, pikeVersion, buildInputs,
    dependencies: new Set(),
    lastModSource: ModificationSource.BackgroundIndex,
    contentHash, stale: false, lifecycle: "full",
  };
}

/**
 * Build a cache-restored entry.
 *
 * Deserialization must be fast, so no dependency resolution or version parse;
 * both are resolved lazily. pikeVersion is unknown until the file is parsed.
 */
export function buildCachedFileEntry(
  uri: string,
  version: number,
  symbolTable: SymbolTable,
  contentHash: string,
): FileEntry {
  return {
    uri, version, symbolTable, pikeVersion: null,
    dependencies: new Set(),
    lastModSource: ModificationSource.DidOpen,
    contentHash, stale: false, lifecycle: "full",
  };
}

// ---------------------------------------------------------------------------
// URI conversion (delegated)
// ---------------------------------------------------------------------------

/** Convert a file URI to a filesystem path. */
export function uriToPath(uri: string): string {
  return uriToPathUtil(uri);
}

// ---------------------------------------------------------------------------
// Resolver assembly
// ---------------------------------------------------------------------------

/**
 * Fold a detected Roxen installation into the Pike search paths and build the
 * resolvers over the result.
 *
 * Extracted from WorkspaceIndex's constructor to keep that file under the
 * 500-line limit. Roxen's directories are ordinary search paths, so merging
 * them here means every resolver downstream — including the version-scoped
 * ones — sees them without knowing Roxen exists. The `roxen-module://` scheme
 * is the one thing that cannot be expressed as a path, so the module
 * directories are handed to the resolvers explicitly.
 */
export function buildResolvers(
  workspaceRoot: WorkspaceRoot,
  configured: PikePaths | undefined,
  roxenPaths: import("./roxenDetection").RoxenPaths | null,
): { pikePaths: PikePaths; resolver: ModuleResolver; scopedResolvers: ScopedResolverCache } {
  const folders = foldersOf(workspaceRoot);
  // With no detection at all, the workspace's folders are the only search paths — a
  // single-file editing session still resolves its own siblings.
  const basePaths: PikePaths = configured ?? {
    pikeHome: "",
    modulePaths: [...folders],
    includePaths: [...folders],
    programPaths: [...folders],
    ldLibraryPath: "",
  };
  const pikePaths = roxenPaths ? mergeRoxenIntoPikePaths(basePaths, roxenPaths) : basePaths;
  const roxenModuleDirs = roxenPaths?.moduleDirs;

  const resolver = new ModuleResolver({
    workspaceRoot: folders.map(pathToUri),
    pikePaths,
    pikeVersion: null,
    ...(roxenModuleDirs ? { roxenModuleDirs } : {}),
  });

  return {
    pikePaths,
    resolver,
    scopedResolvers: new ScopedResolverCache(resolver, workspaceRoot, pikePaths, roxenModuleDirs),
  };
}

/**
 * Detect the search paths a new index should use.
 *
 * Roxen detection is skipped entirely when the mode is `off`, so turning the
 * feature off costs nothing — not a filesystem scan, not a stat.
 */
export async function detectIndexPaths(
  workspaceRoot: WorkspaceRoot,
  pikeBinaryPath: string | undefined,
  overrides: import("./moduleResolver").PikePathOverrides | undefined,
  roxen: { mode: import("./roxenActivation").RoxenMode; explicitPath?: string } | undefined,
): Promise<{ pikePaths: PikePaths; roxenPaths: import("./roxenDetection").RoxenPaths | null }> {
  const { detectPikePaths } = await import("./moduleResolver");
  const { getRoxenPaths } = await import("./roxenDetection");

  const pikePaths = await detectPikePaths(workspaceRoot, pikeBinaryPath, overrides);
  if (!roxen || roxen.mode === "off") return { pikePaths, roxenPaths: null };

  const detection = await getRoxenPaths(
    workspaceRoot,
    roxen.explicitPath ? { explicitPath: roxen.explicitPath } : undefined,
  );
  return { pikePaths, roxenPaths: detection.paths };
}

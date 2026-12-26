/**
 * WorkspaceIndex: in-memory per-file symbol table index with cross-file links.
 * See architecture decision 0010 for design rationale.
 */

import { memoize } from "../util/memoize";
import { FilesOnDisk } from "./filesOnDisk";
import type { ModuleResolver, PikePaths, PikePathOverrides, ResolveResult } from "./moduleResolver";
import { rewireDependents as rewireDependentsFn } from "./dependentsInvalidator";
import type { SymbolTable, Declaration, Reference } from "./symbolTable";
import { listSymbolTableNodes } from "./symbolTableNodes";
import type { CancellationToken } from "vscode-jsonrpc";
import type { Tree } from "web-tree-sitter";
import { withBorrowedTree } from "../parser";
import { forgetRealUris, uriToPath } from "../util/uri";
import { type ResolutionContext } from "./workspaceResolution";
import type { OpenDocuments } from "./accessResolver";
import { resolveCrossFileDefinition as resolveCrossFileDefinitionFn } from "./crossFileDefinition";
import { getCrossFileReferences as getCrossFileReferencesFn } from "./crossFileReferences";
import { warmResolverCache, includedUris, extractDependencies, resolveTreeDependencies, resolveTreeIncludes, type DependencyContext, type TreeDependencies } from "./workspaceDependencies";
import { IncludePreparation } from "./includePreparation";
import { startSpan, stopSpan, bump, measureAsync } from "./profiler";
import { hashContent } from "./cacheHash";
import {
  normUri, createSyncIndexAdapter, registerReverseDeps, removeDependencies,
  parsePikeVersion, buildFullFileEntry, buildBackgroundFileEntry,
  buildCachedFileEntry, buildResolvers, buildTrackedTable, reuseTrackedTable, isEntryUpToDate, detectIndexPaths, type SyncIndexAdapter,
} from "./workspaceIndexImpl";
import type { ScopedResolverCache } from "./versionResolverCache";
import type { RoxenMode } from "./roxenActivation";
import type { RoxenPaths } from "./roxenDetection";
import {
  invalidateWithDependentsImpl, invalidateChangedDependentsImpl, demoteNonEssentialEntriesImpl,
  restoreDependenciesImpl, restoreStubImpl, hydrateStubImpl, rehydrateEntryImpl,
  ensureDependenciesResolvedImpl, buildDependencyForwardEdges, indexOnDemand,
  DemotionHold,
} from "./workspaceLifecycle";
import { ModificationSource, type FileEntry, type WorkspaceIndexOptions,
  type OnDemandIndexFn, type OutlineFn, type PikeVersionDirective, type DependencyMap } from "./workspaceTypes";

// ---------------------------------------------------------------------------
// WorkspaceIndex
// ---------------------------------------------------------------------------

export class WorkspaceIndex {
  private readonly files = new Map<string, FileEntry>();
  private readonly dependents = new Map<string, Set<string>>();
  private readonly moduleMap = new Map<string, string>();
  private generation = 0;
  /** Cache of version-scoped ModuleResolvers, keyed by #pike version. */
  private readonly scopedResolvers: ScopedResolverCache;

  readonly resolver: ModuleResolver;
  readonly workspaceRoot: WorkspaceIndexOptions["workspaceRoot"];
  /** The folders as the index cache is named after them: see `cachedFolders`. */
  cacheRoot: WorkspaceIndexOptions["workspaceRoot"];
  readonly pikePaths: PikePaths;
  /** The detected Roxen installation, or null. Read by activation and hover. */
  readonly roxenPaths: RoxenPaths | null;
  /** Resident outline-symbol index for cheap workspace/symbol (set at startup). */
  symbolIndex: import("./symbolIndex").SymbolIndex | null = null;
  /** Files that no scan indexes (setting `indexing.ignoreGlobs`). */
  ignoreGlobs: string[] = [];
  private onDemandIndex: OnDemandIndexFn | null = null;
  private outline: OutlineFn | null = null;
  /** The documents open in the editor, whose text counts instead of the file's. */
  documents: OpenDocuments = { get: () => undefined };
  /** True after a global scan has completed (full mode or on-demand prep). */
  private globalPrepDone = false;
  readonly filesOnDisk = new FilesOnDisk();
  /** Taken by queries that sweep the index; demotion waits while held (#205). */
  readonly demotionHold = new DemotionHold();
  private readonly includes = new IncludePreparation((uri) => this.getOrIndexSymbolTable(uri));

  constructor(options: WorkspaceIndexOptions) {
    this.workspaceRoot = options.workspaceRoot;
    this.cacheRoot = options.workspaceRoot;
    this.roxenPaths = options.roxenPaths ?? null;
    const built = buildResolvers(this.workspaceRoot, options.pikePaths, this.roxenPaths);
    this.pikePaths = built.pikePaths;
    this.resolver = built.resolver;
    this.scopedResolvers = built.scopedResolvers;
  }

  setOnDemandIndexFn(fn: OnDemandIndexFn, outline: OutlineFn | null = null): void {
    this.onDemandIndex = fn;
    this.outline = outline;
  }

  /** Build an index, detecting Pike and (unless Roxen mode is `off`) Roxen. */
  static async create(
    workspaceRoot: WorkspaceIndexOptions["workspaceRoot"],
    pikeBinaryPath?: string,
    overrides?: PikePathOverrides,
    roxen?: { mode: RoxenMode; explicitPath?: string },
  ): Promise<WorkspaceIndex> {
    const paths = await detectIndexPaths(workspaceRoot, pikeBinaryPath, overrides, roxen);
    return new WorkspaceIndex({ workspaceRoot, ...paths });
  }

  // -- Context helpers for delegating to sub-modules --

  /** For one request: a path it asked for once leads to the same file until its end. */
  resolutionCtx(): ResolutionContext {
    return {
      files: this.files, getGeneration: () => this.generation, getDependents: (u) => this.getDependents(u),
      resolveInherit: memoize((p: string, s: boolean, f: string) => this.resolveInherit(p, s, f)),
      resolveInclude: memoize((p: string, s: boolean, f: string) => this.resolveInclude(p, s, f)),
      onDemandIndex: this.onDemandIndex, outline: this.outline,
      resolver: this.resolver, roxenHome: this.roxenPaths?.roxenHome ?? null,
    };
  }

  private depCtx(): DependencyContext {
    return {
      resolver: this.resolver,
      resolveImport: (p, f) => this.resolveImport(p, f),
      resolveInherit: (p, s, f) => this.resolveInherit(p, s, f),
      resolveInclude: (p, s, f) => this.resolveInclude(p, s, f),
    };
  }

  // ---------------------------------------------------------------------------
  // Index CRUD
  // ---------------------------------------------------------------------------

  /**
   * Add or update a file in the index. Full resolution: symbol table + dependencies.
   * Used for user-initiated operations (didOpen, didChange).
   */
  async upsertFile(
    uri: string, version: number, callerTree: Tree, content: string, modSource: ModificationSource,
  ): Promise<FileEntry> {
    // `callerTree` belongs to the parser's LRU cache, which frees it as soon as
    // this URI is re-parsed or the cache evicts — and the tree is read again
    // after warmResolverCache is awaited below.
    return measureAsync("upsertFile", () => withBorrowedTree(callerTree, async (tree) => {
      const normalizedUri = normUri(uri);
      const existing = this.files.get(normalizedUri);
      if (existing) removeDependencies(this.dependents, existing, normUri);

      // Pre-warm the ModuleResolver cache so buildSymbolTable can do sync cross-file wiring
      bump("depResolutionCalls");
      const nodes = listSymbolTableNodes(tree);
      const warmCacheResult = await measureAsync("warmResolverCache", () =>
        warmResolverCache(this.depCtx(), nodes, normalizedUri));

      await this.includes.prepare(normalizedUri, includedUris(warmCacheResult));
      const contentHash = hashContent(content);
      const adapter = createSyncIndexAdapter(this);
      // Read again after the await: a concurrent upsert may have stored a table.
      const { symbolTable, buildInputs } =
        reuseTrackedTable(this.files.get(normalizedUri), adapter, version, contentHash)
        ?? buildTrackedTable(adapter, tree, normalizedUri, version, content, nodes);
      const pikeVersion = parsePikeVersion(tree, content, this.pikePaths.pikeHome);
      const dependencies = await measureAsync("extractDependencies", () =>
        extractDependencies(this.depCtx(), symbolTable, normalizedUri, warmCacheResult),
      );

      const entry = buildFullFileEntry(normalizedUri, version, symbolTable, pikeVersion, dependencies, modSource, contentHash, buildInputs);

      this.files.set(normalizedUri, entry);
      this.generation++;
      registerReverseDeps(this.dependents, normalizedUri, dependencies, normUri);

      bump("indexWrites");
      bump("indexWritesFull");
      return entry;
    }));
  }

  /**
   * Fast-path insertion for background indexing.
   *
   * Builds the symbol table synchronously but skips async dependency resolution
   * (warmResolverCache + extractDependencies). Dependencies are resolved lazily
   * when the file is opened or queried. This makes bulk indexing ~10x faster
   * because the per-file async fs operations are eliminated.
   */
  upsertBackgroundFile(
    uri: string, version: number, tree: Tree, content: string,
  ): FileEntry {
    startSpan("upsertBackgroundFile");
    const normalizedUri = normUri(uri);
    const existing = this.files.get(normalizedUri);
    if (existing) removeDependencies(this.dependents, existing, normUri);

    // No cross-file wiring: the resolver cache is cold, so sync resolution
    // returns null. Local declarations and references are complete, and
    // cross-file resolution happens at query time.
    const { symbolTable, buildInputs } =
      buildTrackedTable(createSyncIndexAdapter(this), tree, normalizedUri, version, content);
    const pikeVersion = parsePikeVersion(tree, content, this.pikePaths.pikeHome);
    const contentHash = hashContent(content);

    const entry = buildBackgroundFileEntry(normalizedUri, version, symbolTable, pikeVersion, contentHash, buildInputs);

    this.files.set(normalizedUri, entry);
    this.generation++;
    // No registerReverseDeps -- dependencies are empty. Resolved lazily on demand.

    bump("indexWrites");
    bump("indexWritesBackground");
    stopSpan("upsertBackgroundFile");
    return entry;
  }

  /**
   * Populate a file's dependency links, which background-indexed and
   * cache-restored files skip for speed. Returns true if they were resolved
   * now, false if they already were or the file doesn't exist.
   */
  async ensureDependenciesResolved(uri: string): Promise<boolean> {
    bump("lazyDepResolutionCalls");
    return ensureDependenciesResolvedImpl(this.files, this.dependents, normUri(uri), this.depCtx(), normUri);
  }

  /**
   * Insert a file entry from persistent cache.
   *
   * Like upsertBackgroundFile, this skips dependency resolution -- cache
   * restoration should be fast (just deserialize + insert). Dependencies
   * are resolved lazily when cross-file queries need them.
   */
  upsertCachedFile(
    uri: string, version: number, symbolTable: SymbolTable, contentHash: string,
  ): FileEntry {
    startSpan("upsertCachedFile");
    const normalizedUri = normUri(uri);
    const entry = buildCachedFileEntry(normalizedUri, version, symbolTable, contentHash);

    this.files.set(normalizedUri, entry);
    this.generation++;
    // No registerReverseDeps -- dependencies are empty. Resolved lazily on demand.

    bump("indexWrites");
    bump("indexWritesCached");
    stopSpan("upsertCachedFile");
    return entry;
  }

  /**
   * Remove a file from the index. Who depends on it stays known: those files
   * still name it, and have to be found when it returns or changes (#248).
   */
  removeFile(uri: string): void {
    const normalizedUri = normUri(uri);
    const entry = this.files.get(normalizedUri);
    if (!entry) return;
    removeDependencies(this.dependents, entry, normUri);
    this.files.delete(normalizedUri);
    this.generation++;
  }

  /**
   * Restore forward dependencies for a cache-restored file.
   *
   * Reconstructs the reverse-dependency graph from serialized forward deps
   * without requiring async resolution. Called after upsertCachedFile to
   * enable M3 pruned invalidation from the first request.
   */
  restoreDependencies(uri: string, dependencies: Set<string>): void {
    restoreDependenciesImpl(this.files, this.dependents, normUri(uri), dependencies, normUri);
  }

  /** Restore a cached file as a stub (dependency edges only, no symbol table). */
  restoreStub(uri: string, version: number, contentHash: string, dependencies: string[]): void {
    restoreStubImpl(this.files, this.dependents, normUri(uri), version, contentHash, dependencies, normUri);
  }

  /** Install a symbol table onto a stub/demoted entry, promoting it to "full". */
  hydrateStub(uri: string, table: SymbolTable): boolean {
    return hydrateStubImpl(this.files, normUri(uri), table);
  }

  getFile(uri: string): FileEntry | undefined {
    return this.files.get(normUri(uri));
  }

  getSymbolTable(uri: string): SymbolTable | null {
    const entry = this.files.get(normUri(uri));
    if (!entry) return null;
    if (entry.stale) return null;
    return entry.symbolTable;
  }

  /** Get symbol table, triggering on-demand indexing if not yet available. Null for a folder: no text to read. */
  async getOrIndexSymbolTable(uri: string): Promise<SymbolTable | null> {
    const normalizedUri = normUri(uri);
    const existing = this.getSymbolTable(normalizedUri);
    if (existing) return existing;
    if (!this.onDemandIndex || uri.endsWith("/")) return null;
    const indexed = await indexOnDemand(this.onDemandIndex, normalizedUri, "workspaceIndex");
    if (indexed?.symbolTable && !indexed.stale) return indexed.symbolTable;
    return null;
  }

  getDependents(uri: string): Set<string> {
    // A copy: re-indexing clears the internal Set, so a caller holding it across
    // an await (or iterating while invalidating) would see it empty out.
    return new Set(this.dependents.get(normUri(uri)));
  }

  /**
   * Snapshot of the dependency graph; `generation` lets callers detect a stale
   * one. The maps are live references — callers must not mutate them.
   */
  getDependencyMap(): DependencyMap {
    return {
      forwardEdges: buildDependencyForwardEdges(this.files),
      reverseEdges: this.dependents,
      generation: this.generation,
    };
  }

  /**
   * Demote an entry under memory pressure: drop the symbol table, keep identity
   * and dependency edges for rehydration. Returns false if absent, already
   * demoted/stub, or a query holds demotion.
   */
  demoteEntry(uri: string): boolean {
    if (this.demotionHold.isHeld()) return false;
    const normalizedUri = normUri(uri);
    const entry = this.files.get(normalizedUri);
    if (!entry) return false;
    if (entry.lifecycle === "demoted" || entry.lifecycle === "stub") return false;
    entry.symbolTable = null;
    entry.lifecycle = "demoted";
    return true;
  }

  /** Get the lifecycle state of an entry, or null if not indexed. */
  getEntryLifecycle(uri: string): string | null {
    const entry = this.files.get(normUri(uri));
    return entry?.lifecycle ?? null;
  }

  /**
   * Demote non-essential entries under memory pressure.
   *
   * Essential entries (open files and their dependency closure) keep their
   * symbol tables. All other "full" entries have their symbol tables dropped
   * but retain identity and dependency edges for rehydration.
   *
   * Demotion stops after maxToDemote entries — the bound prevents a single
   * pressure event from dropping the entire index.
   *
   * Returns the demoted URIs in iteration order; none while a query holds demotion.
   */
  demoteNonEssentialEntries(
    openUris: Set<string>,
    closureUris: Set<string>,
    maxToDemote: number,
  ): string[] {
    if (this.demotionHold.isHeld()) return [];
    // Build the essential set (normalized) from open + closure.
    const essential = new Set<string>();
    for (const uri of openUris) essential.add(normUri(uri));
    for (const uri of closureUris) essential.add(normUri(uri));
    return demoteNonEssentialEntriesImpl(this.files, essential, maxToDemote);
  }

  /** Re-index a demoted entry; see rehydrateEntryImpl for the result. */
  async rehydrateEntry(uri: string): Promise<boolean> {
    return rehydrateEntryImpl(this.files, normUri(uri), this.onDemandIndex);
  }

  /** True if the workspace has been fully scanned at least once. */
  isGlobalPrepDone(): boolean { return this.globalPrepDone; }

  /** Mark the workspace as fully scanned. Called after global prep completes. */
  markGlobalPrepDone(): void { this.globalPrepDone = true; }

  /**
   * Make the next global query scan again: a file changed on disk, so the
   * index may lack one.
   */
  invalidateGlobalPrep(): void { this.globalPrepDone = false; this.filesOnDisk.forget(); }

  getAllUris(): string[] { return [...this.files.keys()]; }

  getAllEntries(): FileEntry[] { return [...this.files.values()]; }

  get size(): number { return this.files.size; }

  /** Current generation counter -- incremented on every mutation. */
  get currentGeneration(): number { return this.generation; }

  invalidate(uri: string): void {
    const entry = this.files.get(normUri(uri));
    if (entry) { entry.symbolTable = null; entry.stale = true; }
  }

  /**
   * Invalidate a file and transitively invalidate all its dependents.
   * Stale-marking with lazy rebuild avoids rebuilding entire subtrees on every keystroke.
   */
  invalidateWithDependents(uri: string): string[] {
    return invalidateWithDependentsImpl(this.files, this.dependents, normUri(uri));
  }

  isStale(uri: string): boolean { return this.files.get(normUri(uri))?.stale ?? false; }

  rewireDependents(uri: string): string[] {
    return rewireDependentsFn(this, normUri(uri));
  }

  /**
   * Invalidate only the dependents whose table would differ if rebuilt now.
   * Call after `uri` has its new table. Returns the URIs invalidated.
   */
  invalidateChangedDependents(uri: string): string[] {
    const adapter = createSyncIndexAdapter(this);
    return invalidateChangedDependentsImpl(this.files, this.dependents, normUri(uri), (entry) => isEntryUpToDate(entry, adapter));
  }

  isUpToDate(uri: string): boolean { return isEntryUpToDate(this.files.get(normUri(uri)), createSyncIndexAdapter(this)); }

  /** The files a tree names in inherit/import/include, or includes; resolver cache warmed. */
  resolveTreeDependencies(tree: Tree, uri: string): Promise<TreeDependencies> { return resolveTreeDependencies(this.depCtx(), tree, normUri(uri)); }
  resolveTreeIncludes(tree: Tree, content: string, uri: string): Promise<Set<string>> { return resolveTreeIncludes(this.depCtx(), tree, content, normUri(uri)); }

  hasFile(uri: string): boolean { return this.files.has(uri); }
  clear(): void {
    this.files.clear();
    this.dependents.clear();
    this.moduleMap.clear();
    this.invalidateGlobalPrep();
    this.generation++;
    this.forgetResolvedNames();
  }

  /** Look names up on disk again: a file has appeared or is gone. */
  forgetResolvedNames(): void {
    this.scopedResolvers.clear();
    this.resolver.clearCache();
    forgetRealUris();
  }

  // ---------------------------------------------------------------------------
  // Module resolution
  // ---------------------------------------------------------------------------

  /** Path of the version-scoped resolver for a file (respects its #pike directive). */
  private fromPath(fromUri: string): string {
    return uriToPath(normUri(fromUri));
  }

  async resolveModule(modulePath: string, fromUri: string): Promise<string | null> {
    return (await this.resolveModuleWithSource(modulePath, fromUri))?.uri ?? null;
  }

  /** Like resolveModule, but keeps where the resolution came from (system vs workspace). */
  async resolveModuleWithSource(modulePath: string, fromUri: string): Promise<ResolveResult | null> {
    const resolver = this.scopedResolver(this.files.get(normUri(fromUri)));
    return resolver.resolveModule(modulePath, this.fromPath(fromUri));
  }

  async resolveInherit(pathText: string, isStringLiteral: boolean, fromUri: string): Promise<string | null> {
    return (await this.resolver.resolveInherit(pathText, isStringLiteral, this.fromPath(fromUri)))?.uri ?? null;
  }

  async resolveImport(importPath: string, fromUri: string): Promise<string | null> {
    return (await this.resolver.resolveImport(importPath, this.fromPath(fromUri)))?.uri ?? null;
  }

  async resolveInclude(pathText: string, isSystem: boolean, fromUri: string): Promise<string | null> {
    return (await this.resolver.resolveInclude(pathText, isSystem, this.fromPath(fromUri)))?.uri ?? null;
  }

  // Sync resolution (cache-only, for symbolTable.ts compatibility).
  resolveInheritSync(pathText: string, isStringLiteral: boolean, fromUri: string): string | null {
    return this.resolver.getCachedInherit(pathText, isStringLiteral, this.fromPath(fromUri))?.uri ?? null;
  }

  resolveImportSync(importPath: string, fromUri: string): string | null {
    return this.resolver.getCachedModule(importPath, this.fromPath(fromUri))?.uri ?? null;
  }

  resolveIncludeSync(pathText: string, isSystem: boolean, fromUri: string): string | null {
    return this.resolver.getCachedInclude(pathText, isSystem, this.fromPath(fromUri))?.uri ?? null;
  }

  // Cross-file resolution (delegated to crossFileDefinition.ts).
  /** Resolve a cross-file definition at a position. Returns target URI + declaration, or null. */
  async resolveCrossFileDefinition(uri: string, line: number, character: number): Promise<{
    uri: string; decl: Declaration;
  } | null> {
    // Cross-file queries follow import/inherit edges. Lazy per ADR 0023.
    await this.ensureDependenciesResolved(uri);
    return resolveCrossFileDefinitionFn(this.resolutionCtx(), normUri(uri), line, character);
  }

  /** Get all references to a declaration across the indexed files. */
  getCrossFileReferences(uri: string, line: number, character: number, token?: CancellationToken): Promise<Array<{ uri: string; ref: Reference }>> {
    return getCrossFileReferencesFn(this, normUri(uri), line, character, token);
  }

  /** Create a resolver scoped to the file's #pike version, or the default resolver. */
  private scopedResolver(entry: FileEntry | undefined): ModuleResolver {
    return this.scopedResolvers.get(entry);
  }
}

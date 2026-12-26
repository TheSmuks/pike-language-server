/**
 * ModuleResolver: resolves Pike module paths to file URIs.
 *
 * Implements a simplified version of Pike's master.pike resolution algorithm
 * (decision 0010). Supports:
 * - Module resolution: "Stdio.File" → URI
 * - Inherit resolution: "file.pike", Foo.Bar, .Foo → URI
 * - Import resolution: "Stdio" → URI (module root)
 * - #pike version-aware paths
 *
 * Resolution order matches Pike:
 * 1. Relative to current file (for inherit string paths)
 * 2. Workspace module/program paths
 * 3. System Pike module paths
 *
 * Priority per Pike's prio_from_filename: .pmod (3) > .pike (1)
 * (.so skipped — not parseable by tree-sitter)
 */

import { existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import {
  pathExists,
  isFile,
  findWithExtension,
  findModuleInPath,
  joinedModuleFolders,
  resolveSubModule,
  subModuleNames,
  resolveIncludeUncached,
  resolveRelativeInheritTarget,
  resolveDirectoryModulePmod,
  resolveImportDirectory,
  moduleTreeRoot,
  type IncludeDeps,
} from "./moduleResolverInternal";
import { builtinNames } from "./builtinNames";
import { folderOf, foldersOf, isInside, ownFolderFirst, type WorkspaceRoot } from "../util/workspaceFolders";
import { canonicalUri } from "../util/uri";
import { isRoxenScheme, resolveRoxenInherit } from "./roxenResolution";

// Re-export pike detection utilities for backward compatibility
export { detectPikePaths, getPikePaths } from "./pikeDetection";
export type { PikePaths, PikePathOverrides } from "./pikeDetection";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ResolveResult {
  /** The resolved file URI. */
  uri: string;
  /** How the resolution was performed (for debugging/testing). */
  source: "relative" | "workspace_module" | "workspace_program" | "system_module" | "roxen_module" | "not_found";
}

export interface ModuleResolverOptions {
  /** The URI of the workspace's folder, or of each. */
  workspaceRoot: WorkspaceRoot;
  /** Pike installation paths. */
  pikePaths: import("./pikeDetection").PikePaths;
  /** #pike version directive for the current file, if present. */
  pikeVersion: { major: number; minor: number } | null;
  /**
   * Roxen module directories, when a Roxen installation was detected. Only the
   * `roxen-module://` scheme uses these; Roxen's include/module/program paths
   * arrive already merged into `pikePaths`.
   */
  roxenModuleDirs?: readonly string[];
}

// ---------------------------------------------------------------------------
// ModuleResolver
// ---------------------------------------------------------------------------

/**
 * The index knows a file by its real path. One found through a linked folder
 * would else be another file, with uses of its own (ADR 0068). A module folder
 * keeps the slash it ends in.
 */
const realFolderUri = (uri: string): string => canonicalUri(uri) + (uri.endsWith("/") ? "/" : "");
const inRealFolders = (result: ResolveResult | null): ResolveResult | null => result && { ...result, uri: realFolderUri(result.uri) };

export class ModuleResolver {
  /** The paths of the workspace's folders. */
  readonly workspaceRoot: readonly string[];
  private readonly pikePaths: import("./pikeDetection").PikePaths;
  private readonly pikeVersion: { major: number; minor: number } | null;
  private readonly roxenModuleDirs: readonly string[];
  /** Cache: module path → resolved URI. Bounded to prevent unbounded growth on large workspaces. */
  private readonly cache = new Map<string, ResolveResult | null>();
  private static readonly CACHE_MAX_ENTRIES = 2000;

  constructor(options: ModuleResolverOptions) {
    this.workspaceRoot = foldersOf(options.workspaceRoot).map((uri) => fileURLToPath(uri));
    this.pikePaths = options.pikePaths;
    this.pikeVersion = options.pikeVersion;
    this.roxenModuleDirs = options.roxenModuleDirs ?? [];
  }

  /** Pike include paths (-I), from `pike --show-paths`. */
  get includePaths(): string[] { return this.pikePaths.includePaths; }
  /** The Pike installation's root, the directory above `lib/master.pike`. */
  get pikeHome(): string { return this.pikePaths.pikeHome; }

  clearCache(): void { this.cache.clear(); }

  /**
   * Security boundary check: reject paths outside the workspace and Pike system paths.
   * Prevents path traversal via `inherit "/etc/passwd"` or `inherit "../../../etc/shadow"`.
   * Returns the normalized path if allowed, null if outside boundaries.
   *
   * `baseDir` is the importing file's own directory. A file's siblings and
   * sub-directories are always a legitimate resolution root — Pike resolves
   * relative `inherit`/`import` against the file itself — so they are allowed
   * even when the file lives outside the workspace root. Without this, opening a
   * single file outside the workspace leaves every cross-file `inherit` (and the
   * symbols it brings in) unresolved, degrading the file to "dumb mode". The
   * guard still blocks upward traversal, since `../../etc` does not stay under
   * `baseDir`.
   */
  private normalizeAndCheck(resolvedPath: string, baseDir?: string): string | null {
    const normalized = resolve(resolvedPath);
    const { pikeHome, modulePaths, includePaths, programPaths } = this.pikePaths;
    if (baseDir && isInside(baseDir, normalized)) return normalized;
    if (pikeHome && isInside(pikeHome, normalized)) return normalized;
    // Also allow any declared module/include/program paths
    const allowed = [...this.workspaceRoot, ...modulePaths, ...includePaths, ...programPaths];
    if (allowed.some(folder => isInside(folder, normalized))) return normalized;
    // An absolute path can be written with a link that leads into one of them.
    return folderOf(allowed, normalized) === undefined ? null : normalized;
  }

  /**
   * Synchronous cache-only lookup for a module path.
   * Returns the cached ResolveResult or undefined if not cached.
   * Used by WorkspaceIndex to provide a sync interface to symbolTable.ts.
   */
  getCachedModule(modulePath: string, currentFile: string): ResolveResult | null | undefined {
    return this.cache.get(`mod:${modulePath}:${currentFile}`);
  }

  /**
   * Synchronous cache-only lookup for an inherit path.
   * Returns the cached ResolveResult or undefined if not cached.
   */
  getCachedInherit(pathText: string, isStringLiteral: boolean, currentFile: string): ResolveResult | null | undefined {
    return this.cache.get(`inh:${pathText}:${isStringLiteral}:${currentFile}`);
  }

  /**
   * Synchronous cache-only lookup for an #include path.
   * Returns the cached ResolveResult or undefined if not cached.
   */
  getCachedInclude(pathText: string, isSystem: boolean, currentFile: string): ResolveResult | null | undefined {
    return this.cache.get(`inc:${pathText}:${isSystem}:${currentFile}`);
  }

  /**
   * Resolve a module path like "Stdio.File" or "cross_import_a".
   * Returns null if unresolvable.
   */
  async resolveModule(modulePath: string, currentFile: string): Promise<ResolveResult | null> {
    const cacheKey = `mod:${modulePath}:${currentFile}`;
    const cached = this.cache.get(cacheKey);
    if (cached !== undefined) return cached;

    const result = inRealFolders(await this.doResolveModule(modulePath, currentFile));
    this.cache.set(cacheKey, result);
    this.evictIfNeeded();
    return result;
  }

  /**
   * Resolve an inherit path.
   * - String literal: `inherit "file.pike"` → resolve as file path
   * - Identifier: `inherit Foo` → resolve as module
   * - Dot-path: `inherit Foo.Bar` → resolve module, find class
   * - Relative: `inherit .Foo` → resolve relative to current file dir
   */
  async resolveInherit(pathText: string, isStringLiteral: boolean, currentFile: string): Promise<ResolveResult | null> {
    const cacheKey = `inh:${pathText}:${isStringLiteral}:${currentFile}`;
    const cached = this.cache.get(cacheKey);
    if (cached !== undefined) return cached;

    let result: ResolveResult | null;

    if (isStringLiteral) {
      // Strip quotes from string literal
      const rawPath = pathText.replace(/^"|"$/g, "");
      result = await this.resolveInheritString(rawPath, currentFile);
    } else {
      // Identifier, dot-path, or relative (leading-dot) module path
      result = await this.resolveInheritModulePath(pathText, currentFile);
    }

    result = inRealFolders(result);
    this.cache.set(cacheKey, result);
    this.evictIfNeeded();
    return result;
  }

  /** The module `import Stdio.File;` or the directory `import "dir";` names. */
  async resolveImport(importPath: string, currentFile: string): Promise<ResolveResult | null> {
    if (importPath.startsWith('"')) {
      const uri = await resolveImportDirectory(this.includeDeps(), importPath.replace(/^"|"$/g, ""), currentFile);
      return inRealFolders(uri ? { uri, source: "relative" } : null);
    }
    return this.resolveModule(importPath, currentFile);
  }

  /**
   * Resolve a preprocessor `#include` target to a file URI.
   * - `#include <file.h>` (isSystem): search Pike's include directories (-I).
   * - `#include "file.h"`: resolve relative to the current file's directory,
   *   allowing upward (`../`) traversal — Pike splices the file in textually and
   *   resolves it relative to the includer, so a sibling/ancestor header is a
   *   legitimate target even outside the workspace root.
   *
   * `pathText` may be the raw path node text (with quotes or angle brackets) or
   * the already-stripped inner path; both are handled.
   */
  async resolveInclude(pathText: string, isSystem: boolean, currentFile: string): Promise<ResolveResult | null> {
    const cacheKey = `inc:${pathText}:${isSystem}:${currentFile}`;
    const cached = this.cache.get(cacheKey);
    if (cached !== undefined) return cached;

    const deps = { ...this.includeDeps(), includePaths: this.asSeenFrom(currentFile, this.includePaths) };
    const result = inRealFolders(await resolveIncludeUncached(deps, pathText, isSystem, currentFile));
    this.cache.set(cacheKey, result);
    this.evictIfNeeded();
    return result;
  }

  /** A module of the module folder `parentUri`, in whichever folder of the workspace it lies. */
  async resolveSubModule(parentUri: string, segment: string): Promise<string | null> {
    for (const folder of joinedModuleFolders(this.workspaceRoot, this.pikePaths.modulePaths, parentUri)) {
      const found = await resolveSubModule(folder, segment);
      if (found) return realFolderUri(found);
    }
    return null;
  }

  /** The names `resolveSubModule` finds something for. */
  async subModuleNames(parentUri: string): Promise<string[]> {
    const folders = joinedModuleFolders(this.workspaceRoot, this.pikePaths.modulePaths, parentUri);
    return [...new Set((await Promise.all(folders.map(subModuleNames))).flat())];
  }

  private asSeenFrom(currentFile: string, paths: string[]): string[] {
    return ownFolderFirst(this.workspaceRoot, currentFile, paths);
  }

  /** Boundary/context the free include+relative resolvers need from this instance. */
  private includeDeps(): IncludeDeps {
    return {
      includePaths: this.includePaths,
      checkRoot: (p) => this.normalizeAndCheck(p),
    };
  }

  // ---------------------------------------------------------------------------
  // Internal: module resolution
  // ---------------------------------------------------------------------------

  private async doResolveModule(modulePath: string, currentFile: string): Promise<ResolveResult | null> {
    // A leading dot (`.Util`, `.Util.Sub`) is Pike's relative-module syntax:
    // the first segment resolves ONLY against the current file's directory,
    // never the module search paths (matches master.pike's handling of the
    // empty first segment in a dotted resolv path).
    const isRelative = modulePath.startsWith(".");
    const segments = (isRelative ? modulePath.slice(1) : modulePath).split(".");
    // Pike knows its builtins before any module.
    if (segments[0] === "" || (!isRelative && builtinNames.has(segments[0]))) return null;

    // Build the search paths for this file
    const searchPaths = isRelative
      ? [dirname(currentFile)]
      : await this.getSearchPaths(currentFile);

    const head = await this.findFirstSegment(segments[0], searchPaths, isRelative, currentFile);
    if (!head) return null;

    // Resolve subsequent segments by indexing into the found module
    let currentUri = head.uri;
    for (let i = 1; i < segments.length; i++) {
      const segmentResult = await this.resolveSubModule(currentUri, segments[i]);
      if (!segmentResult) return null;
      currentUri = segmentResult;
    }

    return { uri: currentUri, source: head.source };
  }

  /** Resolve the first module-path segment against the ordered search paths. */
  private async findFirstSegment(
    firstName: string,
    searchPaths: string[],
    isRelative: boolean,
    currentFile: string,
  ): Promise<ResolveResult | null> {
    // Pike converts hyphens to underscores in module names
    const normalizedName = firstName.replace(/-/g, "_");

    for (const searchPath of searchPaths) {
      // Try original name first, then normalized (hyphens→underscores)
      let found = await findModuleInPath(firstName, searchPath);
      if (!found && normalizedName !== firstName) {
        found = await findModuleInPath(normalizedName, searchPath);
      }
      if (!found) continue;

      // Determine source based on search path type
      let source: ResolveResult["source"];
      if (isRelative) {
        source = "relative";
      } else if (searchPath === dirname(currentFile) || this.workspaceRoot.includes(searchPath)) {
        source = "workspace_module";
      } else if (this.pikePaths.pikeHome && isInside(this.pikePaths.pikeHome, searchPath)) {
        source = "system_module";
      } else {
        source = "workspace_module";
      }
      return { uri: found, source };
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // Internal: inherit resolution
  // ---------------------------------------------------------------------------

  private async resolveInheritString(rawPath: string, currentFile: string): Promise<ResolveResult | null> {
    const currentDir = dirname(currentFile);

    // Roxen URIs must be intercepted before anything else: `roxen-module://x`
    // otherwise reads as an ordinary relative path and resolves against the
    // filesystem, which is both wrong and a way out of the workspace.
    if (isRoxenScheme(rawPath)) {
      const uri = await resolveRoxenInherit(this.roxenModuleDirs, rawPath);
      return uri ? { uri, source: "roxen_module" } : null;
    }

    // master.pike registers itself as `programs["/master"]`.
    if (rawPath === "/master") {
      const master = join(this.pikeHome, "lib", "master.pike");
      return existsSync(master) ? { uri: pathToFileURL(master).href, source: "system_module" } : null;
    }

    if (rawPath.startsWith("/")) {
      // Absolute path — normalize and check boundary. No baseDir: an absolute
      // path is not resolved against the file, so it must stay within the
      // workspace/system boundaries.
      return this.tryInheritCandidate(this.normalizeAndCheck(rawPath));
    }
    if (rawPath.startsWith("./") || rawPath.startsWith("../")) {
      // Relative to current file — allow `../` traversal. Pike resolves an
      // inherit string relative to the includer, so an ancestor/sibling program
      // is a legitimate target even outside the workspace root. The boundary is
      // applied to the file actually found (after extension resolution).
      return resolveRelativeInheritTarget(this.includeDeps(), resolve(currentDir, rawPath));
    }
    // Pike's cast_to_program: search current dir first, then program paths
    return this.searchInheritProgramPaths(rawPath, currentFile);
  }

  private async tryInheritCandidate(candidate: string | null): Promise<ResolveResult | null> {
    if (!candidate) return null;
    if (await isFile(candidate)) {
      return { uri: pathToFileURL(candidate).href, source: "relative" };
    }
    const withExt = await findWithExtension(candidate);
    if (withExt) {
      return { uri: pathToFileURL(withExt).href, source: "relative" };
    }
    return null;
  }

  private async searchInheritProgramPaths(rawPath: string, currentFile: string): Promise<ResolveResult | null> {
    const currentDir = dirname(currentFile);
    const programPaths = this.asSeenFrom(currentFile, this.pikePaths.programPaths);
    // Search current dir first. The importing file's own directory is a valid
    // resolution root even outside the workspace, so pass it as baseDir.
    const besideFile = await this.tryInheritCandidate(
      this.normalizeAndCheck(resolve(currentDir, rawPath), currentDir));
    if (besideFile) return besideFile;

    // Then search program paths
    for (const progPath of programPaths) {
      const checked = this.normalizeAndCheck(resolve(progPath, rawPath));
      if (!checked) continue;
      if (await isFile(checked)) {
        return { uri: pathToFileURL(checked).href, source: "workspace_program" };
      }
    }
    // Try with extensions
    for (const progPath of programPaths) {
      const checked = this.normalizeAndCheck(resolve(progPath, rawPath));
      if (!checked) continue;
      const found = await findWithExtension(checked);
      if (found) {
        return { uri: pathToFileURL(found).href, source: "workspace_program" };
      }
    }
    return null;
  }

  private async resolveRelativeModule(name: string, currentFile: string): Promise<ResolveResult | null> {
    const found = await findModuleInPath(name, dirname(currentFile));
    return found ? { uri: found, source: "relative" } : null;
  }

  /**
   * Resolve a module-path inherit target: `inherit Foo`, `inherit Foo.Bar`,
   * or the relative forms `inherit .Foo` / `inherit .Foo.Bar`.
   *
   * The trailing segments of a dotted path may name a class INSIDE a file
   * module rather than a file on disk — Pike resolves those at compile time
   * from the program's symbols, not the filesystem. When a tail segment
   * cannot be resolved to a file, return the deepest file that did resolve:
   * the symbol-table layer then finds the class within it by name.
   */
  private async resolveInheritModulePath(pathText: string, currentFile: string): Promise<ResolveResult | null> {
    const isRelative = pathText.startsWith(".");
    const segments = (isRelative ? pathText.slice(1) : pathText).split(".");
    if (segments[0] === "") return null;

    // Resolve the first segment: relative paths search only the current
    // file's directory; plain paths use the full module search order.
    const head = isRelative
      ? await this.resolveRelativeModule(segments[0], currentFile)
      : await this.resolveModule(segments[0], currentFile);
    if (!head) return null;

    let currentUri = head.uri;
    for (let i = 1; i < segments.length; i++) {
      const next = await this.resolveSubModule(currentUri, segments[i]);
      // Tail segment is not a file — it names a class inside currentUri.
      if (!next) break;
      currentUri = next;
    }
    return { uri: currentUri, source: head.source };
  }

  // ---------------------------------------------------------------------------
  // Internal: path searching
  // ---------------------------------------------------------------------------

  /**
   * Get the ordered list of module search paths for the current file.
   * Includes #pike version-specific paths if applicable.
   */
  private async getSearchPaths(currentFile: string): Promise<string[]> {
    const paths: string[] = [];

    // 1. The root of the module tree the file is in
    const treeRoot = moduleTreeRoot(currentFile);
    if (treeRoot) paths.push(treeRoot);

    // 2. Workspace + system module paths
    for (const mp of this.asSeenFrom(currentFile, this.pikePaths.modulePaths)) {
      if (!paths.includes(mp)) paths.push(mp);
    }

    // 3. #pike version-specific path (before default system path)
    if (this.pikeVersion) {
      const versionPath = join(
        this.pikePaths.pikeHome,
        "lib",
        `${this.pikeVersion.major}.${this.pikeVersion.minor}`,
        "modules",
      );
      if (await pathExists(versionPath) && !paths.includes(versionPath)) {
        paths.push(versionPath);
      }
    }

    // 4. The file's directory, last: Pike never looks there for a bare name,
    // but a file opened on its own has no other hint of its module path.
    if (!paths.includes(dirname(currentFile))) paths.push(dirname(currentFile));

    return paths;
  }

  /**
   * If the given file is inside a `.pmod/` directory, return the URI of its
   * `module.pmod` (the implicit directory-module inherit). See
   * resolveDirectoryModulePmod.
   */
  findDirectoryModulePmod(fileUri: string): Promise<string | null> {
    return resolveDirectoryModulePmod(fileUri);
  }

  /**
   * Evict oldest cache entries when the cache exceeds the maximum size.
   * Evicts 25% of entries to amortize the cost across multiple insertions.
   */
  private evictIfNeeded(): void {
    if (this.cache.size <= ModuleResolver.CACHE_MAX_ENTRIES) return;

    const evictCount = Math.ceil(ModuleResolver.CACHE_MAX_ENTRIES * 0.25);
    // Map iteration order is insertion order — oldest entries come first.
    let evicted = 0;
    for (const key of this.cache.keys()) {
      if (evicted >= evictCount) break;
      this.cache.delete(key);
      evicted++;
    }
  }
}

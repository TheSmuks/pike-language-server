/**
 * Internal helpers for ModuleResolver: filesystem probes, extension handling,
 * and `#include` path resolution. Extracted as free functions to keep
 * moduleResolver.ts focused on the class and under the file-length budget.
 */
import { join, dirname, relative, resolve, basename, sep } from "node:path";
import { readdir, stat } from "node:fs/promises";
import { pathToFileURL, fileURLToPath } from "node:url";
import type { ResolveResult } from "./moduleResolver";
import { canonicalUri } from "../util/uri";
import { folderOf, isInside } from "../util/workspaceFolders";

/** Directory entries read to list the modules in it. */
const MODULE_ENTRIES_MAX = 2000;

/** File extensions we treat as Pike source / includable headers. */
const INCLUDABLE_EXTENSIONS = [".h", ".pike", ".pmod", ".inc"];

/** Strip surrounding `"..."` or `<...>` delimiters from an include path. */
export function stripIncludeDelimiters(pathText: string): string {
  return pathText.replace(/^["<]+|[">]+$/g, "");
}

/** Whether a path ends in a Pike source / header extension. */
function hasIncludableExtension(p: string): boolean {
  const lower = p.toLowerCase();
  return INCLUDABLE_EXTENSIONS.some(ext => lower.endsWith(ext));
}

/** Check that a path exists on disk (file or directory). */
export async function pathExists(p: string): Promise<boolean> {
  try { await stat(p); return true; } catch { /* stat() throws if path doesn't exist */ return false; }
}

/** Check that a path exists and is a directory. */
export async function isDir(p: string): Promise<boolean> {
  try { const s = await stat(p); return s.isDirectory(); } catch { /* stat() throws if path doesn't exist */ return false; }
}

/** Check that a path exists and is a regular file. */
export async function isFile(p: string): Promise<boolean> {
  try { const s = await stat(p); return s.isFile(); } catch { /* stat() throws if path doesn't exist */ return false; }
}

/** Try to find a file with .pike or .pmod extension appended. A directory module is no program. */
export async function findWithExtension(basePath: string): Promise<string | null> {
  for (const ext of [".pike", ".pmod"]) {
    const candidate = basePath + ext;
    if (await isFile(candidate)) return candidate;
  }
  return null;
}

/**
 * Context an include/relative resolution needs from the owning ModuleResolver.
 */
export interface IncludeDeps {
  /** Pike's configured -I include directories. */
  includePaths: string[];
  /** Normalized path if under an allowed root (workspace/pikeHome/module/include/program), else null. */
  checkRoot(path: string): string | null;
}

/**
 * Resolve a `#include` target to a file URI (uncached).
 * - `<file.h>` (isSystem): search the configured -I include directories.
 * - `"file.h"`: resolve relative to the current file's directory, allowing `../`
 *   traversal; absolute paths stay root-restricted.
 */
export async function resolveIncludeUncached(
  deps: IncludeDeps,
  pathText: string,
  isSystem: boolean,
  currentFile: string,
): Promise<ResolveResult | null> {
  const inner = stripIncludeDelimiters(pathText);
  if (inner.length === 0) return null;

  if (isSystem) {
    for (const dir of deps.includePaths) {
      const candidate = join(dir, inner);
      if (await isFile(candidate)) {
        return { uri: pathToFileURL(candidate).href, source: "system_module" };
      }
    }
    return null;
  }

  if (inner.startsWith("/")) {
    // Absolute path stays root-restricted (no upward traversal from a file).
    const checked = deps.checkRoot(inner);
    if (checked && await isFile(checked)) {
      return { uri: pathToFileURL(checked).href, source: "relative" };
    }
    return null;
  }

  // Relative include: resolve against the current file's directory, allowing
  // `../` traversal. Accept when the resolved file exists AND is either under an
  // allowed root or carries an includable extension — the latter lets a header
  // outside the workspace resolve while still refusing to slurp arbitrary system
  // files like `/etc/passwd`.
  const resolved = resolve(dirname(currentFile), inner);
  if (await isFile(resolved) && relativeTargetAllowed(deps, resolved)) {
    return { uri: pathToFileURL(resolved).href, source: "relative" };
  }
  return null;
}

/**
 * Boundary check for a relative include/inherit target resolved from a file's
 * own directory: permit any path under a known root, or any Pike/header source
 * file — matching what the Pike compiler itself reads — while excluding
 * non-source system files reached by upward traversal.
 */
export function relativeTargetAllowed(deps: IncludeDeps, normalizedPath: string): boolean {
  if (deps.checkRoot(normalizedPath)) return true;
  return hasIncludableExtension(normalizedPath);
}

/**
 * Resolve a relative inherit target (with optional extension append), applying
 * the relaxed boundary to whatever file is actually found. Permits
 * ancestor/sibling programs outside the workspace while refusing non-source
 * system files reached by upward traversal.
 */
export async function resolveRelativeInheritTarget(deps: IncludeDeps, resolvedBase: string): Promise<ResolveResult | null> {
  if (await isFile(resolvedBase) && relativeTargetAllowed(deps, resolvedBase)) {
    return { uri: pathToFileURL(resolvedBase).href, source: "relative" };
  }
  const withExt = await findWithExtension(resolvedBase);
  if (withExt && relativeTargetAllowed(deps, withExt)) {
    return { uri: pathToFileURL(withExt).href, source: "relative" };
  }
  return null;
}

/**
 * Find a module named `name` within the given search path.
 * Tries directory module (.pmod/), then file module (.pmod), then .pike.
 * Priority: .pmod > .pike (same as Pike, minus .so).
 */
export async function findModuleInPath(name: string, searchPath: string): Promise<string | null> {
  // Validate the module name doesn't contain path separators or traversal.
  if (name.includes("/") || name.includes("\\") || name.includes("..")) return null;

  // 1. Directory module: name.pmod/module.pmod
  const dirPath = join(searchPath, `${name}.pmod`);
  if (await isDir(dirPath)) {
    // Return the module.pmod if it exists, otherwise the directory itself
    const moduleFile = join(dirPath, "module.pmod");
    if (await pathExists(moduleFile)) {
      return pathToFileURL(moduleFile).href;
    }
    // Directory module without module.pmod — still a valid module
    return pathToFileURL(dirPath + sep).href;
  }

  // 2. File module: name.pmod
  const fileModulePath = join(searchPath, `${name}.pmod`);
  if (await isFile(fileModulePath)) {
    return pathToFileURL(fileModulePath).href;
  }

  // 3. Pike file: name.pike
  const pikePath = join(searchPath, `${name}.pike`);
  if (await pathExists(pikePath)) {
    return pathToFileURL(pikePath).href;
  }

  return null;
}

/** A module folder comes with a separator at its end, the platform's or the one of a URI. */
const isDirectoryPath = (path: string): boolean => path.endsWith(sep) || path.endsWith("/");

/**
 * Resolve a sub-module within a resolved module.
 * If parent is a .pmod directory, look for child.pike, child.pmod, child.pmod/module.pmod.
 * If parent is a .pike file, sub-module doesn't apply (it's a program, not a module).
 */
export async function resolveSubModule(parentUri: string, segment: string): Promise<string | null> {
  const parentPath = fileURLToPath(parentUri);

  // If parent is a directory module, search inside it
  if (isDirectoryPath(parentPath)) {
    return findModuleInPath(segment, parentPath);
  }

  // If parent is module.pmod inside a .pmod directory, search the directory
  if (basename(parentPath) === "module.pmod") {
    const parentDir = dirname(parentPath);
    return findModuleInPath(segment, parentDir);
  }

  // If parent is a .pmod file (not directory), it can't have sub-modules
  // If parent is a .pike file, sub-modules would be classes inside it
  // (handled by symbol table lookup, not file system resolution)
  return null;
}

/**
 * The parts of a module folder, `moduleUri` first. Pike joins the `X.pmod/` of
 * every module path into one module X, so with `-M ws -M ws2` a program may write
 * `X.InTheOther` (seen with 8.0.1116 and 8.0.1956). Only the paths in the
 * workspace's folders are looked at, and only when it has several (ADR 0062).
 */
export function joinedModuleFolders(
  folders: readonly string[], modulePaths: readonly string[], moduleUri: string,
): string[] {
  if (folders.length < 2) return [moduleUri];
  const path = fileURLToPath(moduleUri);
  const directory = isDirectoryPath(path) ? path : dirname(path);
  if (!isDirectoryPath(path) && basename(path) !== "module.pmod") return [moduleUri];
  const foundIn = moduleTreeRoot(join(directory, "module.pmod"));
  if (foundIn === null || !modulePaths.includes(foundIn)) return [moduleUri];
  const elsewhere = modulePaths.filter((other) => other !== foundIn && folderOf(folders, other) !== undefined);
  const below = relative(foundIn, directory);
  return [moduleUri, ...elsewhere.map((other) => pathToFileURL(join(other, below) + sep).href)];
}

/** The names `resolveSubModule` finds something for. */
export async function subModuleNames(parentUri: string): Promise<string[]> {
  const parentPath = fileURLToPath(parentUri);
  if (isDirectoryPath(parentPath)) return await moduleNamesIn(parentPath);
  return basename(parentPath) === "module.pmod" ? await moduleNamesIn(dirname(parentPath)) : [];
}

/** `X` for each `X.pike` / `X.pmod` of a directory, `module.pmod` excluded. */
export async function moduleNamesIn(directory: string): Promise<string[]> {
  let entries: string[];
  try {
    entries = await readdir(directory);
  } catch {
    // Unreadable directory: no modules in it to offer.
    return [];
  }
  const names: string[] = [];
  for (const entry of entries.slice(0, MODULE_ENTRIES_MAX)) {
    if (entry === "module.pmod") continue;
    const match = /^(\w+)\.(pike|pmod)$/.exec(basename(entry));
    if (match) names.push(match[1]);
  }
  return names;
}

/**
 * If `fileUri` is inside a `.pmod/` directory, return the URI of `module.pmod`
 * in that directory (if it exists). In Pike, files inside a `Foo.pmod/`
 * directory automatically inherit from `Foo.pmod/module.pmod` — its symbols are
 * visible to siblings without explicit import/inherit. Returns `null` otherwise.
 */
export async function resolveDirectoryModulePmod(fileUri: string): Promise<string | null> {
  const filePath = fileURLToPath(fileUri);
  const dir = dirname(filePath);

  // Parent directory must be named `*.pmod`, and don't match module.pmod itself.
  if (!basename(dir).endsWith(".pmod")) return null;
  if (basename(filePath) === "module.pmod") return null;

  const modulePmodPath = join(dir, "module.pmod");
  return (await pathExists(modulePmodPath)) ? pathToFileURL(modulePmodPath).href : null;
}

/**
 * The directory `import "dir";` names, as a module: its module.pmod, or without
 * one the directory, whose URI ends in "/".
 *
 * The name needs no `.pmod`. With lib/module.pmod holding `class Y` and
 * lib/Z.pike, `import "lib";` gives both under Pike 8.0.1116; `import "X.pmod";`
 * does the same for a directory of that name and nothing for a file.
 *
 * Pike resolves the string against the importing file, never the working
 * directory: with lib/Thing.pike two levels up, `import "../../lib";` compiles
 * from any directory under Pike 8.0.1116 and `import "lib";` does not.
 */
export async function resolveImportDirectory(
  deps: IncludeDeps, rawPath: string, currentFile: string,
): Promise<string | null> {
  const baseDir = dirname(currentFile);
  const resolved = resolve(baseDir, rawPath);
  const isAllowed = isInside(baseDir, resolved) || deps.checkRoot(resolved) !== null;
  if (!isAllowed) return null;
  if (!await isDir(resolved)) return null;
  const moduleFile = join(resolved, "module.pmod");
  return pathToFileURL(await isFile(moduleFile) ? moduleFile : resolved + sep).href;
}

/**
 * The directory that holds the outermost `X.pmod` a file lies in, or null.
 *
 * A file in lib/Some.pmod/Path.pmod/ that writes `import Some.Other;` is only
 * ever compiled with lib/ on the module path (`pike -M lib`), whatever folder
 * the editor has open. Without this root nothing the file imports from its
 * own module tree resolved unless the tree sat in the workspace root.
 */
export function moduleTreeRoot(filePath: string): string | null {
  let root: string | null = null;
  // Bounded: each step moves one directory up, and ends at the filesystem root.
  for (let dir = dirname(filePath); dir !== dirname(dir); dir = dirname(dir)) {
    if (basename(dir).endsWith(".pmod")) root = dirname(dir);
  }
  return root;
}

/**
 * The index knows a file by its real path. One found through a linked folder
 * would else be another file, with uses of its own (ADR 0068). A module folder
 * keeps the slash it ends in.
 */
export const realFolderUri = (uri: string): string => canonicalUri(uri) + (uri.endsWith("/") ? "/" : "");
export const inRealFolders = (result: ResolveResult | null): ResolveResult | null => result && { ...result, uri: realFolderUri(result.uri) };

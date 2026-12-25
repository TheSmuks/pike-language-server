/**
 * Pike binary detection — path discovery from system.
 *
 * Extracted from moduleResolver.ts to keep it under 500 lines.
 * Re-exported by moduleResolver.ts so existing imports continue to work.
 */

import { isAbsolute, join } from "node:path";
import { stat, readdir } from "node:fs/promises";
import { execFile } from "node:child_process";
import { assertPikeAllowed } from "./pikeTrust";
import { foldersOf, type WorkspaceRoot } from "../util/workspaceFolders";

// ---------------------------------------------------------------------------
// Types (re-exported from moduleResolver.ts)
// ---------------------------------------------------------------------------

export interface PikePaths {
  /** Pike installation root (e.g., "/usr/local/pike/8.0.1116"). */
  pikeHome: string;
  /** Module search paths (-M). Includes system + workspace paths. */
  modulePaths: string[];
  /** Include search paths (-I). */
  includePaths: string[];
  /** Program search paths (for inherit string resolution). */
  programPaths: string[];
  /**
   * Default directory for native library loading (LD_LIBRARY_PATH).
   * Derived from pikeHome/lib when pikeHome is auto-detected.
   * Used as the fallback libraryPath for the Pike worker.
   */
  ldLibraryPath: string;
}

/**
 * User-supplied path overrides from VSCode settings.
 * When set, these bypass auto-detection entirely.
 */
export interface PikePathOverrides {
  pikeHome?: string;
  modulePaths?: string[];
  includePaths?: string[];
  programPaths?: string[];
}

// ---------------------------------------------------------------------------
// Async fs helpers
// ---------------------------------------------------------------------------

/** Check that a path exists on disk (file or directory). */
async function pathExists(p: string): Promise<boolean> {
  try { await stat(p); return true; } catch { return false; }
}

/** Check that a path exists and is a directory. */
async function isDir(p: string): Promise<boolean> {
  try { const s = await stat(p); return s.isDirectory(); } catch { return false; }
}

// ---------------------------------------------------------------------------
// Promisified execFile
// ---------------------------------------------------------------------------

const execFileAsync = (
  cmd: string,
  args: string[],
  opts: { timeout: number }
): Promise<string> =>
  new Promise<string>((resolve, reject) => {
    // Rejects when the trust gate is closed; detection then looks at the
    // well-known directories, as it does when Pike is not on PATH.
    assertPikeAllowed();
    // The environment is passed by name: PIKE_MODULE_PATH decides what Pike reports.
    execFile(cmd, args, { ...opts, encoding: "utf-8", env: process.env }, (err: Error | null, stdout: string, stderr: string) => {
      if (err) { reject(err); return; }
      resolve(stdout + stderr);
    });
  });

// ---------------------------------------------------------------------------
// Detection phase helpers
// ---------------------------------------------------------------------------

/** Parsed result from `pike --show-paths` output. */
interface ShowPathsResult {
  pikeHome: string;
  /** Every module path Pike searches, in its order; the installation's own is last. */
  modulePaths: string[];
  includePaths: string[];
  programPaths: string[];
}

/**
 * Phase 1: Parse `pike --show-paths` output to extract pikeHome and paths.
 */
async function queryShowPaths(pike: string): Promise<ShowPathsResult> {
  try {
    return parseShowPathsOutput(await execFileAsync(pike, ["--show-paths"], { timeout: 5000 }));
  } catch {
    // Pike binary not found or failed — return empty
    return { pikeHome: "", modulePaths: [], includePaths: [], programPaths: [] };
  }
}

/**
 * Parse `pike --show-paths` stdout into structured paths.
 *
 * Pike pads each label with dots to a fixed column, so the dot count varies
 * with the label's length, and a list of paths continues on indented lines.
 * With `PIKE_MODULE_PATH=/a:/b` Pike 8.0.1116 prints:
 *
 *   master.pike...: /usr/local/pike/8.0.1116/lib/master.pike
 *   Module path...: /a
 *                   /b
 *                   /usr/local/pike/8.0.1116/lib/modules
 *   Include path..: /usr/local/pike/8.0.1116/lib/include
 *   Program path..:
 *
 * Reading only the label's own line took `/a` for the installation's module
 * path and dropped the rest: no stdlib module resolved while the variable was
 * set.
 */
export function parseShowPathsOutput(output: string): ShowPathsResult {
  const lists: Record<string, string[]> = {};
  let current: string[] | null = null;
  for (const line of output.split("\n")) {
    const labelled = /^(master\.pike|Module path|Include path|Program path)\.+\s*:\s*(.*)$/.exec(line);
    if (labelled) {
      current = lists[labelled[1]] = [];
      if (labelled[2].trim()) current.push(labelled[2].trim());
    } else {
      if (current && /^\s+\S/.test(line)) current.push(line.trim());
    }
  }
  const modulePaths = lists["Module path"] ?? [];
  const [masterPath] = lists["master.pike"] ?? [];
  const systemModulePath = modulePaths[modulePaths.length - 1] ?? "";
  let pikeHome = "";
  if (masterPath) {
    pikeHome = masterPath.endsWith("/lib/master.pike") ? join(masterPath, "..", "..") : join(masterPath, "..");
  } else {
    if (systemModulePath) {
      pikeHome = systemModulePath.endsWith("/lib/modules")
        ? join(systemModulePath, "..", "..")
        : join(systemModulePath, "..");
    }
  }
  return {
    pikeHome,
    modulePaths,
    includePaths: lists["Include path"] ?? [],
    programPaths: lists["Program path"] ?? [],
  };
}

/**
 * Phase 2: Detect Pike version from `pike --version` and probe
 * version-specific directories.
 */
async function detectPikeHomeFromVersion(pike: string): Promise<string> {
  let detectedVersion = "";
  try {
    const versionOutput = await execFileAsync(pike, ["--version"], { timeout: 5000 });
    const versionMatch = versionOutput.match(/Pike v(\d+\.\d+) release (\d+)/);
    if (versionMatch) detectedVersion = `${versionMatch[1]}.${versionMatch[2]}`;
  } catch { /* Pike not available */ }

  if (!detectedVersion) return "";
  const candidates = [
    `/usr/local/pike/${detectedVersion}`,
    `/opt/pike/${detectedVersion}`,
    `/usr/lib/pike/${detectedVersion}`,
    `/opt/homebrew/opt/pike/${detectedVersion}`,
    `/usr/local/Cellar/pike/${detectedVersion}`,
  ];
  for (const c of candidates) {
    if (await pathExists(c)) return c;
  }
  return "";
}

/**
 * Phase 3: Scan well-known directories for any Pike version (newest first).
 */
async function scanForPikeHome(): Promise<string> {
  const scanDirs = [
    "/usr/local/pike", "/opt/pike", "/usr/lib/pike",
    "/opt/homebrew/opt/pike", "/usr/local/Cellar/pike",
  ];
  for (const scanDir of scanDirs) {
    if (!(await isDir(scanDir))) continue;
    try {
      const entries = (await readdir(scanDir, { withFileTypes: true }))
        .filter(d => d.isDirectory())
        .sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true }));
      if (entries.length > 0) return join(scanDir, entries[0].name);
    } catch { /* Permission denied — skip */ }
  }
  return "";
}

/** The workspace's folders, each with the user's own paths. A relative one is looked for in every folder. */
function workspacePaths(workspaceRoot: WorkspaceRoot, configured: readonly string[]): string[] {
  return foldersOf(workspaceRoot).flatMap((folder) =>
    [folder, ...configured.map((path) => folder === "" || isAbsolute(path) ? path : join(folder, path))]);
}

/**
 * Build the final PikePaths from detected values, ensuring the workspace's
 * folders are always first in each path list.
 */
function buildPikePaths(workspaceRoot: WorkspaceRoot, pikeHome: string, shown: ShowPathsResult): PikePaths {
  const folders = foldersOf(workspaceRoot);
  const modulePaths = [...folders, ...shown.modulePaths];
  if (shown.modulePaths.length === 0 && pikeHome) modulePaths.push(join(pikeHome, "lib", "modules"));

  // Fall back to pikeHome/lib/include, mirroring modulePaths above: pikeHome
  // can be found by version probe or directory scan even when --show-paths
  // yields nothing, and without a system include path `#include <stdio.h>`
  // cannot resolve at all.
  const includePaths = [...folders, ...shown.includePaths];
  if (shown.includePaths.length === 0 && pikeHome) includePaths.push(join(pikeHome, "lib", "include"));

  const programPaths = [...folders, ...shown.programPaths];

  // Derive LD_LIBRARY_PATH from pikeHome if auto-detected.
  // Pike's native modules (Nettle, etc.) are installed under pikeHome/lib.
  const ldLibraryPath = pikeHome
    ? join(pikeHome, "lib")
    : "";

  return { pikeHome, modulePaths, includePaths, programPaths, ldLibraryPath };
}

// ---------------------------------------------------------------------------
// Main detection entry point
// ---------------------------------------------------------------------------

/** De-duplicate a path list, preserving first-seen order. */
function dedupePaths(paths: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of paths) {
    if (seen.has(p)) continue;
    seen.add(p);
    out.push(p);
  }
  return out;
}

/**
 * Detect Pike installation paths.
 *
 * Accepts optional user-supplied overrides from VSCode settings.
 * When ALL paths are overridden, auto-detection is skipped entirely
 * (no Pike subprocess spawned, no filesystem scanning).
 *
 * When only some paths are overridden, auto-detection fills in the gaps
 * and the overrides take precedence over detected values.
 */
export async function detectPikePaths(
  workspaceRoot: WorkspaceRoot,
  pikeBinaryPath?: string,
  overrides?: PikePathOverrides,
): Promise<PikePaths> {
  const pike = pikeBinaryPath ?? "pike";

  // If the user has provided all path overrides, use them directly —
  // no subprocess spawning, no filesystem scanning.
  if (overrides?.pikeHome && overrides?.modulePaths && overrides?.includePaths && overrides?.programPaths) {
    return {
      pikeHome: overrides.pikeHome,
      modulePaths: dedupePaths(workspacePaths(workspaceRoot, overrides.modulePaths)),
      includePaths: dedupePaths(workspacePaths(workspaceRoot, overrides.includePaths)),
      programPaths: dedupePaths(workspacePaths(workspaceRoot, overrides.programPaths)),
      ldLibraryPath: "",
    };
  }

  // Auto-detect from system (spawns Pike subprocess).
  const shown = await queryShowPaths(pike);
  let pikeHome = shown.pikeHome;

  // Phase 2: version-based fallback
  if (!pikeHome) pikeHome = await detectPikeHomeFromVersion(pike);

  // Phase 3: scan well-known directories
  if (!pikeHome) pikeHome = await scanForPikeHome();

  const result = buildPikePaths(workspaceRoot, pikeHome, shown);

  // Apply individual overrides — user settings take precedence over detected
  // values, but do NOT discard them: the config UI documents these as
  // "prepended to auto-detected paths". Merging keeps system paths (e.g. Pike's
  // own include dir for `<stdio.h>`) resolvable while the user's custom dirs win
  // by ordering. Without this merge, adding one custom include path silently
  // breaks resolution of every system header.
  if (overrides?.pikeHome) result.pikeHome = overrides.pikeHome;
  if (overrides?.modulePaths && overrides.modulePaths.length > 0) {
    result.modulePaths = dedupePaths([...workspacePaths(workspaceRoot, overrides.modulePaths), ...result.modulePaths]);
  }
  if (overrides?.includePaths && overrides.includePaths.length > 0) {
    result.includePaths = dedupePaths([...workspacePaths(workspaceRoot, overrides.includePaths), ...result.includePaths]);
  }
  if (overrides?.programPaths && overrides.programPaths.length > 0) {
    result.programPaths = dedupePaths([...workspacePaths(workspaceRoot, overrides.programPaths), ...result.programPaths]);
  }

  return result;
}

// ---------------------------------------------------------------------------
// Lazy singleton: cached Pike paths promise (in-memory, parameter-keyed)
// ---------------------------------------------------------------------------

let pikePathsKey = "";
let pikePathsPromise: Promise<PikePaths> | null = null;

/**
 * Get Pike installation paths (lazy, cached in memory).
 * Safe to call repeatedly; the detection runs once per unique set of parameters.
 * If parameters change (e.g. user updates Pike binary path in settings),
 * the cache is invalidated and detection re-runs.
 */
export function getPikePaths(workspaceRoot: WorkspaceRoot, pikeBinaryPath?: string, overrides?: PikePathOverrides): Promise<PikePaths> {
  const key = `${JSON.stringify(foldersOf(workspaceRoot))}\0${pikeBinaryPath ?? ""}\0${JSON.stringify(overrides ?? null)}`;
  if (key !== pikePathsKey || !pikePathsPromise) {
    pikePathsKey = key;
    pikePathsPromise = detectPikePaths(workspaceRoot, pikeBinaryPath, overrides);
  }
  return pikePathsPromise;
}

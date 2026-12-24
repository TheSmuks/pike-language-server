/**
 * Roxen mode activation: deciding which files are Roxen files.
 *
 * Roxen symbols must reach Roxen files and no others. A workspace-level switch
 * would force a mixed repository to choose between a red Roxen module and a
 * polluted Pike namespace, so activation is a per-file property.
 *
 * Three tiers, in order:
 *
 *   1. The `pike.roxen.mode` setting, when it is `on` or `off`.
 *   2. A marker in the file itself. The three marker families below were
 *      measured against the Roxen 6.1 corpus, not assumed: together they cover
 *      143 of the 170 Pike files in `server/modules/`.
 *   3. Where the file sits. The remaining 27 corpus files are
 *      `graphics/rimage/plugins/*.pike` — helpers that are Roxen files by
 *      virtue of location, not content. A fourth marker family would have to
 *      match on something incidental to catch them, and would then misfire on
 *      plain Pike; inheriting from the directory addresses them for the right
 *      reason.
 */

import { dirname, join, relative, isAbsolute } from "node:path";
import { readdir, open } from "node:fs/promises";
import { decodeSource } from "../util/sourceDecoder";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** The `pike.roxen.mode` setting. */
export type RoxenMode = "auto" | "on" | "off";

export const DEFAULT_ROXEN_MODE: RoxenMode = "auto";

export function isRoxenMode(value: unknown): value is RoxenMode {
  return value === "auto" || value === "on" || value === "off";
}

export interface RoxenActivationContext {
  mode: RoxenMode;
  /** Root of a detected installation, or null. Files inside one are Roxen files. */
  roxenHome: string | null;
  /** Workspace root — the ceiling for the directory-inheritance walk. */
  workspaceRoot: string;
}

// ---------------------------------------------------------------------------
// Markers
// ---------------------------------------------------------------------------

/**
 * Headers whose inclusion marks a file as Roxen.
 *
 * Six of the thirteen Roxen headers, not all thirteen. The others
 * (`stat.h`, `variables.h`, `version.h`, …) have names generic enough that a
 * plain Pike project could plausibly own one, and every corpus file that
 * includes one of those also includes one of these.
 */
export const ROXEN_ACTIVATION_HEADERS: readonly string[] = [
  "module.h",
  "roxen.h",
  "config.h",
  "module_constants.h",
  "request_trace.h",
  "config_interface.h",
];

/**
 * `#include <module.h>` and friends. Roxen writes these with angle brackets;
 * quotes are accepted too, since an include is an include and the header names
 * are what carry the signal.
 *
 * `#` may be followed by whitespace — `# include <request_trace.h>` appears in
 * the corpus (`modules/security/htaccess.pike`) and must not be missed.
 */
const INCLUDE_MARKER = new RegExp(
  String.raw`^[ \t]*#[ \t]*include[ \t]*[<"](?:${ROXEN_ACTIVATION_HEADERS.join("|").replace(/\./g, "\\.")})[>"]`,
  "m",
);

/** `inherit "module";` — the Roxen module prototype. */
const INHERIT_MARKER = /^[ \t]*inherit[ \t]+"module"[ \t]*;/m;

/** `constant module_type = MODULE_LOCATION;` and the rest of the taxonomy. */
const MODULE_TYPE_MARKER = /^[ \t]*constant[ \t]+module_type[ \t]*=[^;]*\bMODULE_[A-Z_]+/m;

/**
 * A reference to one of Roxen's own runtime modules.
 *
 * NOT an activation marker. Naming `Roxen.foo` is not enough to make a file a
 * Roxen module — `mixed truth() { return Roxen.True; }` is a plain Pike file
 * that mentions Roxen, and Roxen hover and completion must not leak into it
 * (tests/lsp/roxenEndToEnd.test.ts holds that line).
 *
 * It is enough to know the stock pike compiler cannot check the file, which is
 * a narrower claim and the only one the diagnostic gate needs. See
 * namesRoxenRuntime.
 *
 * `Variable` is left out: the name is generic enough for a plain Pike project
 * to own, and Roxen code using it always names one of the other two too.
 */
const RUNTIME_REFERENCE_MARKER = /(?<![A-Za-z0-9_.])(?:Roxen|RXML)\s*\.\s*[A-Za-z_]/;

/**
 * True when the source names Roxen's runtime, so the stock pike binary cannot
 * usefully compile it.
 *
 * Deliberately independent of activation, of any installation, and of any
 * config file: `pike.json` carries no `roxen` key by convention, and
 * auto-discovery only looks under `/usr/local/roxen*`, so a rule needing either
 * would do nothing on the machines that actually hit this. `Roxen.pmod` does
 * not compile under Pike 8.0 even with every path configured, so the compiler's
 * verdict on `Roxen.foo` carries no information whether or not Roxen is
 * installed — and "Undefined identifier Roxen." on every line is not something
 * the author can act on by editing the file.
 */
export function namesRoxenRuntime(source: string): boolean {
  return RUNTIME_REFERENCE_MARKER.test(source);
}

/**
 * True when the source carries one of the measured Roxen markers.
 *
 * Matching is line-anchored but not comment-aware. A commented-out
 * `#include <module.h>` therefore activates Roxen mode. That is the deliberate
 * trade: the cost of a false positive is some extra completions in a file that
 * was, by the evidence of its own text, Roxen code at some point; the cost of
 * a comment-aware scan is re-implementing the tokenizer here, on every file,
 * for a case the corpus does not contain.
 */
export function hasRoxenMarker(source: string): boolean {
  return INCLUDE_MARKER.test(source)
    || INHERIT_MARKER.test(source)
    || MODULE_TYPE_MARKER.test(source);
}

// ---------------------------------------------------------------------------
// Directory inheritance
// ---------------------------------------------------------------------------

/** How much of a neighbouring file to read when looking for a marker. */
const MARKER_SCAN_BYTES = 8192;

/** How many files to examine in one directory before giving up on it. */
const MAX_FILES_PER_DIR = 128;

/** Ceiling on the ancestor walk, independent of the workspace-root check. */
const MAX_ANCESTOR_DEPTH = 32;

/**
 * Per-directory memo of "does this directory contain a marked file".
 *
 * Directory inheritance would otherwise re-read every sibling of every file on
 * every activation query. Cleared by `clearRoxenActivationCache` when files
 * change, since a directory's answer flips when a marked file is added or
 * removed.
 */
const directoryMarkerCache = new Map<string, boolean>();

/** Drop the directory-inheritance memo. */
export function clearRoxenActivationCache(): void {
  directoryMarkerCache.clear();
}

/** Read the head of a file and decode it by detected encoding. */
async function readHead(path: string): Promise<string> {
  let handle;
  try {
    handle = await open(path, "r");
    const buf = Buffer.alloc(MARKER_SCAN_BYTES);
    const { bytesRead } = await handle.read(buf, 0, MARKER_SCAN_BYTES, 0);
    // Decoded, not read as UTF-8: over half the Roxen corpus is ISO-8859-1,
    // and a mis-decode here silently loses markers.
    return decodeSource(buf.subarray(0, bytesRead)).text;
  } catch {
    return "";
  } finally {
    await handle?.close();
  }
}

/** True when any Pike file directly in `dir` carries a marker. */
async function directoryHasMarkedFile(dir: string): Promise<boolean> {
  const cached = directoryMarkerCache.get(dir);
  if (cached !== undefined) return cached;

  let result = false;
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    let examined = 0;
    for (const entry of entries) {
      if (examined >= MAX_FILES_PER_DIR) break;
      if (!entry.isFile()) continue;
      if (!entry.name.endsWith(".pike") && !entry.name.endsWith(".pmod")) continue;
      examined++;
      if (hasRoxenMarker(await readHead(join(dir, entry.name)))) {
        result = true;
        break;
      }
    }
  } catch {
    result = false; // Unreadable directory tells us nothing; treat as unmarked.
  }

  directoryMarkerCache.set(dir, result);
  return result;
}

/** True when `child` is inside `parent` (or is `parent`). */
function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * Walk from the file's own directory up to the workspace root, looking for a
 * directory that contains a marked file.
 *
 * The walk stops at the workspace root rather than the filesystem root: a
 * marked file two directories above the project is not evidence about this
 * project, and continuing would let one Roxen checkout anywhere on the path
 * turn every unrelated workspace into a Roxen one.
 */
async function inheritsFromDirectory(filePath: string, workspaceRoot: string): Promise<boolean> {
  let dir = dirname(filePath);
  if (!isInside(workspaceRoot, dir)) return false;

  for (let depth = 0; depth < MAX_ANCESTOR_DEPTH; depth++) {
    if (await directoryHasMarkedFile(dir)) return true;
    if (dir === workspaceRoot) break;
    const parent = dirname(dir);
    if (parent === dir) break;
    if (!isInside(workspaceRoot, parent)) break;
    dir = parent;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Why a file is a Roxen file, or null when it is not one.
 *
 * `own`: its text, the installation it lies in, or the setting says so. The
 * stock compiler cannot check it (ADR 0049).
 * `neighbour`: only a marked file beside or above it. Enough for hover and
 * completion, not enough to give up on the compiler.
 */
export type RoxenOrigin = "own" | "neighbour" | null;

/**
 * Decide whether a file is a Roxen file, and why.
 *
 * `source` is the file's text when the caller already has it (an open
 * document); pass null to have the head read from disk.
 *
 * Never throws. An unreadable file is simply not a Roxen file.
 */
export async function roxenOrigin(
  filePath: string,
  source: string | null,
  ctx: RoxenActivationContext,
): Promise<RoxenOrigin> {
  if (ctx.mode === "off") return null;
  if (ctx.mode === "on") return "own";

  const text = source ?? (await readHead(filePath));
  if (hasRoxenMarker(text)) return "own";

  // Anything inside a detected installation is Roxen code by definition, and
  // this is checked before the directory walk because it needs no I/O.
  if (ctx.roxenHome && isInside(ctx.roxenHome, filePath)) return "own";

  return await inheritsFromDirectory(filePath, ctx.workspaceRoot) ? "neighbour" : null;
}

/** True when hover, completion and definition treat the file as Roxen code. */
export async function isRoxenFile(
  filePath: string,
  source: string | null,
  ctx: RoxenActivationContext,
): Promise<boolean> {
  return await roxenOrigin(filePath, source, ctx) !== null;
}

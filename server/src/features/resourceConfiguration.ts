/**
 * Limits for indexing and memory. Their names, bounds and defaults are in
 * settings.ts; applySettings.ts changes the object while the server runs.
 */

import type { ResourceConfiguration, IndexingMode } from "./resourceTypes";
import { DEFAULT_SETTINGS } from "../settings";

/** A new object each time: the holder changes it. */
export function defaultResourceConfig(): ResourceConfiguration {
  return {
    indexing: {
      mode: DEFAULT_SETTINGS.indexingMode,
      ignoreGlobs: [...DEFAULT_SETTINGS.indexIgnoreGlobs],
      maxFileSizeBytes: DEFAULT_SETTINGS.indexMaxFileSizeBytes,
      dependencyClosureDepth: DEFAULT_SETTINGS.indexDependencyClosureDepth,
      dependencyClosureCount: DEFAULT_SETTINGS.indexDependencyClosureCount,
      fullScanFileLimit: DEFAULT_SETTINGS.indexFullScanFileLimit,
    },
    // Recovery lies below demotion, so the state does not flap between them.
    memory: { budgetMb: DEFAULT_SETTINGS.memoryBudgetMb, demotionThresholdFraction: 0.80, recoveryThresholdFraction: 0.60 },
  };
}

// ---------------------------------------------------------------------------
// Auto-mode resolution (T050, US2)
// ---------------------------------------------------------------------------

/**
 * Resolve an indexing mode after discovering how many files the workspace has.
 *
 * - `full` and `openFiles` pass through unchanged.
 * - `auto` upgrades to `full` when the discovery count is at or below
 *   `fullScanFileLimit`; otherwise it falls back to `openFiles` and the caller
 *   should log the demotion reason.
 *
 * This never throws. Callers are expected to log the resolved mode when it
 * differs from the configured mode.
 */
export function resolveAutoMode(
  mode: IndexingMode,
  discoveredFileCount: number,
  fullScanFileLimit: number,
): IndexingMode {
  if (mode !== "auto") return mode;
  // auto behaves like full only when discovery count is at or below the limit.
  return discoveredFileCount <= fullScanFileLimit ? "full" : "openFiles";
}

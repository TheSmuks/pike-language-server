/**
 * The options and cache entry DiagnosticManager is constructed with.
 *
 * Split out of diagnosticManager.ts to keep it under the 500-line limit.
 */

import type { Connection, TextDocuments } from "vscode-languageserver/node";
import type { TextDocument } from "vscode-languageserver-textdocument";
import type { PikeWorker } from "./pikeWorker";
import type { WorkspaceIndex } from "./workspaceIndex";
import type { PikeDiagnostic } from "./pikeWorkerTypes.js";
import type { RoxenOrigin } from "./roxenActivation";
import type { RoxenIndexData } from "./roxenIndex";

export type DiagnosticMode = "realtime" | "saveOnly" | "off";

export interface DiagnosticManagerOptions {
  worker: PikeWorker;
  documents: TextDocuments<TextDocument>;
  connection: Connection;
  index: WorkspaceIndex;
  /** Pike cache (shared with server.ts for LRU eviction). */
  pikeCache: { get(key: string): PikeCacheEntry | undefined; delete(key: string): boolean };
  /** Function to update the LRU cache. */
  cacheSet: (uri: string, entry: PikeCacheEntry) => void;
  /** Debounce interval in ms. Default: 500. */
  debounceMs?: number;
  /** Time before staleness warning in ms. Default: 2000. */
  staleMs?: number;
  /** Diagnostic mode. Default: "realtime". */
  mode?: DiagnosticMode;
  /** Maximum number of diagnostics to publish per file. Default: 100. */
  maxNumberOfProblems?: number;
  /** Enables verbose internal telemetry logs for race/staleness debugging. */
  debugTelemetry?: boolean;
  /** Why this document is Roxen code, or null. See runDiagnose and ADR 0049. */
  roxenOrigin?: (uri: string, source: string) => Promise<RoxenOrigin>;
  /** The bundled Roxen names. Read late: it is loaded after the manager is built. */
  roxenIndex?: () => RoxenIndexData;
}

export interface PikeCacheEntry {
  contentHash: string;
  /** What Pike said; empty when the text turned out to need Roxen (`needsRoxen`). */
  diagnostics: PikeDiagnostic[];
  timestamp: number;
  needsRoxen?: boolean;
}


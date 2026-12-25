/**
 * Puts settings into the parts of the server that use them.
 *
 * Called with the options of `initialize`, and again whenever a client that
 * keeps its settings itself says what they are (settingsUpdate.ts). Everything
 * here takes effect at once. What the workspace index is built from is in
 * `INDEX_SETTINGS`, and needs a new one.
 */

import type { ServerContext } from "./serverContext";
import type { ResourceConfiguration } from "./features/resourceTypes";
import { getPikePaths, type PikePathOverrides } from "./features/pikeDetection";
import { setLogPathRedactionEnabled } from "./util/errorLog";
import { DEFAULT_SETTINGS, DEFAULT_START_OPTIONS, type ReadSettings, type Settings, type StartOptions } from "./settings";
import { type WorkspaceRoot } from "./util/workspaceFolders";

/** Settings that decide what the index finds and which files it holds. */
export const INDEX_SETTINGS: readonly (keyof Settings)[] = [
  "pikeBinaryPath", "pikeHome", "modulePaths", "includePaths", "programPaths", "roxenMode", "roxenPath",
  "backgroundIndexEnabled", "backgroundIndexBatchSize", "indexingMode", "indexIgnoreGlobs", "indexMaxFileSizeBytes",
  "indexDependencyClosureDepth", "indexDependencyClosureCount", "indexFullScanFileLimit",
];

/** What each source said, and what applies: the client's own settings stand above its start options. */
export interface SettingsState {
  atStart: Partial<Settings>;
  startOptions: StartOptions;
  current: Settings;
  /** Sentences not sent yet: a client may drop what comes before `initialized`. */
  waiting: string[];
  /** Said once is enough, however often the settings change. */
  reported: Set<string>;
  /** The last change; the next one waits for it. */
  update: Promise<void>;
}

/** A session that finds this many different mistakes has said enough. */
const REPORTED_MAX = 100;

export function createSettingsState(): SettingsState {
  return { atStart: {}, startOptions: DEFAULT_START_OPTIONS, current: DEFAULT_SETTINGS, waiting: [], reported: new Set(), update: Promise.resolve() };
}

export function reportSettingProblems(ctx: ServerContext, problems: ReadSettings["problems"]): void {
  const { reported } = ctx.settings;
  for (const problem of problems) {
    if (reported.has(problem) || reported.size >= REPORTED_MAX) continue;
    reported.add(problem);
    // Not `pike/log`: only the VS Code extension shows that one.
    ctx.connection.console.warn(`Pike settings: ${problem}`);
  }
}

/** The settings that apply when the client's own say `ofClient`. */
export function effectiveSettings(atStart: Partial<Settings>, ofClient: Partial<Settings>): Settings {
  const settings = { ...DEFAULT_SETTINGS, ...atStart, ...ofClient };
  const pikeBinaryPath = ofClient.pikeBinaryPath || atStart.pikeBinaryPath || process.env.PIKE_BINARY || DEFAULT_SETTINGS.pikeBinaryPath;
  return { ...settings, pikeBinaryPath };
}

export function pikePathOverrides(settings: Settings): PikePathOverrides {
  return {
    ...(settings.pikeHome ? { pikeHome: settings.pikeHome } : {}),
    ...(settings.modulePaths.length > 0 ? { modulePaths: [...settings.modulePaths] } : {}),
    ...(settings.includePaths.length > 0 ? { includePaths: [...settings.includePaths] } : {}),
    ...(settings.programPaths.length > 0 ? { programPaths: [...settings.programPaths] } : {}),
  };
}

export async function applySettings(ctx: ServerContext, workspaceRoot: WorkspaceRoot, settings: Settings): Promise<void> {
  ctx.settings.current = settings;
  setLogPathRedactionEnabled(settings.logPathRedactionEnabled);
  ctx.debugTelemetry = settings.debugTelemetry;
  ctx.formattingConfig.insertFinalNewline = settings.formatInsertFinalNewline;
  ctx.formattingConfig.operatorSpacing = settings.formatOperatorSpacing;
  ctx.backgroundIndexEnabled = settings.backgroundIndexEnabled;
  ctx.backgroundIndexBatchSize = settings.backgroundIndexBatchSize;
  ctx.roxenMode = settings.roxenMode;
  applyDiagnosticSettings(ctx, settings);
  applyResourceSettings(ctx.resourceConfig, settings);
  await applyWorkerSettings(ctx, workspaceRoot, settings);
}

function applyDiagnosticSettings({ diagnosticManager }: ServerContext, settings: Settings): void {
  diagnosticManager.setDiagnosticMode(settings.diagnosticMode);
  diagnosticManager.setDebounceMs(settings.diagnosticDebounceMs);
  diagnosticManager.setPublishing({ maxProblems: settings.maxNumberOfProblems });
  diagnosticManager.configureRules(settings.diagnosticSeverity);
  diagnosticManager.setStrictTypesPreview(settings.strictTypesPreview);
  diagnosticManager.setDebugTelemetry(settings.debugTelemetry);
}

/** In place: the memory governor and the scans hold on to this object. */
function applyResourceSettings({ indexing, memory }: ResourceConfiguration, settings: Settings): void {
  indexing.mode = settings.indexingMode;
  indexing.ignoreGlobs = [...settings.indexIgnoreGlobs];
  indexing.maxFileSizeBytes = settings.indexMaxFileSizeBytes;
  indexing.dependencyClosureDepth = settings.indexDependencyClosureDepth;
  indexing.dependencyClosureCount = settings.indexDependencyClosureCount;
  indexing.fullScanFileLimit = settings.indexFullScanFileLimit;
  memory.budgetMb = settings.memoryBudgetMb;
}

export async function applyWorkerSettings({ worker }: ServerContext, workspaceRoot: WorkspaceRoot, settings: Settings): Promise<void> {
  const detected = await getPikePaths(workspaceRoot, settings.pikeBinaryPath, pikePathOverrides(settings));
  worker.workspaceRoot = workspaceRoot;
  worker.updateConfig({
    pikeBinaryPath: settings.pikeBinaryPath,
    libraryPath: settings.workerLdLibraryPath || detected.ldLibraryPath || undefined,
    requestTimeoutMs: settings.workerRequestTimeoutMs,
    idleTimeoutMs: settings.workerIdleTimeoutMs,
    maxRequestsBeforeRestart: settings.workerMaxRequestsBeforeRestart,
    maxActiveMinutes: settings.workerMaxActiveMinutes,
    niceValue: settings.workerNiceValue,
  });
}

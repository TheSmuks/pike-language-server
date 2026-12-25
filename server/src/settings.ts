/**
 * The settings of the server: one list of names, types and defaults, and the
 * one reader for every way a client can send them (ADR 0058).
 *
 * A client may use the name of the option (`workerRequestTimeoutMs`) or of the
 * setting (`pike.languageServer.worker.requestTimeoutMs`), nested or with dots,
 * in `initializationOptions`, in `workspace/didChangeConfiguration` and in its
 * answer to `workspace/configuration`.
 */

import type { DiagnosticMode } from "./features/diagnosticManager";
import type { IndexingMode } from "./features/resourceTypes";
import type { RoxenMode } from "./features/roxenActivation";
import type { StrictTypesPreview } from "./features/strictTypesPreview";

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

export interface Settings {
  pikeBinaryPath: string;
  pikeHome: string;
  modulePaths: readonly string[];
  includePaths: readonly string[];
  programPaths: readonly string[];
  diagnosticMode: DiagnosticMode;
  diagnosticDebounceMs: number;
  maxNumberOfProblems: number;
  /** Codes and their severities, or "off". DiagnosticRules checks each of them. */
  diagnosticSeverity: Readonly<Record<string, unknown>>;
  strictTypesPreview: StrictTypesPreview;
  logPathRedactionEnabled: boolean;
  debugTelemetry: boolean;
  backgroundIndexEnabled: boolean;
  backgroundIndexBatchSize: number;
  workerRequestTimeoutMs: number;
  workerIdleTimeoutMs: number;
  workerMaxRequestsBeforeRestart: number;
  workerMaxActiveMinutes: number;
  workerNiceValue: number;
  workerLdLibraryPath: string;
  formatInsertFinalNewline: boolean;
  formatOperatorSpacing: boolean;
  indexingMode: IndexingMode;
  indexIgnoreGlobs: readonly string[];
  indexMaxFileSizeBytes: number;
  indexDependencyClosureDepth: number;
  indexDependencyClosureCount: number;
  indexFullScanFileLimit: number;
  memoryBudgetMb: number;
  roxenMode: RoxenMode;
  roxenPath: string;
}

/** What only `initializationOptions` can say: it is about the client, or decides what may run at all. */
export interface StartOptions {
  /** "full" (default) or "syntaxOnly": never start Pike (ADR 0046). */
  trust: "full" | "syntaxOnly";
  /** The client has the command `pike.showReferences`, so the reference lens may run it. */
  showReferencesCommand: boolean;
  /** The client handles `pike/compilerChecks`; any other is told through `window/*`. */
  compilerChecksNotification: boolean;
  /** The client handles `pike/pikeNotFound`: it can open the setting for the path. */
  pikeNotFoundNotification: boolean;
}

export type SettingRule<T> = { default: T } & (
  | { type: "boolean" }
  | { type: "string"; accepted?: readonly string[]; /** Taken for a wrong value, when the default would allow too much. */ ifWrong?: T }
  | { type: "number"; min: number; max: number }
  | { type: "array" }
  | { type: "object"; /** What the object holds, in words. */ accepted: string }
);

type Rules<T> = { readonly [K in keyof T]: SettingRule<T[K]> };

export const SETTING_RULES: { readonly [K in keyof Settings]: SettingRule<Settings[K]> & { setting: string } } = {
  pikeBinaryPath: { setting: "languageServer.path", type: "string", default: "pike" },
  pikeHome: { setting: "languageServer.pikeHome", type: "string", default: "" },
  modulePaths: { setting: "languageServer.modulePaths", type: "array", default: [] },
  includePaths: { setting: "languageServer.includePaths", type: "array", default: [] },
  programPaths: { setting: "languageServer.programPaths", type: "array", default: [] },
  diagnosticMode: { setting: "languageServer.diagnosticMode", type: "string", default: "realtime", accepted: ["realtime", "saveOnly", "off"] },
  diagnosticDebounceMs: { setting: "languageServer.diagnosticDebounceMs", type: "number", default: 500, min: 1, max: 5_000 },
  maxNumberOfProblems: { setting: "languageServer.maxNumberOfProblems", type: "number", default: 100, min: 1, max: 1_000 },
  diagnosticSeverity: { setting: "languageServer.diagnosticSeverity", type: "object", default: {}, accepted: "codes with \"off\", \"hint\", \"information\", \"warning\" or \"error\"" },
  strictTypesPreview: { setting: "languageServer.strictTypesPreview", type: "string", default: "off", accepted: ["off", "hint", "warning"] },
  logPathRedactionEnabled: { setting: "languageServer.log.redactPaths", type: "boolean", default: true },
  debugTelemetry: { setting: "languageServer.debug.telemetry", type: "boolean", default: false },
  backgroundIndexEnabled: { setting: "languageServer.backgroundIndex.enabled", type: "boolean", default: true },
  backgroundIndexBatchSize: { setting: "languageServer.backgroundIndex.batchSize", type: "number", default: 8, min: 1, max: 32 },
  workerRequestTimeoutMs: { setting: "languageServer.worker.requestTimeoutMs", type: "number", default: 5_000, min: 1_000, max: 60_000 },
  workerIdleTimeoutMs: { setting: "languageServer.worker.idleTimeoutMs", type: "number", default: 300_000, min: 0, max: 3_600_000 },
  workerMaxRequestsBeforeRestart: { setting: "languageServer.worker.maxRequestsBeforeRestart", type: "number", default: 100, min: 0, max: 10_000 },
  workerMaxActiveMinutes: { setting: "languageServer.worker.maxActiveMinutes", type: "number", default: 30, min: 0, max: 1_440 },
  workerNiceValue: { setting: "languageServer.worker.niceValue", type: "number", default: 5, min: 0, max: 19 },
  workerLdLibraryPath: { setting: "languageServer.worker.ldLibraryPath", type: "string", default: "" },
  formatInsertFinalNewline: { setting: "languageServer.format.insertFinalNewline", type: "boolean", default: true },
  formatOperatorSpacing: { setting: "languageServer.format.operatorSpacing", type: "boolean", default: false },
  indexingMode: { setting: "languageServer.indexing.mode", type: "string", default: "openFiles", accepted: ["openFiles", "full", "auto"] },
  indexIgnoreGlobs: { setting: "languageServer.indexing.ignoreGlobs", type: "array", default: [] },
  indexMaxFileSizeBytes: { setting: "languageServer.indexing.maxFileSizeBytes", type: "number", default: 1_048_576, min: 1_024, max: 52_428_800 },
  indexDependencyClosureDepth: { setting: "languageServer.indexing.dependencyClosureDepth", type: "number", default: 5, min: 0, max: 20 },
  indexDependencyClosureCount: { setting: "languageServer.indexing.dependencyClosureCount", type: "number", default: 200, min: 0, max: 10_000 },
  indexFullScanFileLimit: { setting: "languageServer.indexing.fullScanFileLimit", type: "number", default: 500, min: 0, max: 50_000 },
  memoryBudgetMb: { setting: "languageServer.memory.budgetMb", type: "number", default: 512, min: 64, max: 8_192 },
  roxenMode: { setting: "roxen.mode", type: "string", default: "auto", accepted: ["auto", "on", "off"] },
  roxenPath: { setting: "roxen.path", type: "string", default: "" },
};

export const START_OPTION_RULES: Rules<StartOptions> = {
  // A typing mistake must not start Pike in a workspace nobody trusts.
  trust: { type: "string", default: "full", accepted: ["full", "syntaxOnly"], ifWrong: "syntaxOnly" },
  showReferencesCommand: { type: "boolean", default: false },
  compilerChecksNotification: { type: "boolean", default: false },
  pikeNotFoundNotification: { type: "boolean", default: false },
};

/** Settings below `pike.` that the VS Code extension reads itself, and sends along. */
export const CLIENT_ONLY_SETTINGS: readonly string[] = ["languageServer.trace.server"];

function defaultsOf<T extends object>(rules: Rules<T>): Readonly<T> {
  const names = Object.keys(rules) as (keyof T)[];
  return Object.freeze(Object.fromEntries(names.map((name) => [name, rules[name].default]))) as Readonly<T>;
}

export const DEFAULT_SETTINGS = defaultsOf<Settings>(SETTING_RULES);
export const DEFAULT_START_OPTIONS = defaultsOf<StartOptions>(START_OPTION_RULES);

// ---------------------------------------------------------------------------
// The reader
// ---------------------------------------------------------------------------

export interface ReadSettings {
  /** Only what the client said, so that a second source can stand below it. */
  values: Partial<Settings>;
  startOptions: Partial<StartOptions>;
  /** One sentence for each name or value the server cannot use. */
  problems: string[];
}

type OptionName = keyof Settings | keyof StartOptions;

const RULES: Record<string, SettingRule<unknown>> = { ...SETTING_RULES, ...START_OPTION_RULES };

/** Every accepted name, without `pike.`, and its option. */
const OPTION_BY_NAME = new Map<string, OptionName>([
  ...(Object.keys(START_OPTION_RULES) as OptionName[]).map((option) => [option, option] as const),
  ...(Object.keys(SETTING_RULES) as (keyof Settings)[]).flatMap((option) => [
    [option, option] as const,
    [`languageServer.${option}`, option] as const,
    [SETTING_RULES[option].setting, option] as const,
  ]),
]);

/** Deeper than any name goes. */
const DEPTH_MAX = 4;
/** A client that sends another server's settings gets a few sentences, not hundreds. */
const PROBLEMS_MAX = 20;

export function readSettings(source: unknown, from: "initializationOptions" | "settings"): ReadSettings {
  const read: ReadSettings = { values: {}, startOptions: {}, problems: [] };
  readObject(source, "", from, false, read);
  read.problems.length = Math.min(read.problems.length, PROBLEMS_MAX);
  return read;
}

/**
 * The part of a pushed `settings` object that is for this server. Some clients
 * send every server the settings of all of them, so another name is not a mistake.
 */
export function ownSettings(settings: unknown): Record<string, unknown> | null {
  if (!isObject(settings)) return null;
  const own = Object.entries(settings).filter(([key]) =>
    key === "pike" || key.startsWith("pike.") || key === "languageServer" || OPTION_BY_NAME.has(key));
  return own.length > 0 ? Object.fromEntries(own) : null;
}

function readObject(source: unknown, path: string, from: string, isUserSettings: boolean, read: ReadSettings): void {
  if (!isObject(source)) return;
  for (const [key, value] of Object.entries(source)) {
    const name = (path ? `${path}.${key}` : key).replace(/^pike\./, "");
    // A client says `null` for what it has no value for.
    if (value === null || value === undefined || CLIENT_ONLY_SETTINGS.includes(name)) continue;
    const option = OPTION_BY_NAME.get(name);
    if (option) {
      readValue(name, option, value, from, isUserSettings, read);
    } else if (isObject(value) && name.split(".").length < DEPTH_MAX) {
      // Below `pike` are the user's settings, also when a client sends them at the start.
      readObject(value, name === "pike" ? "" : name, from, isUserSettings || name === "pike", read);
    } else {
      read.problems.push(`There is no setting "${name}". Accepted: ${acceptedNames()}.`);
    }
  }
}

function readValue(name: string, option: OptionName, value: unknown, from: string, isUserSettings: boolean, read: ReadSettings): void {
  const isStartOption = option in START_OPTION_RULES;
  if (isStartOption && from !== "initializationOptions") {
    read.problems.push(`"${name}" is read from initializationOptions only, when the server starts.`);
    return;
  }
  if (isStartOption && isUserSettings) {
    // A workspace can write any key into the settings its editor sends on, so a
    // start option in there must not undo what the client decided. It may only
    // restrict: anything but "full" for `trust` still keeps Pike from starting.
    read.problems.push(`"${name}" is not a setting: the client gives it at the top of initializationOptions.`);
    if (option === "trust" && value !== "full") read.startOptions.trust = "syntaxOnly";
    return;
  }
  const rule = RULES[option];
  const { used, wrong } = checkValue(rule, value);
  if (wrong) {
    const instead = used === undefined ? "The setting is ignored" : `${JSON.stringify(used)} is used`;
    read.problems.push(`"${name}" is ${JSON.stringify(value).slice(0, 100)}. Accepted: ${acceptedValues(rule)}. ${instead}.`);
  }
  if (used === undefined) return;
  // Whatever the order of the keys: once restricted, nothing in the same message widens it.
  if (option === "trust" && read.startOptions.trust === "syntaxOnly") return;
  Object.assign(isStartOption ? read.startOptions : read.values, { [option]: used });
}

/** `used` is undefined when nothing can be made of the value. */
function checkValue(rule: SettingRule<unknown>, value: unknown): { used?: unknown; wrong: boolean } {
  switch (rule.type) {
    case "boolean":
      return typeof value === "boolean" ? { used: value, wrong: false } : { wrong: true };
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) return { wrong: true };
      const used = Math.max(rule.min, Math.min(rule.max, value));
      return { used, wrong: used !== value };
    }
    case "array": {
      if (!Array.isArray(value)) return { wrong: true };
      const used = value.filter((item) => typeof item === "string");
      return { used, wrong: used.length !== value.length };
    }
    case "object":
      return isObject(value) ? { used: value, wrong: false } : { wrong: true };
    case "string": {
      const isAccepted = typeof value === "string" && (rule.accepted?.includes(value) ?? true);
      return isAccepted ? { used: value, wrong: false } : { used: rule.ifWrong, wrong: true };
    }
  }
}

/** The values a setting takes, in words. */
export function acceptedValues(rule: SettingRule<unknown>): string {
  switch (rule.type) {
    case "boolean": return "true or false";
    case "number": return `a number from ${rule.min} to ${rule.max}`;
    case "array": return "a list of strings";
    case "object": return rule.accepted;
    case "string": return rule.accepted?.map((value) => JSON.stringify(value)).join(", ") ?? "a string";
  }
}

function acceptedNames(): string {
  return Object.values(SETTING_RULES).map((rule) => rule.setting).join(", ");
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

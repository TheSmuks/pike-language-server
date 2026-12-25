/** What `pike-language-server check` was asked for on its command line (ADR 0060). */

import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { DiagnosticSeverity } from "vscode-languageserver-types";
import { DEFAULT_SETTINGS, readSettings, type Settings } from "../settings";
import { readRegularFile } from "./regularFile";

/** The check cannot run as asked: exit status 2, with the message. */
export class CannotCheck extends Error {}

export const FORMATS = ["text", "json", "sarif"] as const;
export type Format = (typeof FORMATS)[number];

const FAIL_ON: Readonly<Record<string, DiagnosticSeverity>> = {
  error: DiagnosticSeverity.Error,
  warning: DiagnosticSeverity.Warning,
  information: DiagnosticSeverity.Information,
  hint: DiagnosticSeverity.Hint,
};

/** More than any one Pike project has; a check started in the wrong folder stops here. */
const FILES_MAX = 10_000;
/** An editor gives up after 5 s to stay quick. A check waits, because a file without an answer fails it. */
const COMPILE_MS_MAX = 30_000;

const SETTINGS_BYTES_MAX = 1_048_576;

export interface CheckOptions {
  /** Absolute. */
  paths: string[];
  /** The workspace folder an editor would have open. Absolute. */
  root: string;
  isTrusted: boolean;
  format: Format;
  /** A diagnostic of this severity, or a worse one, fails the check. */
  failOn: DiagnosticSeverity;
  filesMax: number;
  allowsRoxen: boolean;
  /** Whatever was not checked fails the check, also what is so on purpose. */
  requiresAll: boolean;
  settings: Settings;
}

export async function readOptions(args: string[], cwd: string): Promise<CheckOptions> {
  const { values, positionals } = parse(args);
  const root = resolve(cwd, values.root ?? ".");
  return {
    paths: positionals.length > 0 ? positionals.map((path) => resolve(cwd, path)) : [root],
    root,
    isTrusted: values.trust ?? false,
    format: oneOf("format", values.format ?? "text", FORMATS),
    failOn: FAIL_ON[oneOf("fail-on", values["fail-on"] ?? "error", Object.keys(FAIL_ON))],
    filesMax: count("max-files", values["max-files"]) ?? FILES_MAX,
    allowsRoxen: values["allow-roxen"] ?? false,
    requiresAll: values["require-all"] ?? false,
    settings: settingsOf(values.settings === undefined ? {} : await readSettingsFile(resolve(cwd, values.settings))),
  };
}

function parse(args: string[]) {
  try {
    return parseArgs({
      args,
      allowPositionals: true,
      strict: true,
      options: {
        trust: { type: "boolean" },
        format: { type: "string" },
        "fail-on": { type: "string" },
        settings: { type: "string" },
        root: { type: "string" },
        "max-files": { type: "string" },
        "allow-roxen": { type: "boolean" },
        "require-all": { type: "boolean" },
      },
    });
  } catch (error) {
    throw new CannotCheck((error as Error).message);
  }
}

function oneOf<T extends string>(name: string, value: string, accepted: readonly T[]): T {
  const found = accepted.find((candidate) => candidate === value);
  if (found === undefined) throw new CannotCheck(`--${name} is "${value}". Accepted: ${accepted.join(", ")}.`);
  return found;
}

function count(name: string, value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^[1-9]\d{0,8}$/.test(value)) throw new CannotCheck(`--${name} is "${value}". Accepted: a number from 1.`);
  return Number(value);
}

/** The settings of an editor, with what a check that runs once needs in place of what someone who types needs. */
function settingsOf(ofFile: Partial<Settings>): Settings {
  return {
    ...DEFAULT_SETTINGS,
    // Somebody waits for this process, and nobody types meanwhile.
    workerNiceValue: 0,
    workerRequestTimeoutMs: COMPILE_MS_MAX,
    ...ofFile,
    pikeBinaryPath: ofFile.pikeBinaryPath || process.env.PIKE_BINARY || DEFAULT_SETTINGS.pikeBinaryPath,
    // The check says when to compile, and which files to read.
    diagnosticMode: "saveOnly",
    indexingMode: "openFiles",
    // The messages go to the user's own terminal.
    logPathRedactionEnabled: false,
  };
}

/**
 * The settings in a JSON file, which can be the `.vscode/settings.json` of a
 * project. A name or a value that means nothing stops the check: a gate with a
 * misspelt severity would let through what it is there to stop.
 */
async function readSettingsFile(path: string): Promise<Partial<Settings>> {
  let content: unknown;
  try {
    content = JSON.parse((await readRegularFile(path, SETTINGS_BYTES_MAX)).toString("utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new CannotCheck(`--settings: cannot read ${path} as JSON (comments are not JSON): ${(error as Error).message}`);
  }
  if (typeof content !== "object" || content === null || Array.isArray(content)) {
    throw new CannotCheck(`--settings: ${path} must hold a JSON object.`);
  }
  const { values, problems } = readSettings(withoutOtherTools(content), "settings");
  if (problems.length > 0) throw new CannotCheck(`--settings: ${path}\n  ${problems.join("\n  ")}`);
  return values;
}

/** VS Code keeps the settings of every extension in one file, each with a dot in its name or for one language. */
function withoutOtherTools(content: object): Record<string, unknown> {
  const isOther = (name: string): boolean =>
    name.startsWith("[") || (name.includes(".") && !/^(?:pike|languageServer|roxen)\./.test(name));
  return Object.fromEntries(Object.entries(content).filter(([name]) => !isOther(name)));
}

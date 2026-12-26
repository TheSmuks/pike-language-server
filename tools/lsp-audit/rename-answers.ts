/**
 * What the server answers to a rename, asked at every name of a workspace: at
 * declarations and at uses, in each server state.
 *
 * The first query about a name indexes the files that spell it, and the second
 * finds them indexed. So a small workspace gets a fresh server for each name of
 * each file; a large one a server per file, which its first questions find
 * cold, and a process per state.
 *
 * Usage, for one state: bun tools/lsp-audit/rename-answers.ts --root dir --state later
 *          --out answers.json [--server server.mjs]
 */

import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { initParser } from "../../server/src/parser";
import { flag, readWorkspace, sessionsIn, SERVER_STATES, useOwnCache, type AuditSession, type Location, type Position, type Range,
  type ServerState, type Workspace } from "./audit-session";
import type { Failures } from "./known-failures";
import { derivePositions, lexicalIdentifiers } from "./positions";

/** A name no swept file uses. */
export const NEW_NAME = "zqRenamed";

export interface TextEdit { range: Range; newText: string }

/** One answer: the edits by file, or why there are none. */
export interface RenameAnswer {
  /** `file:line:column:name`, 1-based: where it was asked. */
  key: string;
  name: string;
  edits: ReadonlyMap<string, TextEdit[]>;
  refusal: string | null;
  /** The places Find References lists; null when it was not asked. */
  listed: ReadonlySet<string> | null;
}

export type StateAnswers = ReadonlyMap<string, RenameAnswer>;

/**
 * Every reason the server gives for a refusal. Anything else, a timeout or "no
 * renamable symbol", tells a user nothing and counts as a failure. So does "The
 * files were changing": nothing changes them in a sweep.
 */
const REASONS = [
  /is the name of a file/, /registered with add_constant/, /declared outside the workspace/, /Pike itself calls/,
  /overrides the one in/, /is a getter, a setter or an operator/, /may name this/,
  /in code that could not be read/, /is a builtin of Pike/, /is a keyword of Pike/, /declares no/, /Nothing here declares/,
  /has a type that is not known/, /looks its members up by name/, /is how Pike code names/, /is too deep to follow/, /can be the one or the other there/, /Choose another name\.$/,
];

export function isExplained(refusal: string): boolean {
  return REASONS.some(reason => reason.test(refusal));
}

export const placeKey = (file: string, { line, character }: Position): string => `${file}:${line + 1}:${character + 1}`;

/** What stands before a word that names a directive, or is text to one. */
const DIRECTIVE = /^\s*#\s*(?:(?:include|charset|pragma|pike|error|warning|string|require)\b.*)?$/;

/** Every name outside comments, strings and directives. */
export function namesIn(workspace: Workspace, file: string): Array<{ name: string; at: Position }> {
  const text = workspace.texts.get(file) ?? "";
  const lines = text.split("\n");
  // Name by name, each from the top.
  return derivePositions(text, [...new Set(lexicalIdentifiers(text))], Number.MAX_SAFE_INTEGER)
    .filter(({ line, character }) => !DIRECTIVE.test(lines[line].slice(0, character)))
    .map(({ symbol, line, character }) => ({ name: symbol, at: { line, character } }));
}

export async function askForRename(
  session: AuditSession, file: string, name: string, at: Position, newName = NEW_NAME,
): Promise<RenameAnswer> {
  const edits = new Map<string, TextEdit[]>();
  let refusal: string | null = null;
  try {
    const result = await session.request("textDocument/rename", file, { position: at, newName }) as
      { changes?: Record<string, TextEdit[]> } | null;
    for (const [uri, list] of Object.entries(result?.changes ?? {})) edits.set(session.fileOf(uri) ?? uri, list);
    if (edits.size === 0) refusal = "no edits";
  } catch (error) {
    refusal = error instanceof Error ? error.message : String(error);
  }
  return { key: `${placeKey(file, at)}:${name}`, name, edits, refusal, listed: null };
}

async function askForReferences(session: AuditSession, file: string, at: Position): Promise<Set<string>> {
  const found = await session.request("textDocument/references", file, {
    position: at, context: { includeDeclaration: true },
  }) as Location[] | null;
  return new Set((found ?? []).map(({ uri, range }) => placeKey(session.fileOf(uri) ?? uri, range.start)));
}

/** Ask for a rename at every name. References are asked with every file open: the other sweep asks for them in each state. */
export async function askForRenames(
  workspace: Workspace, state: ServerState, options: { serverPath?: string; isFreshPerName: boolean },
): Promise<StateAnswers> {
  const answers = new Map<string, RenameAnswer>();
  const sessions = await sessionsIn(state, workspace, options.serverPath);
  try {
    for (const file of workspace.texts.keys()) {
      const names = namesIn(workspace, file);
      let session = names.length > 0 ? await sessions.open(file) : null;
      for (const [index, { name, at }] of names.entries()) {
        if (!session) break;
        if (options.isFreshPerName && state !== "open" && index > 0 && names[index - 1].name !== name) {
          await session.close();
          session = await sessions.open(file);
        }
        const answer = await askForRename(session, file, name, at);
        const listed = state === "open" && answer.refusal === null ? await askForReferences(session, file, at) : null;
        answers.set(answer.key, { ...answer, listed });
      }
      await session?.close();
    }
  } finally {
    await sessions.dispose();
  }
  return answers;
}

/** New names that a fixture has rename asked for, by the place of the old one: `[{ "at": "main.pike:1:5", "to": "tool" }]`. */
const NEW_NAMES_FILE = "new-names.json";

export interface NewNameAnswer extends RenameAnswer { newName: string }

/** What each state says to the new names of a fixture, each from a server that was asked nothing before. */
export async function askForNewNames(workspace: Workspace, serverPath?: string): Promise<Record<ServerState, NewNameAnswer[]>> {
  const answers: Record<ServerState, NewNameAnswer[]> = { open: [], first: [], later: [] };
  const path = join(workspace.root, NEW_NAMES_FILE);
  if (!existsSync(path)) return answers;
  const wanted = (JSON.parse(readFileSync(path, "utf8")) as Array<{ at: string; to: string }>).map(({ at, to }) => {
    const [file, line, character] = at.split(":");
    const position = { line: Number(line) - 1, character: Number(character) - 1 };
    const name = namesIn(workspace, file).find(({ at: place }) => place.line === position.line && place.character === position.character)?.name;
    if (name === undefined) throw new Error(`${path}: no name at ${at}`);
    return { file, position, name, to };
  });
  for (const state of SERVER_STATES) {
    const sessions = await sessionsIn(state, workspace, serverPath);
    try {
      for (const { file, position, name, to } of wanted) {
        const session = await sessions.open(file);
        const answer = await askForRename(session, file, name, position, to);
        await session.close();
        answers[state].push({ ...answer, key: `${answer.key} to ${to}`, newName: to });
      }
    } finally {
      await sessions.dispose();
    }
  }
  return answers;
}

/** Every state, one after the other: for a small workspace. */
export async function askInEveryState(workspace: Workspace, serverPath?: string): Promise<Record<ServerState, StateAnswers>> {
  const answers = {} as Record<ServerState, StateAnswers>;
  for (const state of SERVER_STATES) answers[state] = await askForRenames(workspace, state, { serverPath, isFreshPerName: true });
  return answers;
}

/** Every state at once, each in a process with a cache of its own. */
export async function askInProcesses(root: string, serverPath?: string): Promise<Record<ServerState, StateAnswers>> {
  const directory = mkdtempSync(join(tmpdir(), "pike-rename-answers-"));
  const server = serverPath ? ["--server", serverPath] : [];
  const asked = SERVER_STATES.map(async (state) => {
    // Bun 1.3 spins when it writes this much to a pipe.
    const out = join(directory, `${state}.json`);
    await promisify(execFile)(process.execPath, [import.meta.path, "--root", root, "--state", state, "--out", out, ...server], { env: process.env });
    const rows = JSON.parse(readFileSync(out, "utf8")) as Array<
      Omit<RenameAnswer, "edits" | "listed"> & { edits: [string, TextEdit[]][]; listed: string[] | null }>;
    return [state, new Map(rows.map(row =>
      [row.key, { ...row, edits: new Map(row.edits), listed: row.listed && new Set(row.listed) }]))] as const;
  });
  try {
    return Object.fromEntries(await Promise.all(asked)) as unknown as Record<ServerState, StateAnswers>;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** The places an answer edits, in order; the same for two answers that do the same. */
export function editedPlaces({ edits }: RenameAnswer): string[] {
  return [...edits].flatMap(([file, list]) => list.map(edit => placeKey(file, edit.range.start))).sort();
}

export const said = (answer: RenameAnswer): string => answer.refusal ?? `edits ${editedPlaces(answer).join(" ")}`;

/**
 * Where two answers that should be the same are not: rename and references, two
 * places that one rename edits, two server states.
 */
export function disagreements(answers: Record<ServerState, StateAnswers>): Failures {
  const found: Failures = {};
  for (const [key, answer] of answers.open) {
    for (const state of ["first", "later"] as const) {
      const other = answers[state].get(key);
      if (other && said(other) !== said(answer)) found[`${key} ${state}`] = `${said(other)}; with every file open: ${said(answer)}`;
    }
    const edited = editedPlaces(answer);
    const onlyListed = [...answer.listed ?? []].filter(place => !edited.includes(place));
    const onlyEdited = edited.filter(place => answer.listed?.has(place) === false);
    if (onlyListed.length + onlyEdited.length > 0) {
      found[key] = `only in references: ${onlyListed.join(" ") || "-"}; only in rename: ${onlyEdited.join(" ") || "-"}`;
    }
    for (const place of edited) {
      const there = answers.open.get(`${place}:${answer.name}`);
      if (there && said(there) !== said(answer)) found[`${key} from ${place}`] = `${said(there)}; there: ${said(answer)}`;
    }
  }
  return found;
}

/**
 * A refusal that names a file of Pike's library, without where Pike is installed:
 * `/usr/local/pike/8.0.1116/lib/` here, `/home/runner/.pike/pike/8.0.1116/lib/` in CI.
 * The lists of known refusals are compared word for word on both.
 */
export function withoutPikeHome(refusal: string): string {
  return refusal.replace(/ in \/.*\/lib\/(?=master\.pike|modules\/)/, " in <pike>/lib/");
}

/** Refusals by file, name and reason, at the first place they were given. */
export function refusals(answers: Record<ServerState, StateAnswers>): { refused: Failures; unexplained: Failures } {
  const refused: Failures = {};
  const unexplained: Failures = {};
  const seen = new Set<string>();
  for (const state of SERVER_STATES) {
    for (const { key, name, refusal } of answers[state].values()) {
      if (refusal === null) continue;
      const kind = `${key.replace(/:\d+:\d+:[^:]*$/, "")} ${name} ${refusal}`;
      if (seen.has(kind)) continue;
      seen.add(kind);
      (isExplained(refusal) ? refused : unexplained)[state === "open" ? key : `${key} ${state}`] = withoutPikeHome(refusal);
    }
  }
  return { refused, unexplained };
}


if (import.meta.main) {
  useOwnCache();
  await initParser();
  const state = SERVER_STATES.find(each => each === flag("state"));
  const root = flag("root");
  const out = flag("out");
  if (!state || !root || !out) throw new Error("--root, --state and --out are required");
  const answers = await askForRenames(readWorkspace(root), state, { serverPath: flag("server"), isFreshPerName: false });
  const rows = [...answers.values()].map(answer => (
    { ...answer, edits: [...answer.edits], listed: answer.listed && [...answer.listed] }));
  writeFileSync(out, JSON.stringify(rows));
  process.exit(0);
}

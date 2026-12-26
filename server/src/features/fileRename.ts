/**
 * Renaming a file updates the lines that name it (ADR 0066).
 *
 * The editor asks before it renames, and applies the edits first. It renames
 * the file whatever the answer is. So every line that names the file is edited,
 * and a message says where one could be that the server is not sure of; or none
 * is, and the message says why.
 */

import { statSync } from "node:fs";
import { basename, dirname, extname, sep } from "node:path";
import {
  CancellationTokenSource, MessageType, ShowMessageNotification, WillRenameFilesRequest,
  type CancellationToken, type Connection, type FileRename, type WorkspaceEdit,
} from "vscode-languageserver/node";
import type { NavigationContext } from "./navigationHandler";
import type { WorkspaceIndex } from "./workspaceIndex";
import { workspaceFiles } from "./backgroundIndex";
import { mentionsOf, namesFile, placesOf, shownDoubts, textsOf, type WorkspaceTexts } from "./fileMentions";
import { prepareNameQuery } from "./globalQueryPrep";
import { hasWord } from "./identifierText";
import { fileOfOneFolder } from "./meaningByFolder";
import { newFileNameRefusal, newPlaceRefusal } from "./newFileNameRefusal";
import { namesBeside } from "./pathsInText";
import { buildWorkspaceEdit } from "./rename";
import { placeOfUse } from "./renameRefusal";
import { misspelledPlace, type Spelling } from "./renameText";
import { mayHide, stringLiterals } from "./stringLiterals";
import { FILES_CHANGING, fromSteadyTables, withSweepableIndex } from "./restoreLiveEntries";
import { RequestTurn } from "../util/requestTurn";
import { logInfo } from "../util/errorLog";
import { normalizeUri, uriToPath } from "../util/uri";
import { isInside } from "../util/workspaceFolders";

/** The editor waits for the answer before it renames the file. */
export const FILE_RENAME_MS_MAX = 15_000;

type Plan = { kind: "none" } | { kind: "declined"; reason: string; isNamed: boolean } |
  /** With what to say of the places that nobody can decide, if there are any. */
  { kind: "edits"; places: Spelling[]; doubt: string | null };
interface PathChange { from: string; to: string }

const NONE: Plan = { kind: "none" };
const stemOf = (path: string): string => basename(path, extname(path));

export function registerFileRenameHandler(connection: Connection, ctx: NavigationContext): void {
  connection.onRequest(WillRenameFilesRequest.type, async ({ files }, token: CancellationToken) =>
    await willRenameFiles(ctx, files, token, AbortSignal.timeout(FILE_RENAME_MS_MAX)));
}

/** The edits for a rename of files, or null after a message where there is something to say. */
export async function willRenameFiles(
  ctx: NavigationContext, files: readonly FileRename[], token: CancellationToken, limit: AbortSignal,
): Promise<WorkspaceEdit | null> {
  const changes = files.map(({ oldUri, newUri }) => ({ from: pathOf(oldUri), to: pathOf(newUri) })).filter(({ from, to }) => from !== to);
  if (changes.length === 0 || token.isCancellationRequested) return null;
  const search = new CancellationTokenSource();
  const late = new Promise<Plan>((resolve) => {
    const stop = (): void => {
      search.cancel();
      resolve({ kind: "declined", reason: "Finding them took too long.", isNamed: true });
    };
    if (limit.aborted) stop();
    limit.addEventListener("abort", stop, { once: true });
  });
  const cancelled = new Promise<Plan>((resolve) => token.onCancellationRequested(() => {
    search.cancel();
    resolve(NONE);
  }));
  // What was stopped may still be reading: demotion is held until it ends.
  const plan = withSweepableIndex(ctx, async () => await planFileRename(ctx, changes, search.token)).catch((error: unknown): Plan => {
    if (search.token.isCancellationRequested) return NONE;
    throw error;
  });
  const answer = await Promise.race([late, cancelled, plan]);
  const renamed = changes.length === 1 ? basename(changes[0].from) : `${basename(changes[0].from)} and ${changes.length - 1} more`;
  if (answer.kind === "declined") {
    await warn(ctx.connection, `${answer.isNamed ? `The lines that name ${renamed} were not updated.` : `Renaming ${renamed} can break programs.`} ${answer.reason}`);
  }
  if (answer.kind !== "edits") return null;
  const isSure = answer.places.length > 0;
  if (answer.doubt !== null) await warn(ctx.connection, `Lines that may name ${renamed}${isSure ? " too" : ""} were not updated. ${answer.doubt}`);
  if (!isSure) return null;
  return buildWorkspaceEdit(answer.places.map(place => ({ ...place, length: stemOf(changes[0].from).length })), stemOf(changes[0].to));
}

/** A folder ends with a slash in some clients. */
function pathOf(uri: string): string {
  const path = uriToPath(uri);
  return path.endsWith(sep) ? path.slice(0, -1) : path;
}

async function warn(connection: Connection, message: string): Promise<void> {
  await connection.sendNotification(ShowMessageNotification.type, { type: MessageType.Warning, message });
}

// ---------------------------------------------------------------------------
// What to do
// ---------------------------------------------------------------------------

async function planFileRename(ctx: NavigationContext, changes: readonly PathChange[], token: CancellationToken): Promise<Plan> {
  await ctx.beforeRequest?.();
  for (const { from, to } of changes) {
    const reason = outOfScope(from, to, changes.length);
    if (reason === null) return await planPlainRename(ctx, { from, to }, token);
    for (const name of new Set([nameInCode(from), stemOf(from), stemOf(to)])) if (!await prepareNameQuery(ctx, name, token)) return NONE;
    if (await isNamed(ctx.index, await textsOf(ctx.index), from, to, token)) return { kind: "declined", reason, isNamed: true };
  }
  for (const { from, to } of changes) {
    const reason = basename(to) === "module.pmod" ? OF_FOLDER : await newPlaceRefusal({ index: ctx.index, texts: await textsOf(ctx.index), from, to }, token);
    if (reason !== null) return { kind: "declined", reason, isNamed: false };
  }
  return NONE;
}

async function planPlainRename(ctx: NavigationContext, { from, to }: PathChange, token: CancellationToken): Promise<Plan> {
  return await fromSteadyTables<Plan>(
    token,
    () => prepareNameQuery(ctx, stemOf(from), token, stemOf(to)),
    steady => planFromTables(ctx, { from, to }, steady),
    () => ({ kind: "declined", reason: FILES_CHANGING, isNamed: true }),
  ) ?? NONE;
}

async function planFromTables(ctx: NavigationContext, { from, to }: PathChange, token: CancellationToken): Promise<Plan> {
  const { index } = ctx;
  const texts = await textsOf(index);
  const mentions = await mentionsOf(index, texts, from, token);
  const places = placesOf(mentions);
  const isNamed = namesFile(mentions);
  const reason = await newFileNameRefusal({ index, texts, from, to, mentions }, token) ??
    (isNamed ? await fileOfOneFolder(index, normalizeUri(index.filesOnDisk.uriOf(from)), token) : null) ?? await unwritable(index, stemOf(from), places);
  if (reason !== null) return { kind: "declined", reason, isNamed };
  if (!isNamed) return NONE;
  const doubt = mentions.doubts.length > 0 ? shownDoubts(index, mentions.doubts) : null;
  if (doubt?.all) logInfo(ctx.connection, `Lines that may name ${basename(from)}: ${doubt.all}`);
  return { kind: "edits", places, doubt: doubt?.message ?? null };
}

/** A place that is not the server's to edit: in a file outside the workspace, or one that the settings leave out. */
async function unwritable(index: WorkspaceIndex, name: string, places: readonly Spelling[]): Promise<string | null> {
  const files = new Set((await workspaceFiles(index)).map(path => index.filesOnDisk.uriOf(path)));
  const outside = places.find(({ uri }) => !files.has(uri));
  if (outside) return `${placeOfUse(index, outside.uri, outside)} names it, in a file that is not one of the workspace's or that the settings leave out.`;
  const misspelled = await misspelledPlace(index, name, places);
  return misspelled && `${placeOfUse(index, misspelled.uri, misspelled)} names it in a way that the server cannot edit.`;
}

const OF_FOLDER = "A module.pmod has the name of its folder.";

/** Why the server does not work out what the rename needs, or null for one file that gets another name in its place. */
function outOfScope(from: string, to: string, count: number): string | null {
  if (count > 1) return "The server updates them for one file at a time.";
  if (isDirectory(from)) return "The server does not update them for a module that is a folder.";
  if (dirname(from) !== dirname(to)) return "The server does not update them for a file that moves to another folder.";
  if (extname(from) !== extname(to)) return "The server does not update them for a file that gets another extension.";
  if (stemOf(from) === "module" || stemOf(to) === "module") {
    return /\.pmod$/.test(from) ? OF_FOLDER : null;
  }
  return null;
}

function isDirectory(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
}

/** A module.pmod has the name of its folder. */
function nameInCode(path: string): string {
  return basename(path) === "module.pmod" ? stemOf(dirname(path)) : stemOf(path);
}

/** Does something name the file or folder, or the file something beside it that it would no longer find? */
async function isNamed(index: WorkspaceIndex, texts: WorkspaceTexts, from: string, to: string, token: CancellationToken): Promise<boolean> {
  if (isDirectory(from)) return await isFolderNamed(texts, from, token) || (dirname(from) !== dirname(to) && await namesOutside(texts, from, token));
  if (basename(from) === "module.pmod" && await isFolderNamed(texts, dirname(from), token)) return true;
  if (namesFile(await mentionsOf(index, texts, from, token))) return true;
  if (dirname(from) === dirname(to)) return false;
  return namesBeside(await texts.sourceOf(index.filesOnDisk.uriOf(from)));
}

/** Does a file spell the name of a module folder, in code or in a string? There are no edits, so spelling will do. */
async function isFolderNamed(texts: WorkspaceTexts, folder: string, token: CancellationToken): Promise<boolean> {
  const name = stemOf(folder);
  const turn = new RequestTurn(token);
  for (const file of texts.files) {
    await turn.next();
    const source = await texts.sourceOf(file);
    if (hasWord(source.code, name) || source.stringsWith(name).length > 0 || mayHide(source.text, name)) return true;
  }
  return false;
}

/** Does a file in a folder name something by the way out of it: `inherit "../base.pike"`? */
async function namesOutside(texts: WorkspaceTexts, folder: string, token: CancellationToken): Promise<boolean> {
  const turn = new RequestTurn(token);
  for (const file of texts.files) {
    await turn.next();
    if (!isInside(folder, uriToPath(file))) continue;
    const source = await texts.sourceOf(file);
    // Bounded: each string is a part of the text.
    for (const { value } of stringLiterals(source)) if (/(?:^|\/)\.\.(?:\/|$)/.test(value)) return true;
  }
  return false;
}

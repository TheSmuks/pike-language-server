/**
 * Renaming a file updates the lines that name it (ADR 0066).
 *
 * The editor asks before it renames, and applies the edits first. It renames
 * the file whatever the answer is, so there are edits for every line that
 * names the file, or none and a message that says why.
 */

import { statSync } from "node:fs";
import { basename, dirname, extname, sep } from "node:path";
import {
  CancellationTokenSource, MessageType, ShowMessageNotification, WillRenameFilesRequest,
  type CancellationToken, type Connection, type FileRename, type WorkspaceEdit,
} from "vscode-languageserver/node";
import type { NavigationContext } from "./navigationHandler";
import type { WorkspaceIndex } from "./workspaceIndex";
import { readDocument } from "./accessResolver";
import { workspaceFiles } from "./backgroundIndex";
import { filesOf, mentionsOf, namesFile, placesOf } from "./fileMentions";
import { prepareNameQuery } from "./globalQueryPrep";
import { hasWord } from "./identifierText";
import { fileOfOneFolder } from "./meaningByFolder";
import { newFileNameRefusal } from "./newFileNameRefusal";
import { namesBeside } from "./pathsInText";
import { receiverSourceOf } from "./receiverText";
import { buildWorkspaceEdit } from "./rename";
import { placeOfUse } from "./renameRefusal";
import { misspelledPlace, type Spelling } from "./renameText";
import { withSweepableIndex } from "./restoreLiveEntries";
import { normalizeUri, uriToPath } from "../util/uri";
import { isInside } from "../util/workspaceFolders";

/** The editor waits for the answer before it renames the file. */
export const FILE_RENAME_MS_MAX = 15_000;

type Plan = { kind: "none" } | { kind: "declined"; reason: string; isNamed: boolean } | { kind: "edits"; places: Spelling[] };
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
  if (answer.kind === "edits") return buildWorkspaceEdit(answer.places.map(place => ({ ...place, length: stemOf(changes[0].from).length })), stemOf(changes[0].to));
  if (answer.kind === "declined") await tellDeclined(ctx.connection, changes, answer);
  return null;
}

/** A folder ends with a slash in some clients. */
function pathOf(uri: string): string {
  const path = uriToPath(uri);
  return path.endsWith(sep) ? path.slice(0, -1) : path;
}

async function tellDeclined(connection: Connection, [{ from }, ...others]: PathChange[], { reason, isNamed }: Extract<Plan, { kind: "declined" }>): Promise<void> {
  const renamed = others.length === 0 ? basename(from) : `${basename(from)} and ${others.length} more`;
  await connection.sendNotification(ShowMessageNotification.type, {
    type: MessageType.Warning,
    message: `${isNamed ? `The lines that name ${renamed} were not updated.` : `Renaming ${renamed} can break programs.`} ${reason}`,
  });
}

// ---------------------------------------------------------------------------
// What to do
// ---------------------------------------------------------------------------

async function planFileRename(ctx: NavigationContext, changes: readonly PathChange[], token: CancellationToken): Promise<Plan> {
  await ctx.beforeRequest?.();
  for (const { from, to } of changes) {
    const reason = outOfScope(from, to, changes.length);
    if (reason === null) return await planPlainRename(ctx, { from, to }, token);
    if (!await prepareNameQuery(ctx, nameInCode(from), token)) return NONE;
    if (await isNamed(ctx.index, from, to, token)) return { kind: "declined", reason, isNamed: true };
  }
  return NONE;
}

async function planPlainRename(ctx: NavigationContext, { from, to }: PathChange, token: CancellationToken): Promise<Plan> {
  const { index } = ctx;
  if (!await prepareNameQuery(ctx, stemOf(from), token, stemOf(to))) return NONE;
  const mentions = await mentionsOf(index, from, token);
  const places = placesOf(mentions);
  const isNamed = namesFile(mentions);
  const reason = mentions.doubt ?? await newFileNameRefusal({ index, from, to, mentions }, token) ??
    (isNamed ? await fileOfOneFolder(index, normalizeUri(index.filesOnDisk.uriOf(from))) : null) ?? await unwritable(index, stemOf(from), places);
  if (reason !== null) return { kind: "declined", reason, isNamed };
  return isNamed ? { kind: "edits", places } : NONE;
}

/** A place that is not the server's to edit: in a file outside the workspace, or one that the settings leave out. */
async function unwritable(index: WorkspaceIndex, name: string, places: readonly Spelling[]): Promise<string | null> {
  const files = new Set((await workspaceFiles(index)).map(path => index.filesOnDisk.uriOf(path)));
  const outside = places.find(({ uri }) => !files.has(uri));
  if (outside) return `${placeOfUse(index, outside.uri, outside)} names it, in a file that is not one of the workspace's or that the settings leave out.`;
  const misspelled = await misspelledPlace(index, name, places);
  return misspelled && `${placeOfUse(index, misspelled.uri, misspelled)} names it in a way that the server cannot edit.`;
}

/** Why the server does not work out what the rename needs, or null for one file that gets another name in its place. */
function outOfScope(from: string, to: string, count: number): string | null {
  if (count > 1) return "The server updates them for one file at a time.";
  if (isDirectory(from)) return "The server does not update them for a module that is a folder.";
  if (dirname(from) !== dirname(to)) return "The server does not update them for a file that moves to another folder.";
  if (extname(from) !== extname(to)) return "The server does not update them for a file that gets another extension.";
  if (stemOf(from) === "module" || stemOf(to) === "module") {
    return /\.pmod$/.test(from) ? "A module.pmod has the name of its folder." : null;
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
async function isNamed(index: WorkspaceIndex, from: string, to: string, token: CancellationToken): Promise<boolean> {
  if (isDirectory(from)) return await isFolderNamed(index, from);
  if (basename(from) === "module.pmod") return await isFolderNamed(index, dirname(from));
  if (namesFile(await mentionsOf(index, from, token))) return true;
  if (dirname(from) === dirname(to)) return false;
  const uri = index.filesOnDisk.uriOf(from);
  return namesBeside(receiverSourceOf(uri, await readDocument(index, uri) ?? ""));
}

/** Does a file outside a module folder spell its name, in code or in a string? There are no edits, so spelling will do. */
async function isFolderNamed(index: WorkspaceIndex, folder: string): Promise<boolean> {
  const name = stemOf(folder);
  for (const file of filesOf(index)) {
    if (isInside(folder, uriToPath(file))) continue;
    const source = receiverSourceOf(file, await readDocument(index, file) ?? "");
    if (hasWord(source.code, name) || source.stringsWith(name).length > 0) return true;
  }
  return false;
}

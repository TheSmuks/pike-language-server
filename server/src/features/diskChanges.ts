/**
 * Files that changed outside the editor.
 *
 * The answers about a file also hold what it inherits and includes. So a file
 * that changed takes with it every file that depends on it, through however
 * many others, and one that appears takes those that name it in vain.
 */

import type { ServerContext } from "../serverContext";
import { getSymbolTable } from "../serverContext";
import { deleteTree } from "../parser";
import { refreshRoxenActivation } from "../serverDocumentHandler";
import { hasWord } from "./identifierText";
import { orderDependenciesFirst } from "./openDocumentRepair";
import { clearRoxenActivationCache } from "./roxenActivation";

export interface DiskChanges {
  /** New files, and files with new text. */
  written: string[];
  /** Files and folders that are gone. */
  deleted: string[];
  /** Files and folders that were not there. Also in `written` when they are files. */
  created: string[];
}

export async function applyDiskChanges(ctx: ServerContext, changes: DiskChanges): Promise<void> {
  const { index } = ctx;
  // Written and deleted in one batch: a program that saves by replacing the file.
  const deleted = withFilesInFolders(ctx, changes.deleted).filter((uri) => !changes.written.includes(uri));
  // Which file a name leads to is remembered, also that it leads nowhere. Files that only appeared can be meant by
  // their names alone. A table whose names are forgotten counts as changed, so the next key would rebuild every one.
  const isOnlyNew = deleted.length === 0 && changes.written.length === 0;
  if (deleted.length > 0 || changes.created.length > 0) index.forgetResolvedNames(isOnlyNew ? changes.created.flatMap(namesOfPath) : undefined);

  const changed = new Set([...changes.written, ...deleted]);
  // Who found each new file already learns nothing from it: a document made just now is told of when it opens.
  const finders = changes.created.map((uri) => index.getDependents(uri));
  const naming = [...filesNaming(ctx, changes.created), ...openDocumentsNaming(ctx, [...changes.created, ...deleted])]
    .filter((uri) => deleted.length > 0 || !finders.every((found) => found.has(uri)));
  const dependents = new Set([...naming, ...allDependents(ctx, [...changed, ...naming])]);
  for (const uri of changed) forgetFile(ctx, uri);
  for (const uri of deleted) {
    deleteTree(uri);
    ctx.diagnosticManager.onDidClose(uri);
  }
  ctx.workspaceCheck.changed();
  // Workspace symbols and references scan again for files the index lacks.
  index.invalidateGlobalPrep();

  for (const uri of dependents) {
    index.invalidate(uri);
    // The compiler's verdict was about the old file. The documentation stays:
    // it comes from the dependent's own text.
    ctx.pikeCache.delete(uri);
  }
  await rebuildOpenDocuments(ctx, new Set([...changes.written, ...dependents]));
  for (const uri of dependents) {
    if (ctx.documents.get(uri)) ctx.diagnosticManager.onDidChange(uri);
  }
  if (dependents.size > 0) refreshSemanticTokens(ctx);
  // Only a program carries a marker, and a folder may hold one.
  if ([...changes.written, ...changes.deleted].some((uri) => !/\.(?:h|inc)$/.test(uri))) await refreshRoxenFiles(ctx);
}

/** Whether an open document lies beside Roxen code can change with its folder. */
async function refreshRoxenFiles(ctx: ServerContext): Promise<void> {
  clearRoxenActivationCache();
  for (const doc of ctx.documents.all()) {
    const wasActive = ctx.roxenActive.get(doc.uri) === true;
    await refreshRoxenActivation(ctx, doc);
    if (ctx.roxenActive.get(doc.uri) === wasActive) continue;
    // What is shown of the compiler's messages depends on it.
    ctx.pikeCache.delete(doc.uri);
    ctx.diagnosticManager.onDidChange(doc.uri);
  }
}

/** With every indexed file in a folder of the list: the event names the folder only. */
function withFilesInFolders(ctx: ServerContext, uris: string[]): string[] {
  const folders = uris.filter((uri) => !ctx.index.getFile(uri)).map((uri) => `${uri.replace(/\/$/, "")}/`);
  if (folders.length === 0) return uris;
  return [...uris, ...ctx.index.getAllUris().filter((uri) => folders.some((folder) => uri.startsWith(folder)))];
}

/** Every file that depends on one of `uris`, directly or not. Bounded: each is visited once. */
function allDependents(ctx: ServerContext, uris: string[]): Set<string> {
  const found = new Set<string>();
  const queue = [...uris];
  for (let next = 0; next < queue.length; next++) {
    for (const dependent of ctx.index.getDependents(queue[next])) {
      if (found.has(dependent)) continue;
      found.add(dependent);
      queue.push(dependent);
    }
  }
  return found;
}

/**
 * The files with an include, inherit or import that may mean one of `created`.
 * By the last part of the name, so some that mean another file are read again.
 */
function filesNaming(ctx: ServerContext, created: string[]): string[] {
  if (created.length === 0) return [];
  const names = new Set(created.flatMap(namesOfPath));
  return ctx.index.getAllEntries().filter(({ symbolTable }) => symbolTable?.declarations.some(({ kind, name }) => {
    if (kind !== "include" && kind !== "inherit" && kind !== "import") return false;
    const last = name.replace(/["<>]/g, "").split("/").pop() ?? "";
    return names.has(last) || last.split(".").some((part) => names.has(part));
  })).map(({ uri }) => uri);
}

/**
 * The open documents that have the name of a file that came or went. `Dog()` in
 * code is `Dog.pike` on the module path, and no dependency says so.
 */
function openDocumentsNaming(ctx: ServerContext, uris: string[]): string[] {
  const names = [...new Set(uris.flatMap(namesOfPath))];
  return ctx.documents.all().filter((doc) => names.some((name) => hasWord(doc.getText(), name))).map(({ uri }) => uri);
}

/** `defs.h` and `defs`; the folder's names too for what a module folder holds. */
function namesOfPath(uri: string): string[] {
  const parts = decodeURIComponent(uri).replace(/\/$/, "").split("/");
  return parts.slice(-2).flatMap((part, index, { length }) => {
    if (index < length - 1 && !part.endsWith(".pmod")) return [];
    return [part, part.replace(/\.[^.]*$/, "")];
  });
}

function forgetFile(ctx: ServerContext, uri: string): void {
  ctx.index.removeFile(uri);
  ctx.pikeCache.delete(uri);
  // An open file's documentation comes from its text in the editor, on open and on save.
  if (!ctx.documents.get(uri)) ctx.autodocCache.delete(uri);
}

/**
 * Give the open documents among `emptied` their tables back.
 *
 * What stands between a changed file and an open document comes first: a table
 * is wired against the tables of its dependencies, and one that is missing is
 * left out for good. Files that no open document needs wait for a query.
 */
async function rebuildOpenDocuments(ctx: ServerContext, emptied: Set<string>): Promise<void> {
  const open = [...emptied].filter((uri) => ctx.documents.get(uri));
  const forward = new Map<string, string[]>();
  for (const uri of emptied) {
    for (const dependent of ctx.index.getDependents(uri)) forward.set(dependent, [...forward.get(dependent) ?? [], uri]);
  }
  for (const uri of orderDependenciesFirst(open, (from) => forward.get(from) ?? [])) {
    if (ctx.documents.get(uri)) await getSymbolTable(ctx, uri);
    else await ctx.index.getOrIndexSymbolTable(uri);
  }
}

function refreshSemanticTokens(ctx: ServerContext): void {
  if (!ctx.clientFeatures.semanticTokensRefresh) return;
  try {
    ctx.connection.languages.semanticTokens.refresh();
  } catch {
    // Connection may be closed during teardown
  }
}

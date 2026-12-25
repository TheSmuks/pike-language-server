/**
 * Completion after `->` and `.`: the members of whatever the receiver can be.
 *
 * The receiver is typed by the engine Go to Definition and hover use, so
 * completion offers what they find (#280).
 */

import type { CompletionItem } from "vscode-languageserver/node";
import { CompletionItemKind } from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import type { Node } from "web-tree-sitter";
import { buildSymbolTable, type Location, type SymbolTable } from "./symbolTable";
import type { CompletionContext } from "./completionTrigger";
import { compilerMembers, type CompletedFile, type Receiver } from "./completion-compiler";
import { finishedSource, type MemberAccess } from "./completionReceiver";
import { declToCompletionItem } from "./completion-items";
import { getStdlibTopLevel } from "./completion-stdlib";
import { addResolvedMembers, addStdlibMembersByType } from "./completion-stdlib-members";
import { ExpressionTyper } from "./expressionType";
import type { Program } from "./expressionValue";
import { libraryPathOf } from "./libraryPath";
import { scopeAt } from "./nameBinding";
import { outlineText } from "./outlineText";
import { membersOf } from "./programMembers";
import type { ResolutionContext } from "./workspaceResolution";
import { parse } from "../parser";
import { normalizeUri, uriToPath } from "../util/uri";
import { readSource } from "../util/sourceDecoder";

/** Members of a module come first, before those the bundled index documents (10). */
const MODULE_MEMBER_PRIORITY = 0;
const OBJECT_MEMBER_PRIORITY = 5;

/** A place to complete at: the caret, and the open file it is in. */
interface Caret { at: Location; offset: number; root: Node; table: SymbolTable }

/** The members to offer. `isLate` when the compiler may still know some: ask again. */
export async function completeMemberAccess(
  caret: Caret, access: MemberAccess, ctx: CompletionContext,
): Promise<{ items: CompletionItem[]; isLate: boolean }> {
  const { operator } = access;
  if (access.receiver === null) return { items: [], isLate: false };
  const start = TextDocument.create(ctx.uri, "pike", 0, ctx.source).positionAt(access.start);
  const receiver: Receiver = { text: access.receiver, start };
  const file = { uri: ctx.uri, source: ctx.source, root: caret.root, table: caret.table };
  let items = await membersAt(file, caret.at, receiver.text, ctx);
  let isLate = false;
  if (items.length === 0) {
    const later = isUnfinished(caret, ctx.source)
      ? await inRepairedFile(caret, ctx, repaired => membersOrAsk(repaired, caret.at, receiver, ctx))
      : await askedMembers(file, caret.at, receiver, ctx);
    ({ items, isLate } = later);
  }
  // `Module.__name` is private by convention; `->` shows such members.
  return { items: operator === "dot" ? items.filter(item => !item.label.startsWith("__")) : items, isLate };
}

/** Whether the code does not parse, or has no name after the operator and took the next line's first. */
function isUnfinished({ root, offset }: Caret, source: string): boolean {
  return root.hasError || !/\w/.test(source.slice(Math.max(0, offset - 1), offset + 1));
}

/**
 * Read the file again with the code around the caret made to parse. Only for a
 * receiver that has no members otherwise.
 */
async function inRepairedFile<T>(
  caret: Caret, ctx: CompletionContext, read: (file: CompletedFile) => Promise<T>,
): Promise<T> {
  const source = outlineText(finishedSource(caret.root, ctx.source, caret.offset), caret.offset);
  // Parsed without a URI: the tree cache is for the document as it is.
  const tree = parse(source);
  try {
    return await read({ uri: ctx.uri, source, root: tree.rootNode, table: buildSymbolTable(tree, ctx.uri, 0, undefined, source) });
  } finally {
    tree.delete();
  }
}

async function membersOrAsk(
  file: CompletedFile, at: Location, receiver: Receiver, ctx: CompletionContext,
): Promise<{ items: CompletionItem[]; isLate: boolean }> {
  const items = await membersAt(file, at, receiver.text, ctx);
  return items.length > 0 ? { items, isLate: false } : await askedMembers(file, at, receiver, ctx);
}

async function askedMembers(
  file: CompletedFile, at: Location, receiver: Receiver, ctx: CompletionContext,
): Promise<{ items: CompletionItem[]; isLate: boolean }> {
  if (!ctx.askCompiler) return { items: [], isLate: false };
  return await compilerMembers(file, receiver, at, resolutionFor(file.table, ctx), ctx.askCompiler);
}

/** The members of what `receiver` can be in the file that has this source and table. */
async function membersAt(
  { source, table }: CompletedFile, at: Location, receiver: string, ctx: CompletionContext,
): Promise<CompletionItem[]> {
  const resolution = resolutionFor(table, ctx);
  const typer = new ExpressionTyper(resolution, async uri => uri === ctx.uri ? source : await readText(ctx, uri));
  const items: CompletionItem[] = [];
  try {
    // Read whole before the typer needs it: a local's value is in a function body.
    await typer.sources.treeOf(ctx.uri, ctx.uri, source === ctx.source ? undefined : text => parse(text));
    const place = { table, uri: ctx.uri, scopeId: scopeAt(table, at), at };
    const seenNames = new Set<string>();
    for (const program of await typer.programsOf(await typer.written(receiver, place))) {
      await addMembers(program, resolution, ctx, items, seenNames);
    }
  } finally {
    typer.dispose();
  }
  return items;
}

/** The index, with the file of the caret answered by the table completion works on. */
function resolutionFor(table: SymbolTable, ctx: CompletionContext): ResolutionContext {
  const resolution = ctx.index.resolutionCtx();
  const own = normalizeUri(ctx.uri);
  const files = new Map(resolution.files);
  files.delete(own);
  return {
    ...resolution,
    files,
    outline: async (uri, name) => {
      if (normalizeUri(uri) === own) return table;
      if (resolution.outline) return await resolution.outline(uri, name);
      return (await resolution.onDemandIndex?.(uri))?.symbolTable ?? null;
    },
  };
}

async function readText(ctx: CompletionContext, uri: string): Promise<string | null> {
  if (ctx.readText) return await ctx.readText(uri);
  try {
    return await readSource(uriToPath(uri));
  } catch (err) {
    console.debug(`[completion] cannot read ${uri}:`, err);
    return null;
  }
}

async function addMembers(
  program: Program, resolution: ResolutionContext, ctx: CompletionContext,
  items: CompletionItem[], seenNames: Set<string>,
): Promise<void> {
  const path = program.kind === "library" ? program.path : libraryPathOf(resolution, program);
  if (path !== null) {
    const isComplete = await addLibraryMembers(path, ctx, items, seenNames);
    // The module's source would add what Pike cannot index from outside.
    if (isComplete) return;
  }
  if (program.kind === "library") return;

  const isModule = program.kind === "file" && program.isObject;
  const { members, hidden, libraries } = await membersOf(resolution, program);
  for (const member of members) {
    if (seenNames.has(member.name)) continue;
    seenNames.add(member.name);
    items.push(member.kind === "declaration"
      ? declToCompletionItem(member.decl, isModule ? MODULE_MEMBER_PRIORITY : OBJECT_MEMBER_PRIORITY, member.table)
      : { label: member.name, kind: CompletionItemKind.Module, detail: "module in this directory" });
  }
  const inheritable = new Set([...seenNames, ...hidden]);
  for (const library of libraries) await addLibraryMembers(library, ctx, items, inheritable);
}

/**
 * The members Pike's own documentation and the running Pike know for a path.
 * True when that is all there is to know.
 */
async function addLibraryMembers(
  path: string, ctx: CompletionContext, items: CompletionItem[], seenNames: Set<string>,
): Promise<boolean> {
  addStdlibMembersByType(path, ctx, items, seenNames);
  // The bundled index was checked against indices() of the running module.
  if (ctx.stdlibIndex[`reconciled.${path}`] !== undefined) return true;
  // It cannot express all that a class gets from C code; the running Pike can.
  if (isLibraryName(path, ctx)) await addResolvedMembers(path, ctx, items, seenNames);
  return false;
}

/** Whether to ask Pike for a path: not for each misspelt variable, only for what can be a module. */
function isLibraryName(path: string, ctx: CompletionContext): boolean {
  const [head] = path.split(".");
  return /^[A-Z]/.test(head) || getStdlibTopLevel(ctx.stdlibIndex).some(({ name }) => name === head);
}

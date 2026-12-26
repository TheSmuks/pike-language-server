/**
 * Refactoring handlers — rename (prepare + request), codeAction, workspaceSymbol.
 *
 * Extracted from navigationHandler.ts to keep file sizes under 500 lines.
 */

import {
  type Connection,
  type CancellationToken,
  ErrorCodes,
  ResponseError,
} from "vscode-languageserver/node";
import type { NavigationContext } from "./navigationHandler";
import { nameQueryAt } from "./navigationGoTo";
import { withSweepableIndex } from "./restoreLiveEntries";
import {
  buildWorkspaceEdit,
  planRename,
  validateRenameName,
  type RenamePlan,
} from "./rename";
import { readDocument } from "./accessResolver";
import { deprecatedFieldsRead } from "./deprecation";
import { produceCodeActions } from "./codeAction";
import { QuickFixCompiler } from "./quickFixCompile";
import { logError, ErrorCategory } from "../util/errorLog.js";
import { produceAutodocTemplateActions } from "./autodocTemplate";
import { produceGetterSetterActions } from "./getterSetter";
import { INSERT_PRAGMA_KIND } from "./strictTypesPreview";
import { kindRequested } from "../util/codeActionKinds.js";
import { searchWorkspaceSymbolsLazy } from "./workspaceSymbol";
import { builtinNames } from "./builtinNames";
import { prepareNameQuery } from "./globalQueryPrep";
import { hasWord } from "./identifierText";
import { parse, unreadableFiles } from "../parser";
import { uriToPath } from "../util/uri";
import * as bundledData from "../bundledData";
import {
  validateStdlibAutodocIndexOrEmpty,
} from "../util/staticDataValidation.js";

// ---------------------------------------------------------------------------
// Protected names (rename guard)
// ---------------------------------------------------------------------------

/**
 * Build the set of protected symbol names that cannot be renamed.
 *
 * Only names reachable *bare* belong here: the predef builtins (write,
 * search, …) and the top-level stdlib module names (Stdio, Array, …), which a
 * file-scope declaration of the same name would shadow. A dotted member's
 * last segment is not bare-reachable — `e` from predef.Math.e can only ever
 * be written `Math.e` — so protecting every member tail made ordinary
 * file-scope names like `e`, `cache` or `diff` refuse to rename.
 */
function buildProtectedNames(
  stdlibAutodoc: Record<string, unknown>,
): Set<string> {
  const names = new Set<string>(builtinNames);
  // Stdlib: keys are FQNs (predef.Array.diff). Only the module segment is a
  // bare name.
  for (const fqn of Object.keys(stdlibAutodoc)) {
    const parts = fqn.split(".");
    if (parts.length >= 2 && parts[0] === "predef") {
      names.add(parts[1]);
    }
  }
  return names;
}

const stdlibAutodocValidated = validateStdlibAutodocIndexOrEmpty(bundledData.stdlibAutodoc);

export const protectedNames: Set<string> = buildProtectedNames(
  stdlibAutodocValidated,
);

/**
 * Extract top-level stdlib module names from the autodoc index.
 * Keys are 'predef.Module.Class.method' — we extract the 'Module' segment.
 */
function buildStdlibModules(
  stdlibAutodoc: Record<string, unknown>,
): Set<string> {
  const modules = new Set<string>();
  for (const fqn of Object.keys(stdlibAutodoc)) {
    const parts = fqn.split(".");
    // predef.X.Y... → X is the module name. The index also carries
    // `reconciled.*` bookkeeping keys in the same keyspace — skip them.
    if (parts.length >= 2 && parts[0] === "predef") {
      modules.add(parts[1]);
    }
  }
  return modules;
}

export const stdlibModules: Set<string> = buildStdlibModules(
  stdlibAutodocValidated,
);

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

/**
 * Register refactoring handlers on the connection.
 */
export function registerRefactoringHandlers(
  connection: Connection,
  ctx: NavigationContext,
): void {
  registerCodeActionHandler(connection, ctx);
  registerWorkspaceSymbolHandler(connection, ctx);
  registerRenameHandlers(connection, ctx);
}

function registerCodeActionHandler(connection: Connection, ctx: NavigationContext): void {
  const compiler = new QuickFixCompiler(ctx.diagnosticManager,
    (where, err) => logError(ctx.connection, ErrorCategory.Diagnostics, where, err));
  connection.onCodeAction(async (params, token: CancellationToken) => {
    if (token.isCancellationRequested) return [];
    const document = ctx.documents.get(params.textDocument.uri);
    if (!document) return [];
    const text = document.getText();
    // Null for a text that the parser refuses.
    const table = await ctx.getSymbolTable(document.uri);
    const insertPragma = kindRequested(params.context.only, INSERT_PRAGMA_KIND) ? ctx.diagnosticManager.insertPragmaAction(document) : null;
    return [...await produceCodeActions(params, {
      document,
      table,
      stdlibIndex: ctx.stdlibIndex,
      predefBuiltins: ctx.predefBuiltins,
      snippetEdits: ctx.clientFeatures.editSnippets,
      compile: compiler.inPlaceOf(document),
      names: { resolution: ctx.index.resolutionCtx(), readText: uri => readDocument(ctx, uri) },
      token,
    }),
      ...(insertPragma ? [insertPragma] : []),
      ...(table ? produceAutodocTemplateActions(params, text, table) : []),
      ...(table ? produceGetterSetterActions(params, text, table, { stdlibModules }) : [])];
  });
}

function registerWorkspaceSymbolHandler(connection: Connection, ctx: NavigationContext): void {
  connection.onRequest("workspace/symbol", async (params, token: CancellationToken) => {
    if (token.isCancellationRequested) return [];
    // Sweeps the index: hold demotion, see withSweepableIndex (#205).
    return withSweepableIndex(ctx, () => searchWorkspaceSymbolsLazy(
      params.query ?? "", ctx.index, ctx.connection, deprecatedFieldsRead(ctx.clientFeatures).workspaceSymbol, token, params.workDoneToken,
    ));
  });
}

function registerRenameHandlers(connection: Connection, ctx: NavigationContext): void {
  // Demotion is held for the whole rename: see withSweepableIndex (#205).
  connection.onPrepareRename((params, token: CancellationToken) => withSweepableIndex(ctx, async () => {
    const plan = await planAt(ctx, params, token);
    if (!plan || plan.kind === "none") return null;
    if (plan.kind === "refused") return new ResponseError(ErrorCodes.InvalidRequest, plan.reason);
    const { line, character, name } = plan;
    return {
      range: { start: { line, character }, end: { line, character: character + name.length } },
      placeholder: name,
    };
  }));

  connection.onRenameRequest((params, token: CancellationToken) => withSweepableIndex(ctx, async () => {
    const validationError = validateRenameName(params.newName);
    if (validationError) return new ResponseError(ErrorCodes.InvalidRequest, validationError);

    const plan = await planAt(ctx, params, token, params.newName);
    if (!plan) return null;
    if (plan.kind === "none") return new ResponseError(ErrorCodes.InvalidRequest, "No renamable symbol at the given position");
    if (plan.kind === "refused") return new ResponseError(ErrorCodes.InvalidRequest, plan.reason);
    if (plan.name === params.newName) return new ResponseError(ErrorCodes.InvalidRequest, "New name is the same as the current name");
    return buildWorkspaceEdit(plan.locations, params.newName);
  }));
}

/** Why a rename could leave a use out: a file with one of the names that the parser refuses. */
async function unreadMention(ctx: NavigationContext, names: (string | undefined)[]): Promise<string | null> {
  for (const uri of unreadableFiles()) {
    const text = await readDocument(ctx, uri) ?? "";
    const name = names.find(each => each !== undefined && hasWord(text, each));
    if (name !== undefined) return `"${uriToPath(uri)}" has the name "${name}", and the server cannot read that file: it takes too long or is nested too deeply.`;
  }
  return null;
}

/**
 * The same plan for both requests, so that the editor hears of a refusal
 * before it asks for a name. Null when cancelled.
 */
async function planAt(
  ctx: NavigationContext,
  params: { textDocument: { uri: string }; position: { line: number; character: number } },
  token: CancellationToken,
  newName?: string,
): Promise<RenamePlan | null> {
  if (token.isCancellationRequested) return null;
  const table = await ctx.getSymbolTable(params.textDocument.uri);
  // Without a table the parser refused the text, and says why again.
  if (!table) parse(ctx.documents.get(params.textDocument.uri)?.getText() ?? "", params.textDocument.uri);
  if (!table) return null;
  // Rename edits only what is spelled like the target, so indexing every file
  // that spells the name is complete; the others are skipped.
  // The new name matters where it is in use already.
  const { name } = nameQueryAt(ctx, table, params);
  if (!await prepareNameQuery(ctx, name, token, newName)) return null;
  const unread = await unreadMention(ctx, [name, newName]);
  if (unread !== null) return { kind: "refused", reason: unread };
  const { line, character } = params.position;
  return await planRename(ctx.index, params.textDocument.uri, line, character, protectedNames, {
    newName, token, linesFollowFile: ctx.clientFeatures.fileWillRename,
  });
}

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
import { referenceQueryName, nameFilter } from "./navigationGoTo";
import { restoreEmptyLiveEntries, withDemotionHeld } from "./restoreLiveEntries";
import {
  getRenameLocations,
  buildWorkspaceEdit,
  prepareRename,
  validateRenameName,
} from "./rename";
import { produceCodeActions } from "./codeAction";
import { produceAutodocTemplateActions } from "./autodocTemplate";
import { produceGetterSetterActions } from "./getterSetter";
import { searchWorkspaceSymbolsLazy } from "./workspaceSymbol";
import { prepareGlobalQuery } from "./workspaceResolution";
import stdlibAutodocIndexRaw from "../data/stdlib-autodoc.json";
import predefBuiltinIndexRaw from "../data/predef-builtin-index.json";
import {
  validateStdlibAutodocIndexOrEmpty,
  validatePredefBuiltinIndexOrEmpty,
} from "../util/staticDataValidation.js";

// ---------------------------------------------------------------------------
// Protected names (rename guard)
// ---------------------------------------------------------------------------

const predefBuiltins = validatePredefBuiltinIndexOrEmpty(predefBuiltinIndexRaw);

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
  predef: Record<string, string>,
): Set<string> {
  const names = new Set<string>();
  // Predef builtins: keys are short names (write, search, etc.)
  for (const name of Object.keys(predef)) {
    names.add(name);
  }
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

const stdlibAutodocValidated = validateStdlibAutodocIndexOrEmpty(stdlibAutodocIndexRaw);

export const protectedNames: Set<string> = buildProtectedNames(
  stdlibAutodocValidated,
  predefBuiltins,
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

const stdlibModules: Set<string> = buildStdlibModules(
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
  connection.onCodeAction(async (params, token: CancellationToken) => {
    if (token.isCancellationRequested) return [];
    const doc = ctx.documents.get(params.textDocument.uri);
    if (!doc) return [];
    const text = doc.getText();
    return [...produceCodeActions(params, text, { stdlibModules }),
      ...produceAutodocTemplateActions(params, text),
      ...produceGetterSetterActions(params, text, { stdlibModules })];
  });
}

function registerWorkspaceSymbolHandler(connection: Connection, ctx: NavigationContext): void {
  connection.onRequest("workspace/symbol", async (params, token: CancellationToken) => {
    if (token.isCancellationRequested) return [];
    // Sweeps the index: hold demotion, see withDemotionHeld (#205).
    return withDemotionHeld(ctx.index, () => searchWorkspaceSymbolsLazy(
      params.query ?? "", ctx.index, ctx.connection, token, params.workDoneToken,
    ));
  });
}

function registerRenameHandlers(connection: Connection, ctx: NavigationContext): void {
  connection.onPrepareRename(async (params, token: CancellationToken) => {
    if (token.isCancellationRequested) return null;
    const table = await ctx.getSymbolTable(params.textDocument.uri);
    if (!table) return null;
    const result = prepareRename(table, params.position.line, params.position.character, protectedNames);
    if (!result) return null;
    return {
      range: { start: { line: result.line, character: result.character }, end: { line: result.line, character: result.character + result.length } },
      placeholder: result.name,
    };
  });

  // Demotion is held for the whole rename: see withDemotionHeld (#205).
  connection.onRenameRequest((params, token: CancellationToken) => withDemotionHeld(ctx.index, async () => {
    if (token.isCancellationRequested) return null;
    const table = await ctx.getSymbolTable(params.textDocument.uri);
    if (!table) return null;
    const validationError = validateRenameName(params.newName);
    if (validationError) return new ResponseError(ErrorCodes.InvalidRequest, validationError);

    const name = referenceQueryName(ctx, table, params);
    // Renames that miss a reference are destructive. Rename edits only
    // occurrences named like the target, so indexing every file that spells
    // the name is complete; files that do not are skipped.
    await prepareGlobalQuery({
      connection: ctx.connection,
      index: ctx.index,
      workspaceRoot: ctx.index.workspaceRoot,
      cancellationToken: token,
      identifier: name,
    });
    if (token.isCancellationRequested) return null;
    // As for references: an entry emptied by a rewire would drop its edits
    // from the rename, and a rename that misses an occurrence breaks the code.
    await restoreEmptyLiveEntries(ctx.index, nameFilter(ctx, name));

    const renameResult = await getRenameLocations(table, params.textDocument.uri, params.position.line, params.position.character, ctx.index, protectedNames);
    if (!renameResult) return new ResponseError(ErrorCodes.InvalidRequest, "No renamable symbol at the given position");
    if (renameResult.oldName === params.newName) return new ResponseError(ErrorCodes.InvalidRequest, "New name is the same as the current name");
    return buildWorkspaceEdit(renameResult.locations, params.newName);
  }));
}

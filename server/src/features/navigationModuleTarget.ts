/**
 * Module-path go-to targets: the last-resort tier of textDocument/definition.
 *
 * Split out of navigationGoTo.ts to keep both files under the 500-line limit.
 */

import type { Location as LspLocation } from "vscode-languageserver/node";
import type { TextDocument } from "vscode-languageserver-textdocument";
import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import type { NavigationContext } from "./navigationHandler";
import type { Declaration, Location, SymbolTable } from "./symbolTable";
import { scopeAt } from "./nameBinding";
import { isWrittenInFile } from "./query";
import { pathDeclarations } from "./tableLookup";
import { lineText, modulePathAtPosition } from "./modulePathText";
import { refineRuntimeTarget } from "./runtimeTargetRefine";
import { declToLspLocation } from "./navigationLocation";

/**
 * Last-resort definition targets the earlier tiers cannot see:
 * - an inherit alias (`base` in `base::create()`) → the inherit declaration;
 * - a module/type path segment (`Util` in `.Util.double_it`, `Stdio` in
 *   `Stdio.File`) → the module's file;
 * - a stdlib class path (`String.Buffer`) → the source location the Pike
 *   worker's runtime resolve reports.
 */
export async function resolveModulePathTarget(
  ctx: NavigationContext,
  table: SymbolTable,
  doc: Pick<TextDocument, "getText"> | undefined,
  params: { textDocument: { uri: string }; position: { line: number; character: number } },
): Promise<LspLocation | null> {
  if (!doc) return null;
  const path = modulePathAtPosition(lineText(doc, params.position.line), params.position.character);
  if (!path) return null;

  // Inherit alias: jump to the inherit declaration that binds it.
  //
  // Land on the alias, not on the path it renames. `inherit Parser.HTML:
  // low_parser;` declares `low_parser` and declares nothing called
  // `Parser.HTML` — answering the path put the cursor on a different symbol on
  // the right line. This is the rule the rest of the query layer already
  // follows (see declOccurrenceRangeAt).
  if (!path.includes(".")) {
    const aliasDecl = renamedInherit(table, path, params.position);
    if (aliasDecl) {
      const range = aliasDecl.aliasRange ?? aliasDecl.nameRange;
      return declToLspLocation(table.uri, { nameRange: range });
    }
  }

  const moduleUri = await ctx.index.resolveModule(path, params.textDocument.uri);
  // Directory modules without a module.pmod resolve to the directory itself,
  // which an editor cannot open — skip those.
  if (moduleUri && !moduleUri.endsWith("/")) {
    return {
      uri: moduleUri,
      range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
    };
  }

  const isQualified = !path.startsWith(".") && path.includes(".");
  return isQualified && ctx.worker ? await runtimeTarget(ctx.worker, path) : null;
}

/**
 * Stdlib class the filesystem walk cannot reach (a class inside a file
 * module, e.g. String.Buffer): the worker's introspection knows its source.
 * C-implemented symbols report the path Pike was BUILT from (a foreign
 * machine), so only offer the target when the file exists here.
 */
async function runtimeTarget(worker: NavigationContext["worker"], path: string): Promise<LspLocation | null> {
  try {
    const resolved = await worker.resolve(path);
    if (!resolved.resolved || !resolved.source_file) return null;
    // A module object's file comes as `…/Dims.pmod:32`, with no line.
    // TODO: drop the split once https://github.com/TheSmuks/pike-introspect/issues/13 is fixed.
    const [, file, suffix] = /^(.*?)(?::(\d+))?$/.exec(resolved.source_file) ?? [];
    if (!file || !existsSync(file)) return null;
    const line = Math.max(0, (resolved.source_line ?? Number(suffix ?? 1)) - 1);
    // The runtime reports a line and no column, and its line is often the
    // `{` below the header rather than the header itself. Pin the name's
    // real position when it is nearby; when it is not, offer the top of
    // the file rather than a brace that is not the definition.
    const tail = path.split(".").filter(s => s.length > 0).pop() ?? path;
    const exact = await refineRuntimeTarget(file, line, tail);
    const start = exact ?? { line: 0, character: 0 };
    const end = exact ? { line: exact.line, character: exact.character + tail.length } : start;
    return { uri: pathToFileURL(file).href, range: { start, end } };
  } catch { return null; /* Worker unavailable — no target */ }
}

/**
 * The inherit called `alias`, from the innermost class outwards: every datatype
 * class in Roxen's SNMP.pmod has its own `inherit Documentation : doc;`.
 */
function renamedInherit(table: SymbolTable, alias: string, at: Location): Declaration | undefined {
  const named = pathDeclarations(table).filter(d =>
    d.kind === "inherit" && d.alias === alias && isWrittenInFile(table, d));
  let scope = table.scopeById.get(scopeAt(table, at) ?? -1);
  // Bounded: each step moves to the parent in a finite scope tree.
  for (let depth = 0; scope && depth <= table.scopes.length; depth++) {
    const { id, parentId } = scope;
    const own = named.find(d => d.scopeId === id);
    if (own) return own;
    scope = parentId === null ? undefined : table.scopeById.get(parentId);
  }
  return named[0];
}

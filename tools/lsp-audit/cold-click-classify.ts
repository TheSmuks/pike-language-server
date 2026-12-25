#!/usr/bin/env bun
/**
 * Why each empty answer of a cold-click sweep is empty.
 *
 * Every group but the last two is empty for a reason the source shows: the
 * name is C code, a key looked up in a mapping, preprocessor text, or a member
 * of a value whose type the source does not give. `unexplained` is the list to
 * work on, printed in full; `no such member` names programs that were found
 * and do not declare the member.
 *
 * Usage: bun tools/lsp-audit/cold-click-classify.ts <root> <sweep.tsv> [--show reason]
 */

import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { decodeSource } from "../../server/src/util/sourceDecoder";
import { uriToPath } from "../../server/src/util/uri";
import { initParser, parse } from "../../server/src/parser";
import { WorkspaceIndex } from "../../server/src/features/workspaceIndex";
import { ModificationSource } from "../../server/src/features/workspaceTypes";
import { liveSymbolTable } from "../../server/src/features/liveSymbolTable";
import { ExpressionTyper } from "../../server/src/features/expressionType";
import { scopeAt, type Place } from "../../server/src/features/nameBinding";
import type { Reference, SymbolTable } from "../../server/src/features/symbolTable";
import builtins from "../../server/src/data/predef-builtin-index.json";

const CONTAINER = /^(mapping|multiset|string|int|float|array|function|program)\b/;
const isBuiltin = (name: string): boolean => Object.hasOwn(builtins, `predef.${name}`) || Object.hasOwn(builtins, name);

const readText = async (uri: string): Promise<string> => decodeSource(readFileSync(uriToPath(uri))).text;

async function createIndex(root: string): Promise<WorkspaceIndex> {
  const index = await WorkspaceIndex.create(root, undefined, undefined, { mode: "auto" });
  index.setOnDemandIndexFn(async uri => {
    // A module directory without a module.pmod resolves to itself.
    if (statSync(uriToPath(uri)).isDirectory()) return null;
    const text = await readText(uri);
    return await index.upsertFile(uri, 1, parse(text, uri), text, ModificationSource.BackgroundIndex);
  });
  return index;
}

/** What the receiver of a member access is, as far as the source says. */
async function memberReason(index: WorkspaceIndex, table: SymbolTable, uri: string, ref: Reference): Promise<string> {
  const place: Place = { table, uri, scopeId: scopeAt(table, ref.loc), at: ref.loc };
  const typer = new ExpressionTyper(index.resolutionCtx(), readText);
  try {
    const tree = await typer.sources.treeOf(uri);
    const node = tree?.rootNode.descendantForPosition({ row: ref.loc.line, column: ref.loc.character });
    const receiver = node?.previousSibling?.previousSibling;
    if (!receiver || node.parent?.type !== "postfix_expr") return "type path into C code or a directory";
    const values = await typer.values(receiver, place);
    if (values.length === 0) return "receiver has no type in the source";
    const types = values.map(value => value.kind === "type" ? value.text : "program");
    if (types.includes("program")) return "no such member in the program found";
    if (types.every(type => CONTAINER.test(type))) return "key of a mapping or method of a basic type";
    return types.some(type => /^(object|mixed|auto)\b/.test(type))
      ? "receiver has no type in the source" : "member of a class not found as Pike source";
  } finally {
    typer.dispose();
  }
}

async function reasonFor(index: WorkspaceIndex, table: SymbolTable, uri: string, ref: Reference): Promise<string> {
  if (ref.inMacro) return "preprocessor text, bound where the macro expands";
  if (ref.kind === "arrow_access" || ref.kind === "dot_access") return await memberReason(index, table, uri, ref);
  if (isBuiltin(ref.name)) return "C builtin";
  const module = await index.resolver.resolveModule(ref.name, uriToPath(uri));
  return module?.uri.endsWith("/") ? "module directory without a module.pmod" : "unexplained";
}

async function main(): Promise<void> {
  const [rootArgument, tsv] = process.argv.slice(2);
  if (!rootArgument || !tsv) throw new Error("usage: cold-click-classify.ts <root> <sweep.tsv>");
  const root = resolve(rootArgument);
  const show = process.argv.includes("--show") ? process.argv[process.argv.indexOf("--show") + 1] : "unexplained";
  await initParser();
  const index = await createIndex(root);

  const groups = new Map<string, string[]>();
  for (const line of readFileSync(tsv, "utf8").split("\n")) {
    const [file, row, column, name, , verdict, , , source] = line.split("\t");
    if (verdict !== "empty") continue;
    const uri = pathToFileURL(join(root, file)).href;
    const table = await liveSymbolTable(index.resolutionCtx(), uri);
    const ref = table?.references.find(r => r.loc.line === Number(row) - 1 && r.loc.character === Number(column));
    const reason = table && ref ? await reasonFor(index, table, uri, ref) : "unexplained";
    const group = groups.get(reason) ?? [];
    groups.set(reason, group);
    group.push(`${name}\t${file}:${row}\t${source}`);
  }
  for (const [reason, rows] of [...groups].sort((a, b) => b[1].length - a[1].length)) {
    console.log(`${String(rows.length).padStart(6)}  ${reason}`);
  }
  console.log(`\n## ${show}`);
  console.log((groups.get(show) ?? []).sort().join("\n"));
}

await main();

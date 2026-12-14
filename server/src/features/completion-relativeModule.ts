/**
 * Completion after a leading `.`: the module of the file's own directory.
 *
 * In Pike, `.name` resolves `name` in the directory the file sits in, taken
 * as a module: the top-level names of that directory's `module.pmod`, and its
 * sibling modules (`X.pike`, `X.pmod`). Pike 8.0.1116, M.pmod/c.pike:
 *
 *     write(.helper("world") + " " + .sib()->sibfn() + " %d\n", .Other.K);
 *     -> hello world sib 7
 *
 * and the same holds in a plain directory (`.Near.K`, `.helper("w")`). The
 * bare names are NOT visible (#204), so this is the one place they are
 * offered (#219).
 */

import { CompletionItem, CompletionItemKind } from "vscode-languageserver/node";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { getDeclarationsInScope } from "./symbolTable";
import { declToCompletionItem } from "./completion-items";
import type { CompletionContext } from "./completionTrigger";
import { uriToPath } from "../util/uri";

/** Sibling directory entries read for one completion. */
const SIBLING_ENTRIES_MAX = 2000;

/**
 * True when the text before the cursor ends in a `.` that starts a name (with
 * an optional partial identifier after it), not one that indexes an
 * expression. Whatever precedes the dot, spaces skipped, decides: an
 * identifier character, `)`, `]`, `.` or a quote ends an expression (`a.b`,
 * `f().b`, `x[0].b`, `1..2`); anything else, or the start of the line,
 * starts a name (`= .he`, `(.he`, `return .he`).
 */
export function isRelativeModulePosition(lineText: string, character: number): boolean {
  const match = /\.(\w*)$/.exec(lineText.slice(0, character));
  if (!match) return false;
  const beforeDot = lineText.slice(0, match.index).trimEnd();
  if (beforeDot.length === 0) return true;
  const last = beforeDot[beforeDot.length - 1];
  if (/\w/.test(last)) return /^(return|case)$/.test(lastWord(beforeDot));
  return !/[)\]."']/.test(last);
}

/** The trailing identifier-like word of `text`. */
function lastWord(text: string): string {
  return /\w+$/.exec(text)?.[0] ?? "";
}

/** `module.pmod`'s top-level names first, then the sibling modules. */
export async function completeRelativeModule(ctx: CompletionContext): Promise<CompletionItem[]> {
  const directory = dirname(uriToPath(ctx.uri));
  const items: CompletionItem[] = [];
  const seen = new Set<string>();
  const modulePmod = join(directory, "module.pmod");
  if (existsSync(modulePmod)) {
    const table = await ctx.index.getOrIndexSymbolTable(pathToFileURL(modulePmod).href);
    const fileScope = table?.scopes.find(s => s.kind === "file");
    if (table && fileScope) {
      for (const decl of getDeclarationsInScope(table, fileScope.id)) {
        if (seen.has(decl.name)) continue;
        seen.add(decl.name);
        items.push(declToCompletionItem(decl, 0, table));
      }
    }
  }
  for (const name of await siblingModuleNames(directory)) {
    if (seen.has(name)) continue;
    seen.add(name);
    items.push({ label: name, kind: CompletionItemKind.Module, detail: "module in this directory" });
  }
  return items;
}

/** `X` for each `X.pike` / `X.pmod` beside the file, `module.pmod` excluded. */
async function siblingModuleNames(directory: string): Promise<string[]> {
  let entries: string[];
  try {
    entries = await readdir(directory);
  } catch {
    // Unreadable directory: no siblings to offer, module.pmod names still are.
    return [];
  }
  const names: string[] = [];
  for (const entry of entries.slice(0, SIBLING_ENTRIES_MAX)) {
    if (entry === "module.pmod") continue;
    const match = /^(\w+)\.(pike|pmod)$/.exec(basename(entry));
    if (match) names.push(match[1]);
  }
  return names;
}

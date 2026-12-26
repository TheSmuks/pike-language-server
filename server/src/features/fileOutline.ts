/**
 * What a click reads of a file nobody has opened: its declarations, without
 * the bodies of its functions.
 *
 * An outline never enters the index. References, rename and call hierarchy
 * need the bodies and would take a table without them for the whole file.
 */

import type { Declaration, SymbolTable } from "./symbolTable";
import { buildSymbolTable } from "./symbolTable";
import { outlineText } from "./outlineText";
import { parseUnopened } from "../parser";
import { normalizeUri, uriToPath } from "../util/uri";
import { readSource } from "../util/sourceDecoder";

/** Outlines kept at most. A session of clicks in one Roxen file reads about 40. */
const OUTLINES_MAX = 200;

/** The file an outline's declaration is written in. */
const homes = new WeakMap<Declaration, string>();

/** The file `decl` was read from, when it came from an outline. */
export function outlineUriOf(decl: Declaration): string | undefined {
  return homes.get(decl);
}

interface Outline {
  text: Promise<string | null>;
  table?: Promise<SymbolTable | null>;
}

/** Outlines by URI, as promises so that clicks in flight together share one. */
export class FileOutlines {
  private readonly outlines = new Map<string, Outline>();

  /**
   * Null when the file cannot be read, or has no place that could declare
   * `name`: for a C function such as `write`, reading prototypes.pike is then
   * enough, and its table need not be built.
   */
  async table(uri: string, name?: string): Promise<SymbolTable | null> {
    const key = normalizeUri(uri);
    let outline = this.outlines.get(key);
    if (!outline) {
      if (this.outlines.size >= OUTLINES_MAX) this.forget();
      outline = { text: readOutline(key) };
      this.outlines.set(key, outline);
    }
    const text = await outline.text;
    if (text === null || (name !== undefined && !mentions(text, name))) return null;
    outline.table ??= buildOutline(key, text);
    return await outline.table;
  }

  /** Read every file again: some have changed on disk. */
  forget(): void {
    this.outlines.clear();
  }
}

async function readOutline(uri: string): Promise<string | null> {
  try {
    return outlineText(await readSource(uriToPath(uri)));
  } catch (err) {
    console.debug(`[fileOutline] cannot read ${uri}:`, err);
    return null;
  }
}

/** Null, as for a file that cannot be read, when the parser refuses it. */
async function buildOutline(uri: string, text: string): Promise<SymbolTable | null> {
  const tree = parseUnopened(text, uri);
  if (!tree) return null;
  try {
    const table = buildSymbolTable(tree, uri, 0, { declarationsOnly: true }, text);
    for (const decl of table.declarations) homes.set(decl, uri);
    return table;
  } finally {
    tree.delete();
  }
}

/** Does `name` stand in `text` as a word of its own, unlike `sprintf` in `_sprintf`? */
export function mentions(text: string, name: string): boolean {
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
    if (!/\w/.test(text[at - 1] ?? "") && !/\w/.test(text[at + name.length] ?? "")) return true;
  }
  return false;
}

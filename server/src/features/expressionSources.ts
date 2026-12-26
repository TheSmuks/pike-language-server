/**
 * The texts and trees the typer reads expressions from, kept for one request.
 */

import type { Node, Tree } from "web-tree-sitter";
import { parse } from "../parser";
import { LRUCache } from "../util/lruCache";
import { macroArguments } from "./macroArguments";
import type { DeclarationEntity } from "./nameBinding";
import { onlyLines, outlineText } from "./outlineText";
import { receiverSourceOf, type ReceiverSource } from "./receiverText";
import type { Declaration } from "./symbolTable";

/** Source text of a file: the open buffer when there is one, else the disk. */
export type ReadText = (uri: string) => Promise<string | null>;

type MacroArguments = ReturnType<typeof macroArguments>;

/** The same text each time, whatever happens to the file meanwhile. */
export function readOnce(readText: ReadText): ReadText {
  const texts = new Map<string, Promise<string | null>>();
  return uri => {
    const text = texts.get(uri) ?? readText(uri);
    texts.set(uri, text);
    return text;
  };
}

/**
 * Parts of files, and expressions, that queries read again and again. The cache
 * has its own handle on each tree: what it drops, a request can still read.
 */
const kept = new LRUCache<{ source: string; tree: Tree }>({
  maxEntries: 2_000, maxBytes: 4_000_000, estimateSize: ({ source }) => source.length, onEvict: (_, { tree }) => tree.delete(),
});

/** The tree of a reduced text, for the caller to delete. Parsed again when the text is another one. */
function keptTree(key: string, source: string, reduce = (text: string): string => text): Tree {
  let known = kept.get(key);
  if (known?.source !== source) kept.set(key, known = { source, tree: parse(reduce(source)) });
  return known.tree.copy();
}

export class ExpressionSources {
  private readonly trees = new Map<string, Tree>();
  private readonly receiverSources = new Map<string, ReceiverSource>();
  private readonly lines = new Map<string, readonly string[]>();
  private readonly passed = new Map<Declaration, MacroArguments>();

  constructor(readonly readText: ReadText) {}

  /** Free the trees parsed for this request. */
  dispose(): void {
    for (const tree of this.trees.values()) tree.delete();
    this.trees.clear();
  }

  /** An expression given as text. */
  expression(text: string): Node | null {
    const key = `text:${text}`;
    const tree = this.trees.get(key) ?? keptTree(key, `mixed value = ${text}\n;`);
    this.trees.set(key, tree);
    return tree.rootNode.descendantsOfType("=")[0]?.nextSibling ?? null;
  }

  /**
   * The file's tree, kept until `dispose`. The file of the click is read whole
   * first; of any other, `read` can leave out what is not needed.
   */
  async treeOf(uri: string, key: string = uri, read?: (text: string) => Tree): Promise<Tree | null> {
    const known = this.trees.get(key) ?? this.trees.get(uri);
    if (known) return known;
    const text = await this.readText(uri);
    if (text === null) return null;
    // The parser caches documents being edited, and frees the tree it evicts:
    // take a copy of those, and keep other files out of it.
    const tree = read ? read(text) : parse(text, uri).copy();
    this.trees.set(key, tree);
    return tree;
  }

  /** The tree to read a declaration's value in: its function, or the file without function bodies. */
  async treeAround({ table, uri, decl }: DeclarationEntity): Promise<Tree | null> {
    let scope = table.scopeById.get(decl.scopeId);
    // Bounded: each step moves to the parent in a finite scope tree.
    for (let depth = 0; scope && scope.kind !== "function" && depth <= table.scopes.length; depth++) {
      scope = scope.parentId === null ? undefined : table.scopeById.get(scope.parentId);
    }
    const { start, end } = scope?.range ?? {};
    const key = start && end ? `${uri}#${start.line}-${end.line}` : `${uri}#outline`;
    // Of a function only its own lines are compared and kept, not the file's text.
    return await this.treeOf(uri, key, text =>
      start && end ? keptTree(key, onlyLines(text, start.line, end.line)) : keptTree(key, text, outlineText));
  }

  /** The lines of a file, none when it cannot be read. */
  async linesOf(uri: string): Promise<readonly string[]> {
    const known = this.lines.get(uri);
    if (known) return known;
    const lines = (await this.readText(uri))?.split("\n") ?? [];
    this.lines.set(uri, lines);
    return lines;
  }

  /** What is passed for a macro's parameter. A long macro asks for the same one at every use. */
  async passedFor({ table, uri, decl }: DeclarationEntity): Promise<MacroArguments> {
    const passed = this.passed.get(decl) ?? macroArguments(table, await this.linesOf(uri), decl);
    this.passed.set(decl, passed);
    return passed;
  }

  async sourceOf(uri: string): Promise<ReceiverSource | null> {
    const known = this.receiverSources.get(uri);
    if (known) return known;
    const text = await this.readText(uri);
    if (text === null) return null;
    const source = receiverSourceOf(uri, text);
    this.receiverSources.set(uri, source);
    return source;
  }
}

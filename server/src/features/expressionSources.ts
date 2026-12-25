/**
 * The texts and trees the typer reads expressions from, kept for one request.
 */

import type { Node, Tree } from "web-tree-sitter";
import { parse } from "../parser";
import type { Entity } from "./nameBinding";
import { onlyLines, outlineText } from "./outlineText";
import { ReceiverSource } from "./receiverText";

/** Source text of a file: the open buffer when there is one, else the disk. */
export type ReadText = (uri: string) => Promise<string | null>;

type DeclarationEntity = Extract<Entity, { kind: "declaration" }>;

export class ExpressionSources {
  private readonly trees = new Map<string, Tree>();
  private readonly receiverSources = new Map<string, ReceiverSource>();

  constructor(readonly readText: ReadText) {}

  /** Free the trees parsed for this request. */
  dispose(): void {
    for (const tree of this.trees.values()) tree.delete();
    this.trees.clear();
  }

  /** An expression given as text. */
  expression(text: string): Node | null {
    const key = `text:${text}`;
    const tree = this.trees.get(key) ?? parse(`mixed value = ${text}\n;`).copy();
    this.trees.set(key, tree);
    return tree.rootNode.descendantsOfType("=")[0]?.nextSibling ?? null;
  }

  /**
   * The file's tree, kept until `dispose`. The file of the click is read whole
   * first; of any other, `reduce` can leave out what is not needed.
   */
  async treeOf(uri: string, reduce?: (text: string) => string, key: string = uri): Promise<Tree | null> {
    const known = this.trees.get(key);
    if (known) return known;
    const text = await this.readText(uri);
    if (text === null) return null;
    // The parser caches documents being edited, and frees the tree it evicts:
    // take a copy of those, and keep other files out of it.
    const tree = reduce ? parse(reduce(text)) : parse(text, uri).copy();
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
    if (!scope) return await this.treeOf(uri, outlineText);
    const { start, end } = scope.range;
    return await this.treeOf(uri, text => onlyLines(text, start.line, end.line), `${uri}#${start.line}`);
  }

  async sourceOf(uri: string): Promise<ReceiverSource | null> {
    const known = this.receiverSources.get(uri);
    if (known) return known;
    const text = await this.readText(uri);
    if (text === null) return null;
    const source = new ReceiverSource(text);
    this.receiverSources.set(uri, source);
    return source;
  }
}

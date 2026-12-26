/**
 * Completion trigger detection and support utilities for Pike LSP.
 *
 * Extracted from completion.ts: trigger context detection, type member
 * resolution, and shared helper functions used across completion providers.
 */

import { Tree, Node } from "web-tree-sitter";
import type { WorkspaceIndex } from "./workspaceIndex";
import type { ResolveResult } from "./pikeWorker";
import { type StdlibEntry, resetStdlibCache, resetAutoImportCache } from "./completion-stdlib";
import type { RoxenIndexData } from "./roxenIndex";
import type { AskCompiler } from "./completion-compiler";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface CompletionContext {
  index: WorkspaceIndex;
  stdlibIndex: Record<string, StdlibEntry>;
  predefBuiltins: Record<string, string>;
  predefAutodoc: Record<string, { signature: string; markdown: string; params?: Array<{ name: string; type: string }>; returnType?: string }>;
  uri: string;
  /** Full document text — used for line extraction in detectTriggerContext. */
  source: string;
  /** The character whose typing asked for this, when one did. */
  triggerCharacter?: string;
  /** Bundled Roxen vocabulary. Offered only when `roxenActive` says so. */
  roxenIndex?: RoxenIndexData;
  /**
   * Whether this file is a Roxen file. False (or absent) in a plain Pike
   * program, which is what keeps Roxen names out of its completion list.
   */
  roxenActive?: boolean;
  /** Text of another file as the editor shows it; read from disk when absent. */
  readText?: (uri: string) => Promise<string | null>;
  /**
   * Optional runtime member resolver (PikeWorker.resolve()). Enumerates the
   * methods/constants of a type the static stdlib index doesn't cover. Used as
   * a fallback in member-access completion; results are cached per type name by
   * the worker, so repeated completions on the same type hit memory.
   */
  memberResolver?: (typeName: string) => Promise<ResolveResult | null>;
  /** Asks the compiler for the type of an expression in this file, for a limited time. Absent where there is no compiler. */
  askCompiler?: AskCompiler;
}

// ---------------------------------------------------------------------------
// Trigger detection
// ---------------------------------------------------------------------------

export type TriggerContext =
  | { type: "scope"; scopeNode: Node }
  | { type: "call_args"; calleeNode: Node; calleeName: string }
  | { type: "unqualified" }
  | { type: "none" };

/**
 * Determine what kind of completion is requested based on the node at the cursor.
 */
export function detectTriggerContext(
  node: Node,
  line: number,
  character: number,
  tree: Tree,
  lineText: string,
): TriggerContext {
  // Check if the cursor is right after a trigger character
  // The node at the cursor might be the trigger itself or an error node

  // Walk up from the node to find a postfix_expr or scope_expr
  let current: Node | null = node;

  // First check: is this a scope_expr? (Foo::member)
  if (current.type === "scope_expr") {
    const scopeNode = current.childForFieldName("scope");
    if (scopeNode && cursorIsPastScopeOperator(scopeNode, line, character)) {
      return { type: "scope", scopeNode };
    }
  }

  // Check parent chain for scope_expr
  const scopeFromParent = findScopeInParentChain(current, line, character);
  if (scopeFromParent) return scopeFromParent;

  // Check for ':' after ':' (:: trigger) — look for inherit_specifier
  if (current.type === "::" || current.type === "inherit_specifier") {
    let scopeNode: Node | null = current;
    if (current.type === "::") {
      scopeNode = current.parent; // inherit_specifier
    }
    if (scopeNode) {
      return { type: "scope", scopeNode };
    }
  }

  // Check if the text right before the cursor is "->" or "::"
  return resolveTriggerFromLineText(character, lineText, tree, line);
}

/**
 * True when the cursor sits at or past the `::` of a scope qualifier.
 *
 * The enclosing `scope_expr` is reachable from anywhere inside it, qualifier
 * included. On `A::value()` with the cursor on the `A`, the user is naming the
 * scope rather than indexing into it, so A's members are the wrong answer —
 * the symbols visible at that point are. A qualifier still being typed has no
 * `::` yet, and stays a scope trigger.
 */
function cursorIsPastScopeOperator(scopeNode: Node, line: number, character: number): boolean {
  const operator = findScopeOperator(scopeNode);
  if (!operator) return true;
  const end = operator.endPosition;
  return line > end.row || (line === end.row && character >= end.column);
}

/** The `::` token of a scope qualifier, searched one level into the node. */
function findScopeOperator(scopeNode: Node): Node | null {
  if (scopeNode.type === "::") return scopeNode;
  for (const child of scopeNode.children) {
    if (child.type === "::") return child;
  }
  return null;
}

/** Walk parent chain looking for a scope_expr node. */
function findScopeInParentChain(node: Node, line: number, character: number): TriggerContext | null {
  let parent: Node | null = node.parent;
  while (parent) {
    if (parent.type === "scope_expr") {
      const scopeNode = parent.childForFieldName("scope");
      if (scopeNode && cursorIsPastScopeOperator(scopeNode, line, character)) {
        return { type: "scope", scopeNode };
      }
    }
    parent = parent.parent;
  }
  return null;
}

function resolveTriggerFromLineText(
  character: number,
  lineText: string,
  tree: Tree,
  line: number,
): TriggerContext {
  // Column 0. There is no preceding character to read a trigger out of, which
  // is not the same as there being nothing to complete: a statement, a
  // declaration or a type name can all begin here.
  if (character < 1) return { type: "unqualified" };

  const rootNode = tree.rootNode;

  // A lone `:` is not a trigger — only `::` is, and tryTwoCharTrigger below
  // handles that. It used to return "none" here instead of falling through,
  // which forbade completion after every single colon in the language: the
  // value type of a mapping (`mapping(string:CacheEntry)`), a ternary's second
  // arm, a `case` label. A type name is exactly what the user types next in
  // the first of those.
  if (character >= 2) {
    const twoBefore = lineText.substring(character - 2, character);
    const twoCharCtx = tryTwoCharTrigger(twoBefore, rootNode, line, character - 2);
    if (twoCharCtx) return twoCharCtx;
  }

  if (lineText[character - 1] === "(") {
    const callee = findCalleeBeforeOpenParen(rootNode, line, character - 1);
    if (callee) {
      return { type: "call_args", calleeNode: callee, calleeName: callee.text };
    }
  }

  return { type: "unqualified" };
}

function tryTwoCharTrigger(
  twoBefore: string,
  rootNode: Node,
  line: number,
  pos: number,
): TriggerContext | null {
  if (twoBefore === "::") {
    const lhs = findLhsBeforePosition(rootNode, line, pos);
    if (lhs) return { type: "scope", scopeNode: lhs };
  }

  return null;
}

import { findLhsBeforePosition, findCalleeBeforeOpenParen } from "./completionTriggerResolve.js";

// ---------------------------------------------------------------------------
// Reset (for testing)
// ---------------------------------------------------------------------------

/**
 * Reset cached indices. Used in tests to avoid state leaking between runs.
 */
export function resetCompletionCache(): void {
  resetStdlibCache();
  resetAutoImportCache();
}

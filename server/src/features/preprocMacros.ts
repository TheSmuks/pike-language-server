/**
 * Preprocessor handling for the declaration pass: `#define` macros and
 * `#include` directives.
 *
 * `#define` is a `preproc_define` node with a `name` field, an optional
 * `parameters` field (present exactly when the macro is function-like) and an
 * optional `body`. Identifiers inside the body are real nodes, so every other
 * feature can resolve them by position.
 *
 * `#include` IS structured (`preproc_include` with a `string_literal` or
 * `system_lib_string` `path` child); we record it as an `include` declaration
 * whose `name` is the raw path text. wireIncludes (scopeBuilder) later resolves
 * it and merges the target file's symbols.
 */
import type { Node } from 'web-tree-sitter';
import type { BuildState } from './symbolTable';
import {
  toRange,
  addDeclaration,
  currentScopeId,
  pushScope,
  popScope,
} from './scopeBuilder';

/**
 * Add a `macro` declaration for a `#define` to the current scope. Returns true
 * when handled (so the caller can stop descending).
 */
export function collectPreprocDefine(node: Node, state: BuildState): boolean {
  const nameNode = node.childForFieldName('name');
  if (!nameNode) return false;

  const params = node.childForFieldName('parameters');
  addDeclaration(state, {
    name: nameNode.text,
    kind: 'macro',
    nameRange: toRange(nameNode),
    range: toRange(node),
    scopeId: currentScopeId(state),
    // A parameter list is only parsed when the paren abuts the name, which is
    // exactly the rule that makes a macro function-like.
    functionLike: params !== null,
  });

  if (params) collectMacroParameters(node, params, nameNode.text, state);
  return true;
}

/**
 * Declare a function-like macro's parameters in a scope of their own.
 *
 * They used to be skipped outright — the reference collector had an explicit
 * `if (parameters.has(name)) continue` — which kept them from resolving to the
 * wrong thing but left 1,831 positions across Roxen 6.1 with no answer at all:
 * every `X` and `Y` in `#define LOC_M(X,Y) _STR_LOCALE("roxen_message",X,Y)`,
 * on both the parameter list and its uses in the body.
 *
 * A scope rather than a flat declaration, because a macro parameter *shadows*.
 * Pike's preprocessor substitutes textually, so with `int X = 100;` at file
 * level and `#define F(X) (X + X)`, `F(1)` evaluates to 2 — verified against
 * 8.0.1116, and `cpp()` shows the substitution. Resolving the `X` in that body
 * to the file's `X` would be a wrong answer; the innermost-scope lookup now
 * finds the parameter first and falls through to the file only for names the
 * macro does not bind.
 */
function collectMacroParameters(
  node: Node,
  params: Node,
  macroName: string,
  state: BuildState,
): void {
  const macroScope = pushScope(state, 'macro', toRange(node));
  for (const param of params.children) {
    if (param.type !== 'preproc_param') continue;
    const name = param.childForFieldName('name');
    if (!name) continue;
    addDeclaration(state, {
      name: name.text,
      kind: 'macro_parameter',
      nameRange: toRange(name),
      // The whole `preproc_param`, so a varargs `Y...` reads as written.
      range: toRange(param),
      scopeId: macroScope,
      declaredType: `parameter of ${macroName}`,
    });
  }
  popScope(state);
}

/**
 * Record a `#include` directive as an `include` declaration in the current
 * scope. The `name` is the raw path node text (with quotes or angle brackets);
 * wireIncludes derives system-vs-quoted from the leading delimiter.
 */
export function collectPreprocInclude(node: Node, state: BuildState): void {
  const pathNode = node.childForFieldName('path');
  if (!pathNode) return;
  const name = pathNode.text;
  if (name.length === 0) return;

  addDeclaration(state, {
    name,
    kind: 'include',
    nameRange: toRange(pathNode),
    range: toRange(node),
    scopeId: currentScopeId(state),
  });
}

/** How far before a name in a macro its receiver is read. All that stands before it took seconds in a body of 60 KB. */
const RECEIVER_CHARS_MAX = 500;

/** The code before a name of a macro, up to its operator. However much space follows the arrow, the arrow is in it. */
export const beforeName = (code: string, offset: number): string => code.slice(0, offset).trimEnd().slice(-RECEIVER_CHARS_MAX);

/** `this::name` and `this->name` name this class's own member, which scopes find. */
export function namesOwnMember(before: string): boolean {
  return /(?:::|\bthis(?:_object\(\))?\s*->)\s*$/.test(before);
}

/**
 * What a name in a macro body is a member of, from the text before it: the
 * module path in `RXML.Type`, "" for any other receiver (`f(x)->name`), null
 * when it is no member. The body's tokens carry no operators to read it from.
 */
export function macroReceiver(before: string): string | null {
  if (!/(?:->|\.|::)\s*$/.test(before) || /\.\.\s*$/.test(before)) return null;
  const path = /(?:^|[^\w.>:)\]])((?:[A-Za-z_]\w*\.)+)$/.exec(before);
  return path ? path[1].slice(0, -1) : '';
}

/**
 * The receiver written before a member in a macro body: `ctx->id` for
 * `misc` in `f(ctx->id->misc)`. Null when it is more than a chain of names.
 */
export function macroReceiverExpression(before: string): string | null {
  const chain = /(?<!\w|(?:->|\.|::)\s*)([A-Za-z_]\w*(?:\s*(?:->|\.)\s*[A-Za-z_]\w*)*)\s*(?:->|\.)\s*$/.exec(before);
  return chain ? chain[1] : null;
}

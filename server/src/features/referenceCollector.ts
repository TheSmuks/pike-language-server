/**
 * Reference collector: walks the tree-sitter AST to collect
 * references and resolve them against the symbol table (pass 2).
 *
 * Extracted from symbolTable.ts (US-032/US-033).
 */
import type { Node } from 'web-tree-sitter';
import type { BuildState } from './symbolTable';
import { toLoc } from './scope-helpers';
import { resolveName, findEnclosingClassDecl } from './scope-helpers';
import { firstIndexAtOrAfter } from '../util/sortedSearch';
import type { TypedNode } from './typedDescendants';
import { collectPostfixRef } from './postfixRefs';
import { resolveScoped, collectScopeQualifierRef } from './scopeRefs';
import { scopeQualifierText } from './scopeQualifier';
import { macroReceiver, namesOwnMember } from './preprocMacros';
import { PIKE_KEYWORDS } from './pikeKeywords';
import { propertyNameOf } from './identifierText';

// ---------------------------------------------------------------------------
// Reference collection and resolution
// ---------------------------------------------------------------------------

/** Node types that hold references. Keep in sync with `dispatchReferences`. */
export const REFERENCE_NODE_TYPES: ReadonlySet<string> = new Set([
  'identifier_expr',
  'scope_expr',
  'this_expr',
  'postfix_expr',
  'type',
  'id_type',
  'function_decl',
  'inherit_decl',
  'import_decl',
  'preproc_define',
  'preproc_if',
  'preproc_undef',
  'macro_invocation',
  'macro_invocation_stmt',
  'macro_invocation_bare_stmt',
  'macro_statement',
]);

/**
 * Collect every reference among `nodes`, the tree's reference nodes in
 * document order (other nodes are ignored).
 *
 * ERROR nodes need no special case: what tree-sitter recovered inside them is
 * in the list like everything else, so a half-typed statement does not clear
 * the references of the whole file.
 */
export function collectReferences(nodes: TypedNode[], state: BuildState): void {
  const callees = new Set<number>();
  const idTypeStarts = nodes
    .filter(({ type }) => type === 'id_type')
    .map(({ node }) => node.startIndex);

  let skipUntil = 0;
  for (const { node, type } of nodes) {
    if (!REFERENCE_NODE_TYPES.has(type)) continue;
    if (node.startIndex < skipUntil) continue;
    // The inherit or import declaration itself represents the relationship;
    // the names in its path are not references of their own.
    if (type === 'inherit_decl' || type === 'import_decl') {
      skipUntil = node.endIndex;
      continue;
    }
    // Most types are built-in (`int`, `string`) and name nothing.
    if (type === 'type' && !hasStartWithin(idTypeStarts, node)) continue;
    dispatchReferences(type, node, state, callees);
  }
}

/** True when a sorted start offset lies inside `node`, a zero-width recovery token at its end included. */
function hasStartWithin(starts: number[], node: Node): boolean {
  const first = firstIndexAtOrAfter(starts, node.startIndex);
  return first < starts.length && starts[first] <= node.endIndex;
}

/** Route `node` to the handler for its type. Keep in sync with REFERENCE_NODE_TYPES. */
function dispatchReferences(type: string, node: Node, state: BuildState, callees: Set<number>): void {
  switch (type) {
    case 'identifier_expr':
      collectIdentifierRef(node, state, callees.has(node.id));
      break;
    case 'scope_expr':
      collectScopeRef(node, state);
      break;
    case 'this_expr':
      collectThisRef(node, state);
      break;
    case 'postfix_expr':
      recordCallee(node, callees);
      collectPostfixRef(node, state);
      break;
    case 'type':
      collectTypeRefsRecursive(node, state);
      break;
    case 'function_decl':
      // Collect return type references for rename-through-return-types.
      // When renaming class Dog → Cat, `Dog f()` should also be renamed.
      collectFunctionReturnTypeRefs(node, state);
      collectSecondAccessorRef(node, state);
      break;
    case 'preproc_define':
      collectPreprocDefineRefs(node, state);
      break;
    case 'preproc_if':
    case 'preproc_undef':
      collectPreprocConditionRefs(node, state);
      break;
    // A call whose arguments only a macro can take (`ENTER(mixed id = x)`,
    // `TRY (x, ;)`). Its name is a direct child, not an identifier_expr.
    case 'macro_invocation':
    case 'macro_invocation_stmt':
    case 'macro_invocation_bare_stmt':
    case 'macro_statement':
      collectIdentifierRef(node, state, true);
      break;
    default:
      break;
  }
}

/**
 * `` void `total=(int v) `` after `` int `total() ``: the two are one member,
 * declared by the first (`propertyNameOf`), so the second is a place that
 * names it.
 */
function collectSecondAccessorRef(node: Node, state: BuildState): void {
  const nameNode = node.childForFieldName('name');
  const name = nameNode && propertyNameOf(nameNode.text);
  if (!name) return;
  const declId = resolveName(name, node, state);
  const decl = declId === null ? undefined : state.declMap.get(declId);
  const start = toLoc(nameNode.startPosition);
  const isDeclaredElsewhere = decl !== undefined && decl.sourceUri === undefined &&
    (decl.nameRange.start.line !== start.line || decl.nameRange.start.character !== start.character);
  if (!isDeclaredElsewhere) return;
  state.references.push({
    name, loc: { ...start, character: start.character + 1 }, kind: 'identifier', resolvesTo: declId, confidence: 'high',
  });
}

// ---------------------------------------------------------------------------
// Function return type references
// ---------------------------------------------------------------------------

/**
 * Collect function return type references.
 * For `Dog f()`, collects `Dog` as a type_ref to the Dog class declaration.
 * This enables rename-through-return-types: renaming Dog → Cat also updates `Dog f()`.
 */
function collectFunctionReturnTypeRefs(node: Node, state: BuildState): void {
  const returnType = node.childForFieldName('return_type');
  if (!returnType) return;

  // Walk the return_type subtree to find id_type > identifier
  collectTypeRefsRecursive(returnType, state);
}

/**
 * Record every identifier an `id_type` names, not only the first.
 *
 * A dotted type is a path: `Stdio.File` names the member `File` of the module
 * `Stdio`. Recording just `Stdio` left the cursor on `File` sitting on no
 * reference at all, so highlight, references and rename all went silent there
 * — while the identical `Stdio.File()` one line over, in expression position,
 * answered fine.
 *
 * Only the head is resolved by name. A later segment is a member of what
 * precedes it, not something in scope, and resolving it as a scope lookup
 * would happily point `File` at any local class of that name.
 */
function collectIdTypeRefs(idType: Node, state: BuildState): void {
  const identifiers = idType.children.filter(c => c.type === 'identifier');
  for (let i = 0; i < identifiers.length; i++) {
    const ident = identifiers[i];
    if (i === 0) {
      const declId = resolveName(ident.text, ident, state);
      state.references.push({
        name: ident.text,
        loc: toLoc(ident.startPosition),
        kind: 'type_ref',
        resolvesTo: declId,
        confidence: declId !== null ? 'high' : 'low',
      });
      continue;
    }
    state.references.push({
      name: ident.text,
      loc: toLoc(ident.startPosition),
      kind: 'dot_access',
      resolvesTo: null,
      confidence: 'low',
      lhsName: identifiers[i - 1].text,
    });
  }
}

/**
 * References inside a `#define` body.
 *
 * A macro body is a token sequence rather than an expression, so its
 * identifiers are bare `identifier` nodes that no expression rule dispatches.
 * Collecting them here is what lets hover, go-to-definition and references
 * answer anywhere inside a macro, and what stops a symbol whose only use is a
 * macro body from being reported as unused.
 *
 * Only keywords are dropped. They reach here spelled as identifiers, because
 * a body has no keyword positions for the lexer to recognise them in, and they
 * name nothing — 618 of Roxen's macro-body identifiers are `if`, `while`,
 * `string` and the like.
 *
 * A macro's own parameters used to be dropped too, on the reasoning that
 * resolving them against the enclosing scope would point them at unrelated
 * declarations sharing the name. That reasoning was right and the remedy was
 * not: `collectPreprocDefine` now declares them in a scope of the macro's own,
 * so they resolve to themselves and shadow the file exactly as Pike's textual
 * substitution does.
 */
function collectPreprocDefineRefs(node: Node, state: BuildState): void {
  const body = node.childForFieldName('body');
  if (!body) return;
  const bodyText = body.text;

  for (const child of body.children) {
    if (child.type !== 'identifier') continue;
    const name = child.text;
    // Keywords only. A macro parameter used to be skipped here too, which is
    // why `X` in `#define F(X) (X + X)` answered nothing; it now resolves to
    // the parameter declared in the macro's own scope, which shadows the file
    // exactly as Pike's textual substitution does.
    if (PIKE_KEYWORDS.has(name)) continue;

    const before = textBefore(bodyText, child.startIndex - body.startIndex);
    const bound = resolveName(name, child, state);
    // The preprocessor puts the argument in place of a parameter anywhere,
    // `args->X` included.
    const isParameter = bound !== null && state.declMap.get(bound)?.kind === 'macro_parameter';
    const receiver = isParameter || namesOwnMember(before) ? null : macroReceiver(before);
    const declId = receiver === null ? bound : null;
    state.references.push({
      name,
      loc: toLoc(child.startPosition),
      kind: 'identifier',
      resolvesTo: declId,
      confidence: declId !== null ? 'high' : 'low',
      inMacro: true,
      ...(receiver === null ? {} : { lhsName: receiver }),
    });
  }
}

/** How far before a name in a macro its receiver is read. All that stands before it took seconds in a body of 60 KB. */
const RECEIVER_CHARS_MAX = 500;

const textBefore = (body: string, offset: number): string => body.slice(Math.max(0, offset - RECEIVER_CHARS_MAX), offset);

/**
 * Names a `#if` condition can contain that are not Pike symbols.
 *
 * These are directives of the preprocessor's own expression language, not
 * functions — `pike -e` accepts `#if efun(sprintf)` while warning the form is
 * deprecated, and none of the three is resolvable as a Pike identifier. Left in,
 * every `#if constant(X)` in the corpus would record an unresolved reference to
 * `constant`.
 */
const PREPROC_OPERATORS = new Set(['defined', 'constant', 'efun']);

/**
 * References inside a conditional directive: `#ifdef X`, `#if constant(Y)`,
 * `#undef Z`.
 *
 * The names that decide what compiles are written here, and until the grammar
 * modelled these directives they sat inside one opaque token — 2316 identifier
 * occurrences across the Roxen corpus at which no position-driven capability
 * could answer. Like a macro body, a condition is a token sequence rather than
 * an expression, so its identifiers are bare `identifier` nodes that no
 * expression rule dispatches.
 */
function collectPreprocConditionRefs(node: Node, state: BuildState): void {
  for (const child of node.children) {
    const isBody = child.type === 'preproc_body';
    const bodyText = isBody ? child.text : '';
    const identifiers = child.type === 'identifier' ? [child]
      : isBody ? child.children.filter(c => c.type === 'identifier')
      : [];
    for (const id of identifiers) {
      const name = id.text;
      if (PIKE_KEYWORDS.has(name) || PREPROC_OPERATORS.has(name)) continue;

      const before = textBefore(bodyText, Math.max(0, id.startIndex - child.startIndex));
      // `this::name` names this class's own member, which scopes already find.
      const receiver = isBody && !namesOwnMember(before) ? macroReceiver(before) : null;
      const declId = receiver === null ? resolveName(name, id, state) : null;
      state.references.push({
        name,
        loc: toLoc(id.startPosition),
        kind: 'identifier',
        resolvesTo: declId,
        confidence: declId !== null ? 'high' : 'low',
        inMacro: true,
        ...(receiver === null ? {} : { lhsName: receiver }),
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Identifier, scope, this, and postfix references
// ---------------------------------------------------------------------------

function collectIdentifierRef(node: Node, state: BuildState, isCallee: boolean): void {
  const nameNode = node.childForFieldName('name') ?? node.childForFieldName('macro');
  if (!nameNode) return;

  const name = nameNode.text;
  const declId = resolveName(name, node, state);

  state.references.push({
    name,
    loc: toLoc(nameNode.startPosition),
    kind: isCallee ? 'call' : 'identifier',
    resolvesTo: declId,
    confidence: declId !== null ? 'high' : 'low',
  });
}

/**
 * Record the identifier_expr that `call` calls, when it is `name(...)`.
 *
 * tree-sitter-pike represents a call as a postfix_expr with the callee in the
 * first child and an argument_list later in the same postfix_expr. Following
 * the first-child spine keeps ordinary arguments (`write(arglist)`) as
 * identifiers while classifying the unresolved callee (`write`) as a
 * function-shaped token.
 *
 * Going down from each call, not up from each identifier: tree-sitter finds a
 * node's parent by descending from the root, so asking every identifier for
 * its ancestors cost its depth in the tree several times over. The call comes
 * before its callee in document order, so the answer is ready in time.
 */
function recordCallee(call: Node, callees: Set<number>): void {
  if (!hasArgumentList(call)) return;
  let callee = call.children[0];
  // Bounded: every step descends one level of a finite tree.
  while (callee && isTransparentCalleeWrapper(callee)) callee = callee.children[0];
  if (callee?.type === 'identifier_expr') callees.add(callee.id);
}

function isTransparentCalleeWrapper(node: Node): boolean {
  const type = node.type;
  if (type !== 'primary_expr' && type !== 'postfix_expr') return false;
  if (type === 'postfix_expr' && node.children.length !== 1) return false;
  return !hasArgumentList(node);
}

function hasArgumentList(node: Node): boolean {
  // The first child is the callee, so a lone child is never an argument list.
  for (let i = 1; i < node.children.length; i++) {
    if (node.children[i].type === 'argument_list') return true;
  }
  return false;
}

function collectScopeRef(node: Node, state: BuildState): void {
  const nameNode = node.childForFieldName('name');
  const scopeNode = node.childForFieldName('scope');
  if (!nameNode) return;

  const name = nameNode.text;

  // Resolve via scope specifier (e.g., A::foo, ::create)
  let declId: number | null = null;
  if (scopeNode) {
    declId = resolveScoped(name, scopeNode, node, state);
    collectScopeQualifierRef(scopeNode, state);
  }

  state.references.push({
    name,
    loc: toLoc(nameNode.startPosition),
    // `Outer::this` leads to the class but does not spell it: renaming the
    // class must leave it alone, as it does a plain `this`.
    kind: name === 'this' ? 'this_ref' : 'scope_access',
    resolvesTo: declId,
    confidence: declId !== null ? 'medium' : 'low',
    // Recorded even when resolution succeeded: the cross-file fallback needs
    // it to tell `B::shared` from `A::shared`, and without it that fallback
    // answered whichever inherit came first.
    scopeQualifier: scopeNode ? scopeQualifierText(scopeNode) : undefined,
  });
}

function collectThisRef(node: Node, state: BuildState): void {
  // Find enclosing class scope
  const classDecl = findEnclosingClassDecl(node, state);
  state.references.push({
    name: node.text,
    loc: toLoc(node.startPosition),
    kind: 'this_ref',
    resolvesTo: classDecl,
    confidence: classDecl !== null ? 'high' : 'low',
  });
}

// ---------------------------------------------------------------------------
// Type references
// ---------------------------------------------------------------------------

function collectTypeRefsRecursive(node: Node, state: BuildState): void {
  for (const child of node.children) {
    if (child.type === 'id_type') {
      // id_type contains identifier or scope_expr
      collectIdTypeRefs(child, state);
    } else if (
      child.type === 'type' ||
      child.type === 'union_type' ||
      child.type === 'intersection_type' ||
      child.type === 'generic_type' ||
      child.type === 'function_type' ||
      child.type === 'array_type' ||
      child.type === 'mapping_type' ||
      child.type === 'multiset_type'
    ) {
      collectTypeRefsRecursive(child, state);
    }
  }
}

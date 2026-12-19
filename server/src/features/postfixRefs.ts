/**
 * Postfix member-access reference collection and resolution.
 *
 * Handles `a.b.c` (dot), `obj->a->b` (arrow), and mixed `a.b->c.d` chains.
 *
 * Extracted from referenceCollector.ts to keep that file under the
 * 500-line TigerStyle limit. The four functions in this module share a
 * single concern: figuring out which declaration (if any) a chained
 * member access resolves to, and recording the reference with the
 * correct `lhsName` so downstream type resolution and chain coloring
 * see the right receiver for each segment.
 */

import type { Node } from 'web-tree-sitter';
import type { BuildState, Declaration, Scope } from './symbolTable';
import { PRIMITIVE_TYPES } from './symbolTable';
import { toLoc, resolveTypeName } from './scope-helpers';
import { elementTypeOf } from './typeResolver';
import {
  resolveName,
  findDeclInScope,
  declarationsNamed,
} from './scope-helpers';

/**
 * Extract the rightmost identifier text from a postfix_expr LHS chain.
 *
 * For `d->bark`, the LHS subtree is a primary_expr containing the
 * identifier 'd' — return 'd'.
 *
 * For `Container.Something.Else` evaluated at the second `.`, the LHS
 * subtree is the *nested* postfix_expr `Container.Something` (not just
 * the immediately-preceding identifier). The LHS name is the rightmost
 * identifier of that subexpression: 'Something'. Returning the leftmost
 * ('Container') would erase the distinction between accesses and
 * collapse chain coloring.
 *
 * Returns the identifier text, or undefined if not found.
 */
export function extractLhsIdentifier(lhsNode: Node | undefined): string | undefined {
  if (!lhsNode) return undefined;
  if (lhsNode.type === 'identifier' || lhsNode.type === 'magic_identifier') {
    return lhsNode.text;
  }
  // Walk the subtree. The LHS is the rightmost identifier in a
  // postfix chain (e.g. for `a.b.c` evaluated at the second `.`,
  // the LHS is `c` of the nested `a.b.c` subtree). Descend via the
  // last child, not the first — children of postfix_expr are arranged
  // [lhs, op, member] with the member as the last child.
  if (lhsNode.childCount > 0) {
    const child = lhsNode.child(lhsNode.childCount - 1);
    return child ? extractLhsIdentifier(child) : undefined;
  }
  return undefined;
}

/**
 * Describe the receiver of a member access: its identifier, and whether it was
 * subscripted (`items[k]->m` rather than `single->m`).
 *
 * A subscript changes which type owns the member. `items` is a
 * `mapping(string:Item)`, but `items[k]` is an `Item` — looking the member up
 * on the container finds nothing.
 */
function describeReceiver(lhsNode: Node | undefined): { name?: string; indexed: boolean } {
  if (!lhsNode) return { indexed: false };

  // A subscript is [base, '[', index…, ']'] — the base is the receiver, and
  // extractLhsIdentifier cannot find it because it descends via the LAST
  // child, which here is the ']' token.
  const closing = lhsNode.child(lhsNode.childCount - 1);
  if (lhsNode.type === 'postfix_expr' && closing?.type === ']') {
    return { name: extractLhsIdentifier(lhsNode.child(0) ?? undefined), indexed: true };
  }
  return { name: extractLhsIdentifier(lhsNode), indexed: false };
}

export function collectPostfixRef(node: Node, state: BuildState): void {
  const children = node.children;

  // `a->b` is [receiver, operator, member]: anything shorter accesses nothing.
  if (children.length < 3) return;

  for (let i = 0; i < children.length; i++) {
    const operator = children[i].type;

    const isArrowOp = operator === '->' || operator === '->?' || operator === '?->';
    const isDotOp = operator === '.';
    if (!isArrowOp && !isDotOp) continue;

    const memberNode = children[i + 1];
    if (!memberNode || (memberNode.type !== 'identifier' && memberNode.type !== 'magic_identifier')) continue;

    const memberName = memberNode.text;
    const { name: lhsName, indexed } = describeReceiver(children[i - 1]);
    const kind = isArrowOp ? 'arrow_access' : 'dot_access';

    const { resolvesTo, confidence } = resolvePostfixMember(lhsName, memberName, node, state, indexed);

    state.references.push({
      name: memberName,
      loc: toLoc(memberNode.startPosition),
      kind,
      resolvesTo,
      confidence,
      lhsName,
    });
  }
}

/** Resolve a postfix member access to its declaration, if possible. */
function resolvePostfixMember(
  lhsName: string | undefined,
  memberName: string,
  node: Node,
  state: BuildState,
  indexed = false,
): { resolvesTo: number | null; confidence: 'high' | 'low' } {
  if (!lhsName) return { resolvesTo: null, confidence: 'low' };

  // resolveName, not findDeclInScope: the latter checks only the given scope
  // and its inherited scopes, never the PARENT chain. A field declared on the
  // class is invisible from inside a method body, so the receiver was not
  // found and the member never resolved — which is why documentHighlight
  // returned nothing on `obj->member` while definition, taking a different
  // path, resolved it fine.
  const lhsDeclId = resolveName(lhsName, node, state);
  if (lhsDeclId === null) return { resolvesTo: null, confidence: 'low' };

  const lhsDecl = state.declMap.get(lhsDeclId);
  if (!lhsDecl) return { resolvesTo: null, confidence: 'low' };

  const declaredTypeName = resolveTypeName(lhsDecl);
  if (!declaredTypeName) return { resolvesTo: null, confidence: 'low' };

  // Through a subscript the member belongs to the ELEMENT type, not the
  // container: `items` is a mapping, `items[k]` is what the mapping holds.
  const typeName = indexed ? elementTypeOf(declaredTypeName) : declaredTypeName;
  if (!typeName || PRIMITIVE_TYPES.has(typeName)) return { resolvesTo: null, confidence: 'low' };

  const typeClassDecl = classesOf(state).declByName.get(typeName);
  if (!typeClassDecl) return { resolvesTo: null, confidence: 'low' };

  return findMemberInClassScope(memberName, typeClassDecl, state);
}

/** The file's classes, looked up once per member access. */
interface ClassIndex {
  /** First declared class of each name. */
  declByName: Map<string, Declaration>;
  /** Class scopes by the scope they are declared in, in declaration order. */
  scopesByParent: Map<number | null, Scope[]>;
}

const classIndexes = new WeakMap<BuildState, ClassIndex>();

/**
 * Index the classes the first time the reference pass asks. Declarations and
 * scopes are final by then: inheritance and include wiring run before it.
 */
function classesOf(state: BuildState): ClassIndex {
  let index = classIndexes.get(state);
  if (index) return index;
  index = { declByName: new Map(), scopesByParent: new Map() };
  for (const decl of state.declarations) {
    if (decl.kind !== 'class') continue;
    if (!index.declByName.has(decl.name)) index.declByName.set(decl.name, decl);
  }
  for (const scope of state.scopes) {
    if (scope.kind !== 'class') continue;
    const siblings = index.scopesByParent.get(scope.parentId);
    if (siblings) siblings.push(scope);
    else index.scopesByParent.set(scope.parentId, [scope]);
  }
  classIndexes.set(state, index);
  return index;
}

/**
 * Search for a member in the class scope associated with the resolved type
 * declaration.  Uses range overlap to find the class body scope, matching
 * the pattern documented in architecture-gotchas.md: class declarations live
 * in FILE scope but class MEMBERS live in the CLASS scope whose range
 * overlaps the class declaration.
 */
function findMemberInClassScope(
  memberName: string,
  typeClassDecl: Declaration,
  state: BuildState,
): { resolvesTo: number | null; confidence: 'high' | 'low' } {
  // Find the class body scope whose range overlaps the class declaration.
  // The class scope is a child of the scope containing the class declaration
  // (typically file scope), and its range is contained within the declaration
  // range.
  for (const scope of classesOf(state).scopesByParent.get(typeClassDecl.scopeId) ?? []) {
    if (scope.range.start.line >= typeClassDecl.range.start.line &&
        scope.range.start.line <= typeClassDecl.range.end.line) {
      const own = declarationsNamed(scope, memberName, state);
      if (own.length > 0) return { resolvesTo: own[0], confidence: 'high' };
      // Also check inherited scopes for the member.
      for (const inheritedId of scope.inheritedScopes) {
        const match = findDeclInScope(memberName, inheritedId, state);
        if (match !== null) return { resolvesTo: match, confidence: 'high' };
      }
    }
  }
  return { resolvesTo: null, confidence: 'low' };
}

/**
 * Block-statement declaration collectors — for, foreach, if, while, do-while,
 * switch, catch, and simple declarations.
 *
 * Extracted from declarationCollector.ts to keep it under 500 lines.
 */

import type { Node } from 'web-tree-sitter';
import type { BuildState, DeclKind } from './symbolTable';
import {
  toRange,
  getNameNodes,
  extractTypeText,
  extractInitializerType,
  currentScopeId,
  pushScope,
  popScope,
  addDeclaration,
} from './scopeBuilder';
import { DECL_KIND_MAP } from './declarationCollector';

// ---------------------------------------------------------------------------
// Block statement collectors
// ---------------------------------------------------------------------------

export function collectForStatement(node: Node, state: BuildState): void {
  // for_init_decl introduces a scope
  pushScope(state, 'for', toRange(node));

  // for_statement has initializer, body, and condition fields (tree-sitter-pike v1.1.1+)
  const initializer = node.childForFieldName('initializer');
  if (initializer) {
    // for_init_decl grammar: field('type', $.type), commaSep1(seq(field('name', $.identifier), ...))
    // Use childrenForFieldName('name') to get only the variable name identifiers,
    // not the type identifiers (which would be picked up by walking bare 'identifier' children).
    const scopeId = currentScopeId(state);
    for (const nameNode of initializer.childrenForFieldName('name')) {
      addDeclaration(state, {
        name: nameNode.text,
        kind: 'variable',
        nameRange: toRange(nameNode),
        range: toRange(initializer),
        scopeId,
      });
    }
    // Initial values may hold a lambda or a sscanf with variables of its own.
    const values = initializer.type === 'for_init_decl'
      ? initializer.childrenForFieldName('value')
      : [initializer];
    for (const value of values) collectDeclarations(value, state);
  }
  for (const field of ['condition', 'update']) {
    const expression = node.childForFieldName(field);
    if (expression) collectDeclarations(expression, state);
  }

  const body = node.childForFieldName('body');
  if (body) {
    collectDeclarations(body, state);
  }

  popScope(state);
}

// Re-import collectDeclarations for recursive calls
import { collectDeclarations } from './declarationCollector';

export function collectForeachStatement(node: Node, state: BuildState): void {
  pushScope(state, 'foreach', toRange(node));

  // foreach_lvalues is an unnamed child — find it by type, not by field name
  let lvals: Node | null = null;
  for (let i = 0; i < node.childCount; i++) {
    const child = node.child(i);
    if (child && child.type === 'foreach_lvalues') {
      lvals = child;
      break;
    }
  }
  if (lvals) collectDeclarations(lvals, state);

  const iterator = node.childForFieldName('iterator');
  if (iterator) collectDeclarations(iterator, state);

  const body = node.childForFieldName('body');
  if (body) {
    collectDeclarations(body, state);
  }

  popScope(state);
}

/** Nodes that declare a name in the middle of an expression. */
const CONDITION_DECLARATION_TYPES = ['cond_decl', 'typed_lvalue', 'array_destructure'];
/** Nodes in an expression with a body, where anything can be declared. */
const CONDITION_BODY_TYPES = ['lambda_expr', 'catch_expr', 'anon_class', 'block'];
const CONDITION_COLLECTED_TYPES = [...CONDITION_DECLARATION_TYPES, ...CONDITION_BODY_TYPES];

/**
 * Collect what a condition declares, inside a scope that also covers the body.
 *
 * Three forms declare there: `if (int ts = m[k])`, `if (sscanf(s, "%d", int c))`
 * and `if ([int a, int b] = pair())`. Pike keeps the name for the body and the
 * `else`, and drops it after the statement. A lambda or catch block in the
 * condition opens its own scope. Returns whether the caller must pop.
 */
function collectCondition(
  condition: Node | null,
  statement: Node,
  kind: 'if_cond' | 'while' | 'switch',
  state: BuildState,
): boolean {
  if (!condition) return false;
  // Most conditions hold none of these, and this runs for every `if`.
  const found = condition.descendantsOfType(CONDITION_COLLECTED_TYPES);
  if (found.length === 0) return false;
  const declares = found.some((n) => n !== null && CONDITION_DECLARATION_TYPES.includes(n.type));
  if (declares) pushScope(state, kind, toRange(statement));
  collectDeclarations(condition, state);
  return declares;
}

/** Collect a branch or loop body in a block scope of its own. */
function collectBody(body: Node | null, state: BuildState): void {
  if (!body) return;
  pushScope(state, 'block', toRange(body));
  collectDeclarations(body, state);
  popScope(state);
}

export function collectIfStatement(node: Node, state: BuildState): void {
  const hasScope = collectCondition(node.childForFieldName('condition'), node, 'if_cond', state);
  collectBody(node.childForFieldName('consequence'), state);
  collectBody(node.childForFieldName('alternative'), state);
  if (hasScope) popScope(state);
}

export function collectWhileStatement(node: Node, state: BuildState): void {
  const hasScope = collectCondition(node.childForFieldName('condition'), node, 'while', state);
  collectBody(node.childForFieldName('body'), state);
  if (hasScope) popScope(state);
}

export function collectDoWhileStatement(node: Node, state: BuildState): void {
  const body = node.childForFieldName('body');
  if (body) {
    pushScope(state, 'do_while', toRange(body));
    collectDeclarations(body, state);
    popScope(state);
  }
  const condition = node.childForFieldName('condition');
  if (condition) collectDeclarations(condition, state);
}

export function collectSwitchStatement(node: Node, state: BuildState): void {
  const hasScope = collectCondition(node.childForFieldName('value'), node, 'switch', state);
  collectBody(node.childForFieldName('body'), state);
  if (hasScope) popScope(state);
}

/**
 * `type name` as an assignment target: a foreach variable, `sscanf(s, f, int c)`.
 *
 * kind is 'variable', not 'parameter': these are locals, not arguments to a
 * call. As parameters, a loop variable was reported by the unused-parameter rule
 * and silenced with it. The untyped form (`foreach(items; k; v)`) assigns to
 * variables that already exist and declares nothing.
 */
export function collectTypedLvalue(node: Node, state: BuildState): void {
  addTypedName(node.childForFieldName('name'), node.childForFieldName('type'), state);
}

/** `[string file, int mtime] = cv;` — each `type name` pair declares a local. */
export function collectArrayDestructure(node: Node, state: BuildState): void {
  let type: Node | null = null;
  for (const child of node.namedChildren) {
    if (!child) continue;
    if (child.type === 'identifier' && type) addTypedName(child, type, state);
    if (child.type === 'array_destructure') collectArrayDestructure(child, state);
    type = child.type === 'type' ? child : null;
  }
}

function addTypedName(name: Node | null, type: Node | null, state: BuildState): void {
  if (!name) return;
  addDeclaration(state, {
    name: name.text,
    kind: 'variable',
    nameRange: toRange(name),
    range: toRange(name),
    scopeId: currentScopeId(state),
    ...(type ? { declaredType: type.text } : {}),
  });
}

/**
 * Collect a catch expression: push a 'catch' scope for its block, or for the
 * expression in `catch (expr)`.
 */
export function collectCatchExpr(node: Node, state: BuildState): void {
  // `catch { … }` has the block as its `value`. In `catch (expr)` the field
  // is the parenthesis, and the expression can hold a lambda with
  // declarations of its own.
  const value = node.childForFieldName('value');
  const block = value?.type === 'block' ? value : null;
  pushScope(state, 'catch', toRange(block ?? node));
  for (const child of block ? [block] : node.children) collectDeclarations(child, state);
  popScope(state);
}

export function collectSimpleDecl(node: Node, state: BuildState): void {
  const scopeId = currentScopeId(state);
  const kind = DECL_KIND_MAP[node.type];
  if (!kind) return;

  // Unwrap declaration wrapper
  const decl = node.type === 'declaration' ? node.firstChild : node;
  if (!decl || decl.isError) return;

  const actualKind = DECL_KIND_MAP[decl.type];
  if (!actualKind) {
    for (const child of node.children) collectDeclarations(child, state);
    return;
  }

  if (decl.type === 'enum_decl') { collectEnumDecl(decl, state); return; }
  if (decl.type === 'inherit_decl' || decl.type === 'import_decl') { collectInheritDecl(decl, state); return; }

  // Typed constants (`constant int FOO = 1;`) are idiomatic Pike, but the
  // tree-sitter grammar has no rule for them: it binds the type identifier to
  // the `name` field and pushes the real name into a trailing ERROR node. Without
  // this recovery, the constant is (wrongly) named after its type and the real
  // name never becomes a symbol. Recover the real name from the ERROR node.
  if (decl.type === 'constant_decl') {
    const recovered = recoverTypedConstant(decl);
    if (recovered) {
      addDeclaration(state, {
        name: recovered.nameNode.text, kind: 'constant',
        nameRange: toRange(recovered.nameNode),
        range: toRange(decl),
        scopeId, declaredType: recovered.typeText,
      });
      return;
    }
  }

  collectNamedDecl(decl, actualKind, state, scopeId);
}

/**
 * Emit a symbol for each declared name of a plain variable/constant declaration
 * (Pike allows `int a, b, c;`), falling back to the `name` field when the
 * grammar exposes no name list.
 */
/**
 * A declaration's range, stopping before any statement it absorbed.
 *
 * When a statement is missing its `;`, tree-sitter opens an ERROR node instead
 * of inserting one, and the declaration swallows what follows: `int x = 1` with
 * `int y = 2;` under it yields a local_declaration spanning both lines. That
 * range is what inlay hints, code lenses, the outline and the enclosing-function
 * lookup all read, so each lands a line away from what it annotates — on every
 * keystroke until the `;` is typed.
 *
 * Clamped to the ERROR's start, which is where the declaration as WRITTEN ends.
 * A declaration that legitimately spans lines has no ERROR child and is
 * untouched. The grammar cannot be made to insert the missing `;` here; see
 * docs/superpowers/plans/2026-08-03-grammar-expression-cascade.md.
 */
function rangeWithoutAbsorbedStatement(decl: Node): ReturnType<typeof toRange> {
  const full = toRange(decl);
  const firstError = decl.children.find(child => child.isError);
  if (!firstError) return full;
  // Only clamp when the ERROR actually reaches past this line; an ERROR wholly
  // inside the declaration's own line means something else went wrong and the
  // written extent is still the full node.
  if (firstError.endPosition.row <= full.start.line) return full;
  return {
    start: full.start,
    end: { line: firstError.startPosition.row, character: firstError.startPosition.column },
  };
}

function collectNamedDecl(decl: Node, actualKind: DeclKind, state: BuildState, scopeId: number): void {
  const nameNodes = getNameNodes(decl);
  const typeText = extractTypeText(decl);
  const assignedType = (actualKind === 'variable' && (!typeText || typeText === 'mixed'))
    ? extractInitializerType(decl) : undefined;
  const modifiers = collectModifiers(decl);
  const programPath = actualKind === 'constant' ? programPathIn(decl.text) : undefined;

  const targets = nameNodes.length > 0 ? nameNodes : [decl.childForFieldName('name')];
  for (const nameNode of targets) {
    if (!nameNode) continue;
    addDeclaration(state, {
      name: nameNode.text, kind: actualKind,
      nameRange: toRange(nameNode),
      range: rangeWithoutAbsorbedStatement(decl),
      scopeId, declaredType: typeText, assignedType, modifiers,
      ...(modifiers?.includes('extern') ? { isPrototype: true } : {}),
      ...(programPath !== undefined ? { programPath } : {}),
    });
  }
}

/** The path in `constant Alias = Second;`, `= .Shapes.Circle;` and `= (program)"piece.pike";`. */
function programPathIn(constant: string): string | undefined {
  // Most values are longer: a table of a constant can be a whole file.
  const value = /^[^=]*=\s*(?:\(\s*program\s*\)\s*("[^"\\\n]*")|(\.?[A-Za-z_]\w*(?:\.\w+)*))\s*;?$/.exec(constant);
  return value?.[1] ?? value?.[2];
}

/**
 * Collect visibility/storage modifiers (`private`, `protected`, `public`,
 * `static`, `variant`, …) for a declaration. In tree-sitter-pike the modifiers
 * are `modifier` children of the enclosing `declaration` node, not of the inner
 * `variable_decl`/`constant_decl`, so look at the parent when present.
 */
export function collectModifiers(decl: Node): string[] | undefined {
  const mods: string[] = [];
  let node: Node | null = decl.parent?.type === 'declaration' ? decl.parent : decl;
  while (node) {
    for (const child of node.children) {
      if (child.type === 'modifier') mods.push(child.text);
    }
    // A modifier block — `private { … }` — applies its modifiers to every
    // declaration it wraps. Blocks nest through alternating declaration /
    // modifier_block nodes, and a class_body/block boundary ends the chain,
    // so a block's modifiers never leak into a wrapped class's own members.
    const parent: Node | null = node.parent;
    if (parent?.type === 'modifier_block') { node = parent; continue; }
    if (node.type === 'modifier_block' && parent?.type === 'declaration') { node = parent; continue; }
    break;
  }
  return mods.length > 0 ? mods : undefined;
}

/**
 * Recover the real name of a typed constant (`constant <type> <name> = ...`).
 * The grammar has no rule for a type before the name, so it misparses one of the
 * two identifiers into an ERROR node — and the shape is inconsistent (at file
 * scope the type takes the `name` field and the name lands in the ERROR; inside
 * a class it is reversed). Rather than depend on which slot is which, use
 * position: in `constant <type> <name> = <value>` the name is always the
 * rightmost identifier before the `=`. Returns null for untyped constants (one
 * identifier before `=`), which the grammar already handles correctly.
 */
function recoverTypedConstant(decl: Node): { nameNode: Node; typeText: string } | null {
  let eqIndex = Number.POSITIVE_INFINITY;
  for (const child of decl.children) {
    if (child.type === '=') { eqIndex = child.startIndex; break; }
  }
  const ids: Node[] = [];
  collectIdentifiersBefore(decl, eqIndex, ids);
  if (ids.length < 2) return null;
  ids.sort((a, b) => a.startIndex - b.startIndex);
  const nameNode = ids[ids.length - 1];
  const typeText = ids.slice(0, -1).map((n) => n.text).join(' ');
  return { nameNode, typeText };
}

/** Collect `identifier` nodes under `node` that start before `limit`. */
function collectIdentifiersBefore(node: Node, limit: number, out: Node[]): void {
  if (node.startIndex >= limit) return;
  if (node.type === 'identifier') { out.push(node); return; }
  for (const child of node.children) collectIdentifiersBefore(child, limit, out);
}

function collectEnumDecl(node: Node, state: BuildState): void {
  const scopeId = currentScopeId(state);
  const nameNode = node.childForFieldName('name');
  if (nameNode) {
    addDeclaration(state, {
      name: nameNode.text,
      kind: 'enum',
      nameRange: toRange(nameNode),
      range: toRange(node),
      scopeId,
    });
  }

  // Enum members
  for (const child of node.children) {
    if (child.type === 'enum_member') {
      const memberName = child.childForFieldName('name');
      if (memberName) {
        addDeclaration(state, {
          name: memberName.text,
          kind: 'enum_member',
          nameRange: toRange(memberName),
          range: toRange(child),
          scopeId,
        });
      }
    }
  }
}

/** The path of an inherit or import, without the spaces of `Some . Path`. */
export function inheritPathText(pathNode: Node): string {
  const { text } = pathNode;
  return text.startsWith('"') ? text : text.replace(/\s+/g, '');
}

function collectInheritDecl(node: Node, state: BuildState): void {
  const scopeId = currentScopeId(state);
  const aliasNode = node.childForFieldName('alias');
  const pathNode = node.childForFieldName('path');

  if (!pathNode) return;

  // Name is the path (class to look up). Alias is the local rename.
  // For `inherit Animal : creature`, name="Animal", alias="creature".
  // For `inherit Animal`, name="Animal", no alias.
  const kind = node.type === 'import_decl' ? 'import' : 'inherit';
  addDeclaration(state, {
    name: inheritPathText(pathNode),
    kind,
    nameRange: toRange(pathNode),
    range: toRange(node),
    scopeId,
    alias: aliasNode ? aliasNode.text : undefined,
    aliasRange: aliasNode ? toRange(aliasNode) : undefined,
  });
}

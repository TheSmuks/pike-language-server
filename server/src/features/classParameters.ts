/**
 * The members a class gets from the parameters in its head.
 *
 * `class W(string column) { … }` declares `column` as a member of W, which a
 * class that inherits W has too (Pike 8.0.1116).
 */

import type { Node } from 'web-tree-sitter';
import type { BuildState } from './symbolTable';
import { addDeclaration, currentScopeId, extractTypeText, toRange } from './scopeBuilder';

export function collectClassParameters(classNode: Node, state: BuildState): void {
  const parameters = classNode.children.find(c => c.type === 'parameters');
  for (const parameter of parameters?.children ?? []) {
    const name = parameter.type === 'parameter' ? parameter.childForFieldName('name') : null;
    if (!name) continue;
    const declaredType = extractTypeText(parameter);
    addDeclaration(state, {
      name: name.text,
      kind: 'variable',
      nameRange: toRange(name),
      range: toRange(parameter),
      scopeId: currentScopeId(state),
      ...(declaredType ? { declaredType } : {}),
    });
  }
}

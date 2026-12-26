/**
 * The declaration a member access points at: the `name` in `expr->name`,
 * `Module.name` and `Module.Type x`.
 */

import type { Node } from "web-tree-sitter";
import type { Reference, SymbolTable } from "./symbolTable";
import type { AccessResult } from "./accessResolver";
import type { ResolutionContext } from "./workspaceResolution";
import { ExpressionTyper, isAccessOperator } from "./expressionType";
import type { Value } from "./expressionValue";
import type { ReadText } from "./expressionSources";
import { isVague, type FlowOptions } from "./flowValues";
import { libraryPathOf } from "./libraryPath";
import { beforeName, macroReceiverExpression } from "./preprocMacros";
import { bindPath, memberOf, placeOfReference, scopeAt, targetOf, type Entity, type Place } from "./nameBinding";
import { codeOf } from "./receiverText";
import { PRIMITIVE_TYPES } from "./scope-helpers";
import { programName } from "./typeText";

/**
 * `isSettled` when the code before says what the receiver holds. If that has no
 * such member, no guess is right. Of what a function of the library gives the
 * typer knows no members; while that is the first value, the table can.
 */
export interface AccessTarget { found: AccessResult | null; isSettled: boolean }

export async function resolveAccessTarget(
  ctx: ResolutionContext,
  table: SymbolTable,
  uri: string,
  ref: Reference,
  readText: ReadText,
): Promise<AccessTarget> {
  const place = placeOfReference(table, uri, ref);
  const flow: FlowOptions = {};
  const typer = new ExpressionTyper(ctx, readText, { flow });
  try {
    const tree = await typer.sources.treeOf(uri);
    const node = tree?.rootNode.descendantForPosition({ row: ref.loc.line, column: ref.loc.character });
    if (!node) return { found: null, isSettled: false };
    const entity = await accessedEntity(ctx, typer, node, place);
    const { settled, given } = flow;
    const isSettled = settled != null && settled.name === node.previousSibling?.previousSibling?.text;
    const isUnknown = given?.isFirst === true && isVague((settled?.values ?? []).filter(({ kind }) => kind !== "library"));
    return { found: entity && targetOf(entity, ref.name), isSettled: isSettled && !isUnknown };
  } finally {
    typer.dispose();
  }
}

/**
 * The type of a variable where the code before says what it holds there, null
 * when that has no name, and undefined when the code does not say: it holds
 * what it was declared with, and that is no type but an `object` or what a
 * function of the library gives.
 */
export async function settledType(
  ctx: ResolutionContext, table: SymbolTable, uri: string, receiver: Node, readText: ReadText,
  isFunction: (path: string) => boolean,
): Promise<string | null | undefined> {
  // The same text is as good as the node: each level of precedence wraps it once.
  if (!/^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u.test(receiver.text)) return undefined;
  const flow: FlowOptions = {};
  const typer = new ExpressionTyper(ctx, readText, { flow });
  try {
    // The parser has the file of the click; without this its function would be parsed again.
    await typer.sources.treeOf(uri);
    const at = { line: receiver.startPosition.row, character: receiver.startPosition.column };
    await typer.values(receiver, { table, uri, scopeId: scopeAt(table, at), at });
    if (flow.settled?.name !== receiver.text) return undefined;
    const { settled: { values }, given } = flow;
    if (given?.isFirst && isVague(values.filter(value => value.kind !== "library" || !isFunction(value.path)))) return undefined;
    return values.map(value => typeNameOf(ctx, value)).find(name => name !== null) ?? null;
  } finally {
    typer.dispose();
  }
}

function typeNameOf(ctx: ResolutionContext, value: Value): string | null {
  if (value.kind === "library") return value.path;
  if (value.kind === "type") {
    // To ask for the members of an `array` would read the index of what Pike implements in C, for nothing.
    const name = programName(value.text);
    return name === null || PRIMITIVE_TYPES.has(name) ? null : name;
  }
  return libraryPathOf(ctx, value.entity) ?? (value.entity.kind === "declaration" ? value.entity.decl.name : null);
}

/** What the member a reference spells can be. */
interface AccessedMembers {
  /** The declarations of the programs that have it. */
  found: Entity[];
  /** The programs the receiver is declared as that do not have it. */
  lacking: Entity[];
  /** False when the receiver can also be something its declaration does not say. */
  isComplete: boolean;
}

/**
 * Every member an access can reach, where `resolveAccessTarget` answers the
 * first: with `Dog|Cat pet`, `pet->speak()` calls either class's. The typer
 * stays with the caller, who asks about many references of the same files.
 */
export async function accessedMembers(
  ctx: ResolutionContext, typer: ExpressionTyper, table: SymbolTable, uri: string, ref: Reference,
): Promise<AccessedMembers> {
  const place = placeOfReference(table, uri, ref);
  typer.restart();
  const { programs, isComplete } = await typer.receivers(await typer.receiver({ ...place, at: ref.loc }));
  const members: AccessedMembers = { found: [], lacking: [], isComplete };
  for (const program of programs) {
    const member = await memberOf(ctx, program, ref.name);
    if (member) members.found.push(member);
    else members.lacking.push(program);
  }
  return members;
}

/** The values of what stands before the operator in front of `node`. */
async function receiverValues(typer: ExpressionTyper, node: Node, place: Place): Promise<Value[]> {
  const parent = node.parent;
  if (parent?.type === "preproc_body") {
    const receiver = macroReceiverExpression(beforeName(codeOf(parent.text), node.startIndex - parent.startIndex));
    return receiver === null ? [] : await typer.written(receiver, place);
  }
  if (parent?.type !== "postfix_expr" || !isAccessOperator(node.previousSibling)) return [];
  const receiver = node.previousSibling?.previousSibling;
  return receiver ? await typer.values(receiver, place) : [];
}

async function accessedEntity(
  ctx: ResolutionContext, typer: ExpressionTyper, node: Node, place: Place,
): Promise<Entity | null> {
  const parent = node.parent;
  if (parent?.type === "id_type") return await bindPath(ctx, place, typePathUpTo(parent, node));
  return await typer.member(await receiverValues(typer, node, place), node.text);
}

/** `RXML.Type` for a click on `Type`, with the dot of a relative path kept. */
function typePathUpTo(idType: Node, last: Node): string {
  let path = "";
  for (const child of idType.children) {
    path += child.text;
    if (child.id === last.id) break;
  }
  return path;
}

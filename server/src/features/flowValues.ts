/** The values a variable has where it is read, from the flow of its function (ADR 0067). */

import type { Node, Tree } from "web-tree-sitter";
import type { ExpressionTyper } from "./expressionType";
import { isModule, type Program, type TypeValue, type Value } from "./expressionValue";
import { memberOf, programScope, scopeAt, type DeclarationEntity, type Entity, type Place } from "./nameBinding";
import { isAssignedByMacro } from "./macroWrites";
import { ancestorsOf, programKey } from "./overrideFamily";
import { PRIMITIVE_TYPES } from "./scope-helpers";
import type { Location } from "./symbolTable";
import type { Check, CheckedType } from "./typeChecks";
import { programName, typeAlternatives } from "./typeText";
import { hasSignOfFlow, variableFlow, type Flow } from "./variableFlow";
import type { Assignment } from "./variableWrites";
import type { ResolutionContext } from "./workspaceResolution";
import { isSlowToParse } from "../parser";

export interface FlowOptions {
  /** What to read instead of the file while something is typed in it: a copy where that is finished. */
  finished?: () => Tree;
  /** What flow said of the variable read last, for those who would guess when a member is not found. */
  settled?: { name: string; values: Value[] } | null;
  /** What every path gave it last, also when that has a type only the compiler can tell. */
  given?: Given | null;
}

/** The text of an expression, and where it starts. `isFirst` when the variable is declared with it. */
export interface Given { name: string; text: string; start: Location; isIterated: boolean; isFirst: boolean }

/** Types that hold values of each other: a class can be in a `function`, and both can be called. */
const CALLABLE: ReadonlySet<string> = new Set(["function", "program", "callable"]);
const VAGUE: ReadonlySet<string> = new Set(["mixed", "any", "auto"]);
const NOTHING: ReadonlySet<string> = new Set(["void", "zero"]);

const LITERALS: ReadonlyMap<string, string> = new Map([
  ["mapping_literal", "mapping"], ["array_literal", "array"], ["multiset_literal", "multiset"], ["string_literal", "string"],
  ["string_concat", "string"], ["float_literal", "float"], ["lambda_expr", "function"],
]);

const THIS = /\bthis(?:_object|_program)?\b/;

/** More levels of precedence than the grammar has. */
const WRAPPERS_MAX = 40;

/** What a variable held before flow was read: its declared type, or a guess. */
type Known = () => Promise<Value[]>;

/** The values of the variable at `use`: what it was last given there, less what the checks rule out. */
export async function valuesAt(
  ctx: ResolutionContext, typer: ExpressionTyper, options: FlowOptions, entity: DeclarationEntity, use: Place, depth: number, known: Known,
): Promise<Value[]> {
  const flow = await flowOf(ctx, typer, options, entity, use);
  // While something is typed, the table can have lost the class around, or have taken the names after it for members.
  const isReadable = flow?.assigned && !(options.finished && THIS.test(flow.assigned.expression.text));
  const assigned = flow?.assigned && isReadable ? await assignedValues(typer, flow.assigned, use, depth) : [];
  const said = await againstDeclared(ctx, typer, entity, assigned);
  let values = said === "more" ? assigned : await known();
  for (const check of flow?.checks ?? []) values = await passing(ctx, typer, values, check, use);
  // Last, for the values above can need other variables.
  const isSettled = said !== "nothing" || (flow !== null && flow.checks.length > 0);
  options.settled = isSettled ? { name: entity.decl.name, values } : null;
  options.given = flow?.assigned ? givenBy(flow.assigned, entity.decl) : null;
  return values;
}

function givenBy({ expression, isIterated }: Assignment, { name, nameRange }: DeclarationEntity["decl"]): Given {
  const { text, startPosition: { row, column } } = expression;
  const target = expression.previousSibling?.previousSibling?.startPosition;
  const isFirst = !isIterated && target?.row === nameRange.start.line && target.column === nameRange.start.character;
  return { name, text, start: { line: row, character: column }, isIterated, isFirst };
}

async function flowOf(
  ctx: ResolutionContext, typer: ExpressionTyper, options: FlowOptions, entity: DeclarationEntity, use: Place,
): Promise<Flow | null> {
  const { decl, uri } = entity;
  if ((decl.kind !== "variable" && decl.kind !== "parameter") || decl.varargs || uri !== use.uri) return null;
  // The function would be parsed again: 1 s for a chain of 2,000 calls.
  if (isSlowToParse(uri)) return null;
  const source = await typer.sources.sourceOf(uri);
  // Nothing before what is typed differs in the finished copy.
  if (!source || !hasSignOfFlow(source, decl, use.at)) return null;
  const tree = options.finished?.() ?? await typer.sources.treeAround(entity);
  const flow = tree && variableFlow(tree.rootNode, decl.name, decl.nameRange.start, use.at);
  if (!flow) return null;
  return await isAssignedByMacro(ctx, typer.sources, use, decl.name, flow.code) ? null : flow;
}

async function assignedValues(typer: ExpressionTyper, { expression, isIterated }: Assignment, use: Place, depth: number): Promise<Value[]> {
  const { row: line, column: character } = expression.startPosition;
  const at = { line, character };
  const place = { ...use, scopeId: scopeAt(use.table, at), at };
  const literal = literalType(expression);
  if (literal !== null) return isIterated ? [] : [{ kind: "type", text: literal, place }];
  const values = await typer.values(expression, place, depth + 1);
  return isIterated ? await typer.indexed(values) : values;
}

function literalType(expression: Node): string | null {
  // Each level of precedence wraps it once.
  let node = expression;
  for (let level = 0; node.childCount === 1 && node.child(0)?.isNamed && level < WRAPPERS_MAX; level++) node = node.child(0) ?? node;
  if (node.type === "integer_literal") return Number(node.text) === 0 ? null : "int";
  return LITERALS.get(node.type) ?? null;
}

// ---------------------------------------------------------------------------
// The assigned value against the declared type
// ---------------------------------------------------------------------------

/**
 * What the assigned values add to the declaration: "same" when they are what it
 * says, which then keeps the path it is written with, "nothing" when they are
 * unknown or contradict it.
 */
type Said = "more" | "same" | "nothing";

async function againstDeclared(ctx: ResolutionContext, typer: ExpressionTyper, { decl, table, uri }: DeclarationEntity, values: Value[]): Promise<Said> {
  if (values.length === 0) return "nothing";
  const place = { table, uri, scopeId: decl.scopeId, at: decl.nameRange.start };
  const declared = await typer.alternativesOf({ kind: "type", text: decl.declaredType ?? "mixed", place });
  const isOpen = declared.every(({ text }) => VAGUE.has(text) || NOTHING.has(text) || text === "object");
  const alternatives = (await Promise.all(values.map(value => value.kind === "type" ? typer.alternativesOf(value) : [value]))).flat()
    .filter(value => !(value.kind === "type" && NOTHING.has(value.text)));
  const known = alternatives.filter(value => value.kind !== "type" || !(VAGUE.has(value.text) || value.text === "object"));
  if (known.length === 0) return "nothing";
  if (isOpen) return "more";
  if (known.length < alternatives.length) return "nothing";
  const said = await Promise.all(known.map(value => withinDeclared(ctx, typer, value, declared)));
  if (said.includes("nothing")) return "nothing";
  const isAll = declared.filter(({ text }) => !NOTHING.has(text)).length === 1;
  return isAll && said.every(each => each === "same") ? "same" : "more";
}

async function withinDeclared(ctx: ResolutionContext, typer: ExpressionTyper, value: Value, declared: TypeValue[]): Promise<Said> {
  for (const alternative of declared) {
    const { text } = alternative;
    if (VAGUE.has(text)) return "more";
    // The same name can be another class in another scope: those are compared below.
    const isClass = !PRIMITIVE_TYPES.has(text) && programName(text) !== null;
    if (value.kind === "type" && value.text === text && !isClass) return "same";
    if (value.kind === "type" && value.text.startsWith(`${text}(`)) return "more";
    if (await runtimeType(typer, value) !== "object") continue;
    const declaredPrograms = await typer.programsOf([alternative]);
    // A module is no class, and Pike lets any object in: the object is of its own class all the same.
    const isNoClass = declaredPrograms.length > 0 && declaredPrograms.every(program => program.kind !== "library" && isModule(program));
    if (text === "object" || isNoClass) return "more";
    const said = await amongPrograms(ctx, await typer.programsOf([value]), declaredPrograms);
    if (said !== "nothing") return said;
  }
  return "nothing";
}

/** "same" when each program is one of `parents`, "more" when some only inherit one. */
async function amongPrograms(ctx: ResolutionContext, programs: Program[], parents: Program[]): Promise<Said> {
  const keys = new Set<string>();
  for (const parent of parents) {
    const key = await keyOf(ctx, parent);
    if (key !== null) keys.add(key);
  }
  let said: Said = programs.length > 0 ? "same" : "nothing";
  for (const program of programs) {
    const key = await keyOf(ctx, program);
    if (key !== null && keys.has(key)) continue;
    const scope = program.kind === "library" ? null : await scopedProgram(ctx, program);
    const ancestors = scope && await ancestorsOf(ctx, scope);
    if (!ancestors || ![...keys].some(each => ancestors.has(each))) return "nothing";
    said = "more";
  }
  return said;
}

/** A program of Pike's library that no file here declares is known by its path. */
async function keyOf(ctx: ResolutionContext, program: Program): Promise<string | null> {
  if (program.kind === "library") return program.path;
  const scope = await scopedProgram(ctx, program);
  return scope && programKey(scope);
}

async function scopedProgram(ctx: ResolutionContext, entity: Entity): Promise<Parameters<typeof programKey>[0] | null> {
  const found = await programScope(ctx, entity);
  return found && { file: { table: found.table, uri: found.uri }, scope: found.scope };
}

// ---------------------------------------------------------------------------
// The checks
// ---------------------------------------------------------------------------

/** The values that pass the check, or that fail it when it does not hold. */
async function passing(ctx: ResolutionContext, typer: ExpressionTyper, values: Value[], { type, holds }: Check, place: Place): Promise<Value[]> {
  // An array of functions is callable, and a class can be in a `function`: what fails these can still be of that type.
  if (!holds && CALLABLE.has(type)) return values;
  const passed: Value[] = [];
  for (const value of values) {
    for (const each of value.kind === "type" ? await typer.alternativesOf(value) : [value]) {
      const own = await runtimeType(typer, each);
      const kept = !holds ? own !== type : own === null || canBe(own, type) || await answersChecks(ctx, typer, each, own);
      if (kept) passed.push(holds && own === "mixed" && type !== "callable" ? { kind: "type", text: type, place } : each);
    }
  }
  if (passed.length > 0) return passed;
  return [{ kind: "type", text: !holds ? "zero" : type === "callable" ? "mixed" : type, place }];
}

function canBe(own: string, type: CheckedType): boolean {
  if (own === "mixed" || own === type || (CALLABLE.has(own) && CALLABLE.has(type))) return true;
  return type === "callable" && (own === "object" || own === "array");
}

/** An object passes the checks its `_is_type()` says it does. */
async function answersChecks(ctx: ResolutionContext, typer: ExpressionTyper, value: Value, own: string): Promise<boolean> {
  for (const program of own === "object" ? await typer.programsOf([value]) : []) {
    if (program.kind !== "library" && await memberOf(ctx, program, "_is_type")) return true;
  }
  return false;
}

/** What `sprintf("%t")` prints for the value, "mixed" when it can be anything, null when a name in it is not known. */
async function runtimeType(typer: ExpressionTyper, value: Value): Promise<string | null> {
  if (value.kind === "object") return "object";
  if (value.kind === "library") return value.isObject ? "object" : null;
  if (value.kind === "entity") {
    if (value.entity.kind === "file") return value.entity.isObject ? "object" : "program";
    const { kind } = value.entity.decl;
    return kind === "class" ? "program" : kind === "function" || kind === "method" ? "function" : null;
  }
  const [name] = /^[\w.]+/.exec(value.text) ?? [""];
  if (VAGUE.has(name)) return "mixed";
  if (NOTHING.has(name) || name === "bool") return "int";
  if (PRIMITIVE_TYPES.has(name)) return name;
  return (await typer.programsOf([value])).length > 0 ? "object" : null;
}

/** Whether the values say no more than that it is an object, if that. */
export function isVague(values: Value[]): boolean {
  return values.every(value => value.kind === "type" && (VAGUE.has(value.text) || value.text === "object"));
}

/** What passed the checks: something that can be an object, only arrays of who knows what, or nothing with members. */
export function mayHaveMembers(values: Value[]): "object" | "array" | "none" {
  const types = values.flatMap(value => value.kind === "type" ? typeAlternatives(value.text) : ["object"]);
  if (types.some(type => !/^(?:string|int|float|function|program|mapping|multiset|array|zero|void)\b/.test(type))) return "object";
  return types.some(type => type === "array" || /^array\((?:mixed|object)\)$/.test(type)) ? "array" : "none";
}

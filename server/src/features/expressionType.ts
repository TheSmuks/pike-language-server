/**
 * What an expression can be, so that `expr->member` finds the member.
 *
 * Follows the source rather than asking Pike: names are bound where they are
 * written (`nameBinding.ts`), declared types are read from the file that
 * declares them, and every file on the way is indexed on demand. A value whose
 * type says nothing (`mapping m`, an undeclared `mixed`) yields no program, and
 * so no answer — a member found by its spelling alone is usually another
 * program's.
 */

import type { Declaration, Reference } from "./symbolTable";
import type { Node } from "web-tree-sitter";
import type { ResolutionContext } from "./workspaceResolution";
import { PRIMITIVE_TYPES } from "./scope-helpers";
import { arrayElement, indexedType, mappedType, programName, returnedType, typeAlternatives } from "./typeText";
import { bindName, bindPath, memberOf, placeOf, programAround, scopeAt, type DeclarationEntity, type Entity, type Place } from "./nameBinding";
import { ExpressionSources, readOnce, type ReadText } from "./expressionSources";
import {
  enclosingProgram, isMemberless, isModule, unknownAt, UNKNOWN_TYPE, type Program, type TypeValue, type Value,
} from "./expressionValue";
import { isLibraryFile } from "./libraryFiles";
import { valuesAt, type FlowOptions } from "./flowValues";
import { RequestTurn } from "../util/requestTurn";
import { libraryPathOf } from "./libraryPath";
import { masterProgramUris } from "./globalNames";
import { definitionText, macroArguments } from "./macroArguments";
import { resolveScopedName } from "./scopedName";
import { declarationsNamed, referencesNamed } from "./tableLookup";
import { assignedNear, documentedType } from "./variableSources";

/** Calls followed into one another: `object x = x->next;` would not end. */
const DEPTH_MAX = 16;
/** Expressions evaluated for one request. */
const STEPS_MAX = 400;

/** Types that say a value is an object without saying which. */
const UNINFORMATIVE: ReadonlySet<string> = new Set(["object", "mixed", "auto", "any", "void", "zero"]);

const ACCESS_OPERATORS: ReadonlySet<string> = new Set(["->", ".", "->?", "?->"]);

export function isAccessOperator(node: Node | null): boolean {
  return node !== null && ACCESS_OPERATORS.has(node.type);
}

export class ExpressionTyper {
  /** The texts and trees of this request. */
  readonly sources: ExpressionSources;
  private steps = 0;
  /** With flow a step can read a whole function, and up to 400 of them would hold up every other request. */
  private readonly turn: RequestTurn | null;
  /** The variables whose assignments are being read. */
  private readonly following = new Set<Declaration>();

  /**
   * `declaredOnly` keeps to what a declaration guarantees. Finding a member may
   * guess from the first value of a `mixed` variable, or look through an array
   * whose members `->` collects; writing the type into the source may not.
   *
   * `flow` reads what the code before the place says a local holds there (ADR
   * 0067). Rename and references go without: they must know when they guess.
   */
  constructor(
    private readonly ctx: ResolutionContext,
    readText: ReadText,
    private readonly options: { declaredOnly?: boolean; flow?: FlowOptions } = {},
  ) {
    // Between two turns the file can change, and this request goes on with what it began with.
    this.sources = new ExpressionSources(options.flow ? readOnce(readText) : readText);
    this.turn = options.flow ? new RequestTurn(undefined, performance.now()) : null;
  }

  /** Free the trees parsed for this request. */
  dispose(): void {
    this.sources.dispose();
  }

  /** The programs whose members the values have, in the order `member` searches them. */
  async programsOf(values: Value[]): Promise<Program[]> {
    const programs: Program[] = [];
    for (const value of values) programs.push(...await this.programs(value, 0));
    return programs;
  }

  /** The member `name` of the first value that has one. */
  async member(values: Value[], name: string, depth = 0): Promise<Entity | null> {
    for (const value of values) {
      for (const program of await this.programs(value, depth)) {
        const found = program.kind === "library" ? null : await memberOf(this.ctx, program, name);
        if (found) return found;
      }
    }
    return null;
  }

  /**
   * The programs the values can be objects of, and whether that is all of
   * them: `mixed x` can be anything, `mapping m` nothing that has members.
   */
  async receivers(values: Value[], depth = 0): Promise<{ programs: Entity[]; isComplete: boolean }> {
    const programs: Entity[] = [];
    let isComplete = values.length > 0;
    for (const value of values) {
      const alternatives = value.kind === "type" ? await this.alternativesOf(value) : [value];
      for (const alternative of alternatives) {
        // Of a program known only by its path no source says what its members are.
        const found = (await this.programs(alternative, depth)).filter(program => program.kind !== "library");
        programs.push(...found);
        if (found.length > 0 || isMemberless(alternative)) continue;
        if (alternative.kind !== "type" || !await this.isLibraryType(alternative)) isComplete = false;
      }
    }
    return { programs, isComplete };
  }

  /**
   * A class written in C has no source to find: `String.Buffer`, in the module
   * String of Pike. No workspace declares its members.
   */
  private async isLibraryType({ text, place }: TypeValue): Promise<boolean> {
    const [module, ...rest] = programName(text)?.split(".") ?? [];
    if (!module || rest.length === 0) return false;
    const entity = await bindName(this.ctx, place, module);
    return entity?.kind === "file" && isLibraryFile(this.ctx, entity.uri);
  }

  /** Forget how much was evaluated: the next expression is another question. */
  restart(): void {
    this.steps = 0;
  }

  /** The values `node`, written at `place`, can have. */
  async values(node: Node, place: Place, depth = 0): Promise<Value[]> {
    if (depth > DEPTH_MAX || ++this.steps > STEPS_MAX) return [];
    if (this.turn) await this.turn.next();
    // Precedence levels with nothing to apply wrap a single child.
    const only = node.childCount === 1 ? node.child(0) : null;
    if (only?.isNamed) return await this.values(only, place, depth);
    switch (node.type) {
      case "identifier": {
        const entity = await bindName(this.ctx, place, node.text);
        return entity ? await this.named(entity, depth, place) : [{ kind: "library", path: node.text, isObject: false }];
      }
      case "postfix_expr": return await this.postfix(node, place, depth);
      case "primary_expr": return await this.primary(node, place, depth);
      case "scope_expr": return await this.named(await resolveScopedName(this.ctx, place, node), depth);
      case "this": case "this_expr": return enclosingProgram(place, "object");
      case "this_program": return enclosingProgram(place, "entity");
      case "cast_expr": case "soft_cast_expr": {
        const type = node.children.find(c => c.type === "type");
        return type ? [{ kind: "type", text: type.text, place }] : [];
      }
      case "cond_expr": return await this.eachOf([node.child(2), node.child(4)], place, depth);
      case "lor_expr": return await this.eachOf([node.child(0), node.child(2)], place, depth);
      case "assign_expr": return await this.eachOf([node.child(2), node.child(0)], place, depth);
      case "land_expr": case "comma_expr": return await this.eachOf([node.child(2)], place, depth);
      default: return [];
    }
  }

  private async eachOf(nodes: (Node | null)[], place: Place, depth: number): Promise<Value[]> {
    const values: Value[] = [];
    for (const node of nodes) {
      const found = node ? await this.values(node, place, depth + 1) : [];
      values.push(...found.length > 0 ? found : [unknownAt(place)]);
    }
    return values;
  }

  /** `(expr)`, or `.Module` from the file's own directory. */
  private async primary(node: Node, place: Place, depth: number): Promise<Value[]> {
    const first = node.child(0);
    const second = node.child(1);
    if (first?.type === "." && second) {
      return await this.named(await bindPath(this.ctx, place, `.${second.text}`), depth);
    }
    if (first?.type === "(" && second) return await this.values(second, place, depth + 1);
    return [];
  }

  /** A chain link: `base->name`, `base(…)`, `base[…]`. */
  private async postfix(node: Node, place: Place, depth: number): Promise<Value[]> {
    const base = node.child(0);
    const operator = node.child(1);
    if (!base) return [];
    const values = await this.values(base, place, depth + 1);
    if (!operator) return values;
    if (isAccessOperator(operator)) {
      const name = node.child(2)?.text;
      return name ? await this.members(values, name, place, depth) : [];
    }
    if (operator.type === "(") {
      if (base.text === "master" && values.every(value => value.kind === "library")) return this.masterObject(place);
      if (base.text === "object_program" && values.every(value => value.kind === "library")) return await this.programOfObject(node.child(2), place, depth);
      return await this.called(values, depth);
    }
    if (operator.type !== "[") return [];
    // A range (`list[1..]`) has the type of what it is taken from.
    if (node.children.some(c => c.type === ".." || c.type === "range_expr")) return values;
    return await this.indexed(values);
  }

  /** What `values->name` reads, for each program they can be objects of. */
  private async members(values: Value[], name: string, place: Place, depth: number): Promise<Value[]> {
    const { programs, isComplete } = await this.receivers(values, depth + 1);
    const read: Value[] = [];
    let isAll = isComplete;
    for (const program of programs) {
      const found = await this.named(await memberOf(this.ctx, program, name), depth + 1);
      if (found.length === 0) isAll = false;
      read.push(...found);
    }
    for (const value of values) if (value.kind === "type") read.push(...await this.mapped(value, depth));
    // Also for `object ASCII = class { … }();`, whose source names no program.
    if (read.length === 0) read.push(...this.libraryMembers(values, name));
    return isAll ? read : [...read, unknownAt(place)];
  }

  /**
   * The alternatives of a type, a typedef as the type it stands for: with
   * `typedef array(Point) Spots;`, `list[0]` of `Spots list` is a Point.
   */
  async alternativesOf(value: TypeValue, depth = 0): Promise<TypeValue[]> {
    const alternatives: TypeValue[] = [];
    for (const text of typeAlternatives(value.text)) {
      const name = programName(text);
      const entity = name === null || PRIMITIVE_TYPES.has(name) || depth > DEPTH_MAX ? null : await bindPath(this.ctx, value.place, name);
      const isTypedef = entity?.kind === "declaration" && entity.decl.kind === "typedef";
      if (!isTypedef || !entity.decl.declaredType) alternatives.push({ ...value, text });
      else alternatives.push(...await this.alternativesOf({ kind: "type", text: entity.decl.declaredType, place: placeOf(entity) }, depth + 1));
    }
    return alternatives;
  }

  /** `named->key` of a `mapping(string:Shape)`, or of an array of them: the value for that key. */
  private async mapped(value: TypeValue, depth: number): Promise<Value[]> {
    if (depth > DEPTH_MAX) return [];
    const read: Value[] = [];
    for (const alternative of await this.alternativesOf(value)) {
      const element = arrayElement(alternative.text);
      const mapped = element === null ? mappedType(alternative.text) : null;
      if (mapped !== null) read.push({ ...alternative, text: mapped });
      // The array of the values has their members, as `array(Obj) all; all->name` does.
      if (element !== null && !this.options.declaredOnly) read.push(...await this.mapped({ ...alternative, text: element }, depth + 1));
    }
    return read;
  }

  /** `String.Buffer`: a member of a library module that the module's source does not have. */
  private libraryMembers(values: Value[], name: string): Value[] {
    const members: Value[] = [];
    for (const value of values) {
      let path: string | null = null;
      if (value.kind === "library" && !value.isObject) path = value.path;
      else if (value.kind === "entity") path = libraryPathOf(this.ctx, value.entity);
      else if (value.kind === "object" && isModule(value.entity)) path = libraryPathOf(this.ctx, value.entity);
      if (path !== null) members.push({ kind: "library", path: `${path}.${name}`, isObject: false });
    }
    return members;
  }

  private masterObject(place: Place): Value[] {
    return masterProgramUris(this.ctx, place.table, place.uri).map(uri => (
      { kind: "object", entity: { kind: "file", uri, isObject: true } }));
  }

  /** `object_program(x)`, the builtin: the class of `x`, to be called again. */
  private async programOfObject(argument: Node | null, place: Place, depth: number): Promise<Value[]> {
    if (argument?.type !== "argument_list") return [];
    const { programs, isComplete } = await this.receivers(await this.values(argument, place, depth + 1), depth + 1);
    const classes: Value[] = programs.map(entity => ({ kind: "entity", entity }));
    return isComplete ? classes : [...classes, unknownAt(place)];
  }

  /** The value a bound name has when it is read, at `use` when it is read by that name alone. */
  private async named(entity: Entity | null, depth: number, use?: Place): Promise<Value[]> {
    if (!entity) return [];
    if (entity.kind === "file") return [{ kind: entity.isObject ? "object" : "entity", entity }];
    const { decl } = entity;
    if (decl.kind === "macro") return await this.expanded(entity, depth);
    if (decl.kind === "macro_parameter" && this.options.declaredOnly) return [];
    if (decl.kind === "macro_parameter") return await this.passed(entity, depth);
    if (decl.kind === "constant" && !decl.declaredType) return await this.initialized(entity, depth);
    if (decl.kind !== "variable" && decl.kind !== "parameter" && decl.kind !== "constant") {
      return [{ kind: "entity", entity }];
    }
    const known = (): Promise<Value[]> => this.declaredOrGuessed(entity, depth, use);
    return use && this.options.flow ? await valuesAt(this.ctx, this, this.options.flow, entity, use, depth, known) : await known();
  }

  /** The values of a variable or constant by its declaration, or by what is assigned to it anywhere near. */
  private async declaredOrGuessed(entity: DeclarationEntity, depth: number, use?: Place): Promise<Value[]> {
    const { decl } = entity;
    // `string ... words` declares an array of what the text says.
    if (this.options.declaredOnly && decl.varargs) return [];
    const text = decl.declaredType ?? "mixed";
    const says = typeAlternatives(text).some(type => !UNINFORMATIVE.has(type));
    if (says) return [{ kind: "type", text, place: placeOf(entity) }];
    if (this.options.declaredOnly && decl.kind !== "constant") return [];
    const values = await this.initialized(entity, depth);
    if (decl.kind !== "constant") values.unshift(...await this.documentedOrAssigned(entity, depth, use));
    const isAll = values.length === 0 || await this.isSetOnce(entity);
    return isAll ? values : [...values, unknownAt(placeOf(entity))];
  }

  /** What else says what an `object x;` holds. It can hold something else too. */
  private async documentedOrAssigned(entity: DeclarationEntity, depth: number, use?: Place): Promise<Value[]> {
    const documented = documentedType(await this.sources.linesOf(entity.uri), entity.decl);
    if (documented !== null) return [{ kind: "type", text: documented, place: placeOf(entity) }, unknownAt(placeOf(entity))];
    // `node = node->next` asks for itself.
    if (!use || this.following.has(entity.decl)) return [];
    const { table, uri } = use;
    const source = await this.sources.sourceOf(uri);
    const values: Value[] = [];
    this.following.add(entity.decl);
    for (const { text, at } of source ? assignedNear(source, entity, use) : []) {
      values.push(...await this.written(text, { table, uri, scopeId: scopeAt(table, at), at }, depth));
    }
    this.following.delete(entity.decl);
    return values.length > 0 ? [...values, unknownAt(placeOf(entity))] : [];
  }

  /** Does an `object x = A();` keep that value? Only for a local is every assignment in sight. */
  private async isSetOnce({ table, uri, decl }: DeclarationEntity): Promise<boolean> {
    if (decl.kind === "constant") return true;
    const scope = table.scopeById.get(decl.scopeId);
    if (!scope || scope.kind === "class" || scope.kind === "file") return false;
    const source = await this.sources.sourceOf(uri);
    return !referencesNamed(table, decl.name).some(ref =>
      ref.resolvesTo === decl.id && source?.isAssigned(ref.loc, ref.name) !== false);
  }

  /** The values of the expression a variable or constant is declared with. */
  private async initialized(entity: DeclarationEntity, depth: number): Promise<Value[]> {
    if (entity.returns) return [{ kind: "entity", entity }];
    const tree = await this.sources.treeAround(entity);
    const source = tree && valueSource(tree.rootNode, entity.decl);
    if (!source) return [];
    const at = entity.decl.nameRange.start;
    const place: Place = { table: entity.table, uri: entity.uri, scopeId: scopeAt(entity.table, at), at };
    const values = await this.values(source.expression, place, depth + 1);
    return source.isIterated ? await this.indexed(values) : values;
  }

  /** The value of a macro without parameters: `#define roxen roxenp()`. */
  private async expanded(macro: DeclarationEntity, depth: number): Promise<Value[]> {
    if (macro.decl.functionLike) return [];
    // Read as text: parsing a large file for one line evicts the tree of the
    // open file, and every click would then parse both again.
    const lines = await this.sources.linesOf(macro.uri);
    const { line, character } = macro.decl.nameRange.end;
    const body = definitionText(lines, line, character).trim();
    return body ? await this.written(body, placeOf(macro), depth) : [];
  }

  /** The values this file passes for a macro's parameter. */
  private async passed(parameter: DeclarationEntity, depth: number): Promise<Value[]> {
    const { table, uri, decl } = parameter;
    const values: Value[] = [];
    for (const { text, at } of macroArguments(table, await this.sources.linesOf(uri), decl)) {
      values.push(...await this.written(text, { table, uri, scopeId: scopeAt(table, at), at }, depth));
    }
    return values;
  }

  /** The values of an expression given as text, read as if it stood at `place`. */
  async written(text: string, place: Place, depth = 0): Promise<Value[]> {
    const value = this.sources.expression(text);
    return value ? await this.values(value, place, depth + 1) : [];
  }

  /** The values of what the member written at `place` is asked of. */
  async receiver(place: Place): Promise<Value[]> {
    const receiver = (await this.sources.sourceOf(place.uri))?.before(place.at) ?? null;
    return receiver === null ? [] : await this.written(receiver, place);
  }

  /** Each `x["name"]` of a file, as the access it is when `x` is an object. */
  async stringIndexes(uri: string, name: string): Promise<Reference[]> {
    // Most files do not have it, and masking a text costs more than reading it.
    if (!(await this.sources.readText(uri))?.includes(`"${name}"`)) return [];
    const strings = (await this.sources.sourceOf(uri))?.stringsWith(name) ?? [];
    return strings.filter(({ isIndex }) => isIndex).map(({ at: loc }) => (
      { name, loc, kind: "arrow_access", resolvesTo: null, confidence: "low" }));
  }

  /** What calling the values returns. */
  private async called(values: Value[], depth: number): Promise<Value[]> {
    const results: Value[] = [];
    for (const value of values) {
      if (value.kind === "type") {
        for (const type of await this.alternativesOf(value)) {
          results.push({ ...type, text: returnedType(type.text) ?? UNKNOWN_TYPE });
        }
      } else if (value.kind === "entity") {
        results.push(...await this.calledEntity(value.entity, depth));
      } else if (value.kind === "library") {
        results.push({ ...value, isObject: true });
      }
    }
    return results;
  }

  private async calledEntity(entity: Entity, depth: number): Promise<Value[]> {
    if (entity.kind === "file") return [{ kind: "object", entity }];
    const { decl } = entity;
    if (entity.returns) return await this.named(await bindName(this.ctx, placeOf(entity), entity.returns), depth + 1);
    if (decl.kind === "class") return [{ kind: "object", entity }];
    if (decl.kind === "function" || decl.kind === "method") {
      if (this.options.declaredOnly && !hasOneType(entity)) return [];
      return decl.declaredType ? [{ kind: "type", text: decl.declaredType, place: placeOf(entity) }] : [];
    }
    if (decl.kind !== "typedef") return [];
    const programs = await this.programs({ kind: "entity", entity }, depth + 1);
    return programs.map(program => program.kind === "library"
      ? { ...program, isObject: true } : { kind: "object", entity: program });
  }

  /** What `value[…]` holds, for containers declared with their contents. */
  async indexed(values: Value[]): Promise<Value[]> {
    const results: Value[] = [];
    for (const value of values) {
      if (value.kind !== "type") continue;
      for (const type of await this.alternativesOf(value)) {
        results.push({ ...type, text: indexedType(type.text) ?? UNKNOWN_TYPE });
      }
    }
    return results;
  }

  /** The classes and files whose members a value has. */
  private async programs(value: Value, depth: number): Promise<Program[]> {
    if (depth > DEPTH_MAX) return [];
    if (value.kind === "object") return [value.entity];
    if (value.kind === "library") return [{ kind: "library", path: value.path }];
    if (value.kind === "entity") {
      const { entity } = value;
      if (entity.kind === "file" || entity.decl.kind === "class") return [entity];
      if (entity.decl.kind !== "typedef" || !entity.decl.declaredType) return [];
      return await this.programs(
        { kind: "type", text: entity.decl.declaredType, place: placeOf(entity) }, depth + 1);
    }
    const programs: Program[] = [];
    for (const type of typeAlternatives(value.text)) {
      // `array(Obj) all; all->name` maps over the elements.
      const element = arrayElement(type);
      if (element !== null) {
        if (this.options.declaredOnly) return [];
        programs.push(...await this.programs({ ...value, text: element }, depth + 1));
        continue;
      }
      programs.push(...await this.programsNamed(type, value.place, depth));
    }
    return programs;
  }

  private async programsNamed(type: string, place: Place, depth: number): Promise<Program[]> {
    const name = programName(type);
    if (name === null || PRIMITIVE_TYPES.has(name)) return [];
    if (name === "this_program") {
      const program = programAround(place);
      return program ? [program] : [];
    }
    const entity = await bindPath(this.ctx, place, name);
    if (!entity) return name.startsWith(".") ? [] : [{ kind: "library", path: name }];
    const programs: Program[] = [];
    for (const value of await this.named(entity, depth + 1)) {
      if (value.kind !== "type") programs.push(...await this.programs(value, depth + 1));
    }
    return programs;
  }
}

/** Where a variable or constant gets its first value: its initialiser, or what `foreach` takes it from. */
export function valueSource(root: Node, decl: Declaration): { expression: Node; isIterated: boolean } | null {
  const { line, character } = decl.nameRange.start;
  const name = root.descendantForPosition({ row: line, column: character });
  if (!name) return null;
  const isInitialised = name.nextSibling?.type === "=";
  const expression = isInitialised ? name.nextSibling?.nextSibling : iteratedExpression(name);
  return expression ? { expression, isIterated: !isInitialised } : null;
}

/** The expression a foreach value variable takes its values from. */
function iteratedExpression(name: Node): Node | null {
  const lvalue = name.parent;
  const lvalues = lvalue?.parent;
  if (lvalue?.type !== "typed_lvalue" || lvalues?.type !== "foreach_lvalues") return null;
  // `foreach (list, T x)` and `foreach (list; int i; T x)`: the index comes
  // first in the second form.
  const typed = lvalues.children.filter(c => c.type === "typed_lvalue");
  const isValue = lvalue.previousSibling?.type === "," || typed.findIndex(c => c.id === lvalue.id) === 1;
  return isValue ? lvalues.previousSibling : null;
}

/** False when a `variant` of the function returns another type: it may be the one called. */
function hasOneType({ table, decl }: DeclarationEntity): boolean {
  return declarationsNamed(table, decl.name).every(other =>
    other.scopeId !== decl.scopeId || other.declaredType === decl.declaredType);
}

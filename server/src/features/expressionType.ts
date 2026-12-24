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

import { onlyLines, outlineText } from "./outlineText";
import type { Reference } from "./symbolTable";
import type { Node, Tree } from "web-tree-sitter";
import { parse } from "../parser";
import type { ResolutionContext } from "./workspaceResolution";
import { PRIMITIVE_TYPES } from "./scope-helpers";
import { arrayElement, indexedType, isMemberlessType, programName, returnedType, typeAlternatives } from "./typeText";
import { bindName, bindPath, memberOf, placeOf, programAround, scopeAt, type Entity, type Place } from "./nameBinding";
import { ReceiverSource } from "./receiverText";
import { isLibraryFile } from "./libraryFiles";
import { libraryPathOf } from "./libraryPath";
import { masterProgramUris } from "./globalNames";
import { definitionText, macroArguments } from "./macroArguments";
import { resolveScopedName } from "./scopedName";
import { declarationsNamed, referencesNamed } from "./tableLookup";

/** A value an expression can have. */
export type Value =
  /** A class, function or module itself, not yet called. */
  | { kind: "entity"; entity: Entity }
  /** An object of the program `entity`. */
  | { kind: "object"; entity: Entity }
  /** Something declared with this type, whose names bind at `place`. */
  | { kind: "type"; text: string; place: Place }
  /** A name no source declares, an object of it once called: `String.Buffer` is C code. */
  | { kind: "library"; path: string; isObject: boolean };

/** What has members: a class, a file, or a program known only by its path. */
export type Program = Entity | { kind: "library"; path: string };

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

/** Source text of a file: the open buffer when there is one, else the disk. */
export type ReadText = (uri: string) => Promise<string | null>;

export class ExpressionTyper {
  private readonly trees = new Map<string, Tree>();
  private readonly receiverSources = new Map<string, ReceiverSource>();
  private steps = 0;

  /**
   * `declaredOnly` keeps to what a declaration guarantees. Finding a member may
   * guess from the first value of a `mixed` variable, or look through an array
   * whose members `->` collects; writing the type into the source may not.
   */
  constructor(
    private readonly ctx: ResolutionContext,
    private readonly readText: ReadText,
    private readonly options: { declaredOnly: boolean } = { declaredOnly: false },
  ) {}

  /** Free the trees parsed for this request. */
  dispose(): void {
    for (const tree of this.trees.values()) tree.delete();
    this.trees.clear();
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
      const alternatives = value.kind === "type"
        ? typeAlternatives(value.text).map(text => ({ ...value, text })) : [value];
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
  private async isLibraryType({ text, place }: Extract<Value, { kind: "type" }>): Promise<boolean> {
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
    // Precedence levels with nothing to apply wrap a single child.
    const only = node.childCount === 1 ? node.child(0) : null;
    if (only?.isNamed) return await this.values(only, place, depth);
    switch (node.type) {
      case "identifier": {
        const entity = await bindName(this.ctx, place, node.text);
        return entity ? await this.named(entity, depth) : [{ kind: "library", path: node.text, isObject: false }];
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
    // Also for `object ASCII = class { … }();`, whose source names no program.
    if (read.length === 0) read.push(...this.libraryMembers(values, name));
    return isAll ? read : [...read, unknownAt(place)];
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

  /** The value a bound name has when it is read. */
  private async named(entity: Entity | null, depth: number): Promise<Value[]> {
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
    // `string ... words` declares an array of what the text says.
    if (this.options.declaredOnly && decl.varargs) return [];
    const text = decl.declaredType ?? "mixed";
    const says = typeAlternatives(text).some(type => !UNINFORMATIVE.has(type));
    if (says) return [{ kind: "type", text, place: placeOf(entity) }];
    if (this.options.declaredOnly && decl.kind !== "constant") return [];
    const values = await this.initialized(entity, depth);
    const isAll = values.length === 0 || await this.isSetOnce(entity);
    return isAll ? values : [...values, unknownAt(placeOf(entity))];
  }

  /** Does an `object x = A();` keep that value? Only for a local is every assignment in sight. */
  private async isSetOnce({ table, uri, decl }: Extract<Entity, { kind: "declaration" }>): Promise<boolean> {
    if (decl.kind === "constant") return true;
    const scope = table.scopeById.get(decl.scopeId);
    if (!scope || scope.kind === "class" || scope.kind === "file") return false;
    const source = await this.sourceOf(uri);
    return !referencesNamed(table, decl.name).some(ref =>
      ref.resolvesTo === decl.id && source?.isAssigned(ref.loc, ref.name) !== false);
  }

  /** The values of the expression a variable or constant is declared with. */
  private async initialized(entity: Extract<Entity, { kind: "declaration" }>, depth: number): Promise<Value[]> {
    if (entity.returns) return [{ kind: "entity", entity }];
    const tree = await this.treeAround(entity);
    const { line, character } = entity.decl.nameRange.start;
    const name = tree?.rootNode.descendantForPosition({ row: line, column: character });
    if (!name) return [];
    const at = { line, character };
    const place: Place = { table: entity.table, uri: entity.uri, scopeId: scopeAt(entity.table, at), at };
    if (name.nextSibling?.type === "=") {
      const value = name.nextSibling.nextSibling;
      return value ? await this.values(value, place, depth + 1) : [];
    }
    const iterated = iteratedExpression(name);
    return iterated ? await this.indexed(await this.values(iterated, place, depth + 1)) : [];
  }

  /** The value of a macro without parameters: `#define roxen roxenp()`. */
  private async expanded(macro: Extract<Entity, { kind: "declaration" }>, depth: number): Promise<Value[]> {
    if (macro.decl.functionLike) return [];
    // Read as text: parsing a large file for one line evicts the tree of the
    // open file, and every click would then parse both again.
    const lines = (await this.readText(macro.uri))?.split("\n") ?? [];
    const { line, character } = macro.decl.nameRange.end;
    const body = definitionText(lines, line, character).trim();
    return body ? await this.written(body, placeOf(macro), depth) : [];
  }

  /** The values this file passes for a macro's parameter. */
  private async passed(parameter: Extract<Entity, { kind: "declaration" }>, depth: number): Promise<Value[]> {
    const { table, uri, decl } = parameter;
    const source = await this.readText(uri);
    const values: Value[] = [];
    for (const { text, at } of source === null ? [] : macroArguments(table, source, decl)) {
      values.push(...await this.written(text, { table, uri, scopeId: scopeAt(table, at), at }, depth));
    }
    return values;
  }

  /** The values of an expression given as text, read as if it stood at `place`. */
  async written(text: string, place: Place, depth = 0): Promise<Value[]> {
    const key = `text:${text}`;
    const expansion = this.trees.get(key) ?? parse(`mixed value = ${text}\n;`).copy();
    this.trees.set(key, expansion);
    const value = expansion.rootNode.descendantsOfType("=")[0]?.nextSibling;
    return value ? await this.values(value, place, depth + 1) : [];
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
  private async treeAround({ table, uri, decl }: Extract<Entity, { kind: "declaration" }>): Promise<Tree | null> {
    let scope = table.scopeById.get(decl.scopeId);
    // Bounded: each step moves to the parent in a finite scope tree.
    for (let depth = 0; scope && scope.kind !== "function" && depth <= table.scopes.length; depth++) {
      scope = scope.parentId === null ? undefined : table.scopeById.get(scope.parentId);
    }
    if (!scope) return await this.treeOf(uri, outlineText);
    const { start, end } = scope.range;
    return await this.treeOf(uri, text => onlyLines(text, start.line, end.line), `${uri}#${start.line}`);
  }

  /** The values of what the member written at `place` is asked of. */
  async receiver(place: Place): Promise<Value[]> {
    const receiver = (await this.sourceOf(place.uri))?.before(place.at) ?? null;
    return receiver === null ? [] : await this.written(receiver, place);
  }

  /** Each `x["name"]` of a file, as the access it is when `x` is an object. */
  async stringIndexes(uri: string, name: string): Promise<Reference[]> {
    // Most files do not have it, and masking a text costs more than reading it.
    if (!(await this.readText(uri))?.includes(`"${name}"`)) return [];
    return ((await this.sourceOf(uri))?.indexesOf(name) ?? []).map(loc => (
      { name, loc, kind: "arrow_access", resolvesTo: null, confidence: "low" }));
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

  /** What calling the values returns. */
  private async called(values: Value[], depth: number): Promise<Value[]> {
    const results: Value[] = [];
    for (const value of values) {
      if (value.kind === "type") {
        for (const type of typeAlternatives(value.text)) {
          results.push({ ...value, text: returnedType(type) ?? UNKNOWN_TYPE });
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
  private async indexed(values: Value[]): Promise<Value[]> {
    const results: Value[] = [];
    for (const value of values) {
      if (value.kind !== "type") continue;
      for (const type of typeAlternatives(value.text)) {
        results.push({ ...value, text: indexedType(type) ?? UNKNOWN_TYPE });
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

/** Can `value->name` name no declaration at all? */
function isMemberless(value: Value): boolean {
  if (value.kind === "type") return isMemberlessType(value.text);
  return value.kind === "entity" && value.entity.kind === "declaration" && MEMBERLESS_KINDS.has(value.entity.decl.kind);
}

const UNKNOWN_TYPE = "mixed";
const MEMBERLESS_KINDS: ReadonlySet<string> = new Set(["function", "method", "enum", "enum_member"]);

/** Something else than what is known: nothing is found on it, and it keeps an answer from being the only one. */
function unknownAt(place: Place): Value {
  return { kind: "type", text: UNKNOWN_TYPE, place };
}

/** The class around a place, or the file when there is none, as `this` or `this_program`. */
function enclosingProgram(place: Place, kind: "object" | "entity"): Value[] {
  const program = programAround(place);
  if (!program) return [];
  return [{ kind, entity: program.kind === "file" ? { ...program, isObject: kind === "object" } : program }];
}

/** A module is an object without being called; `X.pike` is a program. */
function isModule(entity: Entity): boolean {
  return entity.kind === "file" && !entity.uri.endsWith(".pike");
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
function hasOneType({ table, decl }: Extract<Entity, { kind: "declaration" }>): boolean {
  return declarationsNamed(table, decl.name).every(other =>
    other.scopeId !== decl.scopeId || other.declaredType === decl.declaredType);
}

/**
 * What the code before a place says a local variable holds there: the last
 * assignment that every path runs, and the type checks passed since (ADR 0067).
 *
 * Not a data-flow engine. One walk goes from the place up the tree to where the
 * variable is declared, and looks at the earlier siblings that spell its name.
 * What it cannot be sure of ends it, and then the caller has only the checks
 * found so far.
 */

import type { Node, Tree } from "web-tree-sitter";
import { checksOf, type Check } from "./typeChecks";
import type { Declaration, Location } from "./symbolTable";
import { assignmentAt, isAlwaysRun, isClosure, leavesBlock, Parents, type Assignment } from "./variableWrites";
import { wordsIn } from "./identifierText";
import { codeOf, type ReceiverSource } from "./receiverText";
import { offsetAt } from "./typeProbe";
import { firstIndexAtOrAfter } from "../util/sortedSearch";

/** The places that spell the variable that are looked at; a variable with more has no flow. */
const NAMES_MAX = 400;
/** Characters of the block that declares the variable. */
const SCOPE_CHARS_MAX = 200_000;
/** Levels of the tree between the place and that block. */
const LEVELS_MAX = 400;

const LOOPS: ReadonlySet<string> = new Set(["while_statement", "do_while_statement", "for_statement", "foreach_statement"]);
/** What a variable declared in it is visible in. */
const DECLARING: ReadonlySet<string> = new Set([
  "block", "for_statement", "foreach_statement", "if_statement", "while_statement", "switch_statement",
  "function_decl", "local_function_decl", "lambda_expr",
]);

export interface Flow {
  /** What the variable was last given, or null when not every path gives it the same. */
  assigned: Assignment | null;
  /** The checks it passed or failed since, all of which hold. */
  checks: Check[];
  /** The code that the variable is visible in. */
  code: string;
}

/** A place that spells the variable. `write` is null where it is only read. */
interface Mention { node: Node; write: Assignment | "unknown" | null }

/** What the walk knows of the variable. */
interface Walk extends Flow {
  scope: Node;
  name: string;
  /** In the order of the text. */
  mentions: Mention[];
  parents: Parents;
  directives: Directives;
  place: number;
}

/**
 * The flow of the variable declared at `declared` to the place `use`, or null
 * when there is none to tell. `root` must hold the function, at its own lines.
 */
export function variableFlow(root: Node, name: string, declared: Location, use: Location): Flow | null {
  const declaration = root.descendantForPosition({ row: declared.line, column: declared.character });
  const scope = declaration?.text === name ? scopeOf(declaration) : null;
  if (!scope || !declaration || scope.endIndex - scope.startIndex > SCOPE_CHARS_MAX) return null;
  // Then the tree says nothing about paths.
  if (scope.hasError) return null;
  const read = scopeRead(scope);
  const { text, code, parents } = read;
  const place = scope.startIndex + offsetIn(text, scope, use);
  if (place <= declaration.endIndex || place > scope.endIndex) return null;
  const mentions = mentionsOf(read, scope, declaration);
  if (!mentions) return null;
  const walk: Walk = { scope, name, mentions, parents, place, code, assigned: null, checks: [], directives: new Directives(read.arms, place) };
  walkUp(walk);
  return walk.assigned || walk.checks.length > 0 ? walk : null;
}

/** What is read of the code that sees a variable, whichever of its variables is asked for, and where. */
interface ScopeRead {
  text: string;
  code: string;
  parents: Parents;
  arms: ArmStart[];
  /** By where the variable is declared. */
  mentions: Map<number, Mention[] | null>;
}

/** By the lines of the scope. One expression can name hundreds of variables, and each is asked for. */
const reads = new WeakMap<Tree, Map<string, ScopeRead>>();

function scopeRead(scope: Node): ScopeRead {
  const known = reads.get(scope.tree) ?? new Map<string, ScopeRead>();
  reads.set(scope.tree, known);
  const key = `${scope.startIndex}-${scope.endIndex}`;
  let read = known.get(key);
  if (!read) {
    const { text } = scope;
    read = { text, code: codeOf(text), parents: new Parents(scope), arms: armStarts(text, scope.startIndex), mentions: new Map() };
    known.set(key, read);
  }
  return read;
}

/** The places that can write or check the variable, or null when nothing can be told of it. */
function mentionsOf({ code, parents, mentions }: ScopeRead, scope: Node, declaration: Node): Mention[] | null {
  const known = mentions.get(declaration.startIndex);
  if (known !== undefined) return known;
  const { text: name, startIndex } = declaration;
  const places = placesOf(code, name);
  const found = places.length < 2 || places.length > NAMES_MAX ? null
    : mentionsAt(scope, places.filter(at => !isPlainRead(code, at + name.length)), declaration, parents);
  mentions.set(startIndex, found);
  return found;
}

function offsetIn(text: string, { startPosition: { row, column } }: Node, { line, character }: Location): number {
  return line < row ? -1 : offsetAt(text, { line: line - row, character: line === row ? character - column : character });
}

/** The code that sees the variable, or null for a member of a class or file: what that holds can change with any call. */
function scopeOf(declaration: Node): Node | null {
  let node = declaration.parent;
  for (let level = 0; node && level < LEVELS_MAX; level++) {
    if (node.type === "class_body") return null;
    if (DECLARING.has(node.type)) return node;
    node = node.parent;
  }
  return null;
}

/** Where the name stands in the code, a member of that name (`x->name`) apart. */
function placesOf(code: string, name: string): number[] {
  return [...wordsIn(code, name)].filter(at => {
    const before = code.slice(Math.max(0, at - 8), at);
    return !/(?:->\??|\?->|\.|::)\s*$/.test(before) || /\.\.\s*$/.test(before);
  });
}

const GIVEN_AFTER = /\s*(?:=(?!=)|\))/y;
const CHECK_BEFORE = /\w+p\s*\(\s*$/;
const FOREACH = /\bforeach\b/;

/** Where the first sign of flow of a variable is, by where it is declared: the text does not change. */
const firstSigns = new WeakMap<ReceiverSource, Map<number, number>>();

/**
 * Whether the text from the declaration to a place has any sign of a flow:
 * `x =`, `foreach (list, x)` or `stringp(x)`. Without one there is none, and
 * most variables have none: they are passed on and asked for members.
 */
export function hasSignOfFlow(source: ReceiverSource, declaration: Declaration, use: Location): boolean {
  const start = source.offsetOf(declaration.nameRange.start);
  const end = source.offsetOf(use);
  if (end - start > SCOPE_CHARS_MAX) return false;
  const known = firstSigns.get(source) ?? new Map<number, number>();
  firstSigns.set(source, known);
  const first = known.get(start) ?? start + firstSign(source.code.slice(start, start + SCOPE_CHARS_MAX), declaration);
  known.set(start, first);
  return first < end;
}

/** Infinity without one. The `foreach` of `foreach (list, T x)` stands before the text, as its `)` tells. */
function firstSign(code: string, { name, kind }: Declaration): number {
  const foreachAt = code.search(FOREACH);
  return [...wordsIn(code, name)].find(at => {
    GIVEN_AFTER.lastIndex = at + name.length;
    const [after] = GIVEN_AFTER.exec(code) ?? [];
    if (after === undefined) return false;
    if (after.endsWith("=") || (at === 0 && kind === "variable")) return true;
    return (foreachAt >= 0 && foreachAt < at) || CHECK_BEFORE.test(code.slice(Math.max(0, at - 100), at));
  }) ?? Infinity;
}

/** `x->` and `x[`: whatever it is in, this only reads the variable and checks nothing. */
function isPlainRead(code: string, end: number): boolean {
  return /^\s*(?:->|\?->|\[)/.test(code.slice(end, end + 20));
}

/** Each place and what it does to the variable, or null when that can happen at any time or is not known. */
function mentionsAt(scope: Node, places: number[], declaration: Node, parents: Parents): Mention[] | null {
  const mentions: Mention[] = [];
  for (const at of places) {
    const index = scope.startIndex + at;
    const node = scope.descendantForIndex(index, index + 1);
    // In the text of a macro, or in code the parser reads as something else.
    if (node?.type !== "identifier") return null;
    if (!parents.add(node)) return null;
    const write = assignmentAt(node, declaration, parents);
    if (write === "declared") return null;
    if (write !== null && isInClosure(node, scope, parents)) return null;
    mentions.push({ node, write });
  }
  return mentions;
}

function isInClosure(node: Node, scope: Node, parents: Parents): boolean {
  let at: Node | null = node;
  for (let level = 0; at && at.id !== scope.id && level < LEVELS_MAX; level++) {
    if (isClosure(at, parents)) return true;
    at = parents.of(at);
  }
  return false;
}

// ---------------------------------------------------------------------------
// The walk
// ---------------------------------------------------------------------------

function walkUp(walk: Walk): void {
  const around = walk.scope.descendantForIndex(Math.max(walk.scope.startIndex, walk.place - 1), walk.place);
  // Before the first name of a statement is only the block it stands in.
  if (!around || !walk.parents.add(around)) return;
  let child = around.children.find(({ startIndex }) => startIndex === walk.place) ?? around;
  for (let level = 0; child.id !== walk.scope.id && level < LEVELS_MAX; level++) {
    const parent = walk.parents.of(child);
    if (!parent || !passSiblings(walk, parent, child) || !leave(walk, parent, child)) return;
    child = parent;
  }
}

/** Read the siblings before `child`, the nearest first. False when that ended the walk. */
function passSiblings(walk: Walk, parent: Node, child: Node): boolean {
  const before = walk.mentions.filter(({ node }) => node.startIndex >= parent.startIndex && node.startIndex < child.startIndex);
  if (!LOOPS.has(parent.type)) return passAll(walk, parent, child, before);
  // What is before the first `;` of a `for`, or a `foreach` iterates over, runs once; the rest in each round.
  const round = parent.children.find(({ type }) => type === (parent.type === "for_statement" ? ";" : "foreach_lvalues"))?.startIndex ?? parent.startIndex;
  if (child.startIndex < round) return passAll(walk, parent, child, before);
  if (child.id === parent.child(parent.childCount - 1)?.id) {
    // The step of a `for` stands before the body and runs after it.
    const step = parent.type === "for_statement" ? parent.children.filter(({ type }) => type === ";")[1]?.startIndex ?? Infinity : Infinity;
    const inRound = before.filter(({ node }) => node.startIndex >= round && node.startIndex < step);
    if (!passAll(walk, parent, child, inRound)) return false;
  }
  // The next round brings what this one assigns.
  if (isWritten(walk, round, parent.endIndex)) return false;
  return passAll(walk, parent, child, before.filter(({ node }) => node.startIndex < round));
}

function isWritten({ mentions }: Walk, from: number, to: number): boolean {
  return mentions.some(({ node, write }) => write !== null && node.startIndex >= from && node.startIndex < to);
}

function passAll(walk: Walk, parent: Node, child: Node, before: Mention[]): boolean {
  // Bounded: each round takes at least the last of the mentions away.
  while (before.length > 0) {
    const sibling = parent.childWithDescendant(before[before.length - 1].node);
    if (!sibling) return false;
    const inside = before.splice(before.findIndex(({ node }) => node.startIndex >= sibling.startIndex));
    if (!isOtherBranch(parent, sibling) && !passSibling(walk, parent, child, sibling, inside)) return false;
  }
  return true;
}

/** The branch that did not run when a later part of the same `if` or `?:` does. */
function isOtherBranch(parent: Node, sibling: Node): boolean {
  if (parent.type === "cond_expr") return sibling.id === parent.child(2)?.id;
  return parent.type === "if_statement" && sibling.previousSibling?.type === ")";
}

function passSibling(walk: Walk, parent: Node, child: Node, sibling: Node, mentions: Mention[]): boolean {
  const { directives } = walk;
  const isSure = !(walk.parents.of(parent)?.type === "switch_statement" && hasLabelBetween(parent, sibling, child)) &&
    directives.isSure(sibling.startIndex) && !isMaybeBody(directives, sibling);
  const writes = mentions.filter(mention => reaches(walk, sibling, mention));
  if (writes.length === 0) {
    if (isSure && mentions.every(({ write }) => write === null)) walk.checks.push(...checksPassed(walk, parent, child, sibling));
    return true;
  }
  const [{ node, write }] = writes;
  if (writes.length === 1 && isSure && write !== null && write !== "unknown" && directives.isSure(node.startIndex) &&
    isAlwaysRun(node, sibling, isPassed(parent, child, sibling), walk.parents)) walk.assigned = write;
  return false;
}

/** With a directive inside the statement before, as in `if (a)\n#ifdef B\n f();\n#endif`, this one can be its body. */
function isMaybeBody(directives: Directives, statement: Node): boolean {
  let previous = statement.previousSibling;
  for (let step = 0; previous?.type.startsWith("preproc_") && step < LEVELS_MAX; step++) previous = previous.previousSibling;
  return previous !== null && (LOOPS.has(previous.type) || previous.type === "if_statement") && directives.hasAny(previous);
}

/** Whether what is written there can be in the variable at the place. */
function reaches({ directives, place, parents }: Walk, sibling: Node, { node, write }: Mention): boolean {
  if (write === null || directives.areApart(node.startIndex)) return false;
  // In `x = x->next` the place reads what was there before.
  if (write !== "unknown" && write.expression.startIndex <= place && place <= write.expression.endIndex) return false;
  let hasLeft = false;
  let at = node;
  for (let level = 0; at.id !== sibling.id && level < LEVELS_MAX; level++) {
    const parent = parents.of(at);
    if (!parent) break;
    const isBranch = parent.type === "if_statement" && at.previousSibling?.type !== "(";
    // A branch that ends in `return`. One that ends in `break` leads here when the loop is inside the sibling.
    if (isBranch && leavesBlock(at) && !directives.hasAny(parent)) hasLeft = true;
    if (LOOPS.has(parent.type) || parent.type === "switch_statement" || parent.type === "catch_expr") return true;
    at = parent;
  }
  return !hasLeft;
}

function hasLabelBetween(block: Node, sibling: Node, child: Node): boolean {
  return block.children.some(({ type, startIndex }) =>
    (type === "case_clause" || type === "default_clause") && startIndex > sibling.startIndex && startIndex <= child.startIndex);
}

/** Whether `sibling` is a condition that is true wherever `child` runs. */
function isPassed(parent: Node, child: Node, sibling: Node): boolean | null {
  const before = sibling.previousSibling?.type;
  switch (parent.type) {
    case "if_statement": return before === "(" ? child.previousSibling?.type !== "else" : null;
    case "while_statement": case "for_statement":
      return before === (parent.type === "for_statement" ? ";" : "(") && child.previousSibling?.type === ")" ? true : null;
    case "land_expr": return true;
    case "lor_expr": return false;
    case "cond_expr": return sibling.id === parent.child(0)?.id ? child.id === parent.child(2)?.id : null;
    default: return null;
  }
}

/** The checks that hold at `child` because of an earlier sibling. */
function checksPassed({ name, directives }: Walk, parent: Node, child: Node, sibling: Node): Check[] {
  const isTrue = isPassed(parent, child, sibling);
  // With `#if` between the condition and the branch, the branch may be another one.
  if (isTrue !== null) return directives.hasBetween(parent.startIndex, child.startIndex) ? [] : checksOf(sibling, name, isTrue);
  if (sibling.type !== "if_statement" || directives.hasAny(sibling)) return [];
  const condition = sibling.child(2);
  const branches = sibling.children.filter(({ previousSibling }) => previousSibling?.type === ")" || previousSibling?.type === "else");
  const [then, otherwise] = branches;
  if (!condition || !then) return [];
  if (leavesBlock(then)) return checksOf(condition, name, false);
  return otherwise && leavesBlock(otherwise) ? checksOf(condition, name, true) : [];
}

/**
 * Go from `child` out of `parent`. False when `child` is a function that can
 * run after the variable got another value: it is assigned below, or in a loop
 * around, whose rounds share the variable.
 */
function leave(walk: Walk, parent: Node, child: Node): boolean {
  if (!isClosure(child, walk.parents)) return true;
  if (isWritten(walk, child.startIndex, walk.scope.endIndex)) return false;
  let at: Node | null = parent;
  for (let level = 0; at && level < LEVELS_MAX; level++) {
    if (LOOPS.has(at.type) && isWritten(walk, at.startIndex, at.endIndex)) return false;
    if (at.id === walk.scope.id) return true;
    at = walk.parents.of(at);
  }
  return true;
}

// ---------------------------------------------------------------------------
// `#if`
// ---------------------------------------------------------------------------

const DIRECTIVE = /^[ \t]*#[ \t]*(if|ifdef|ifndef|else|elif|elseif|endif)\b/gm;

/** An arm of an `#if` that stands at `opened`, in the arm `around` it. */
interface Arm { opened: number; around: Arm | null }

/** A directive, and the arm that the code after it is in: null outside of every `#if`. */
interface ArmStart { at: number; arm: Arm | null }

function armStarts(text: string, start: number): ArmStart[] {
  const starts: ArmStart[] = [];
  let arm: Arm | null = null;
  for (const { index, 1: word } of text.includes("#") ? text.matchAll(DIRECTIVE) : []) {
    const at = start + index;
    if (word.startsWith("if")) arm = { opened: at, around: arm };
    else if (arm) arm = word === "endif" ? arm.around : { opened: arm.opened, around: arm.around };
    starts.push({ at, arm });
  }
  return starts;
}

/** The arms of the `#if`s of a text, seen from a place: the tree holds the code of all of them. */
class Directives {
  private readonly places: number[];
  /** The arms the place is in, by where their `#if` stands. */
  private readonly own: ReadonlyMap<number, Arm>;

  constructor(private readonly starts: readonly ArmStart[], place: number) {
    this.places = starts.map(({ at }) => at);
    const around: Arm[] = [];
    // Bounded: each step goes one `#if` out.
    for (let arm = this.armAt(place); arm; arm = arm.around) around.push(arm);
    this.own = new Map(around.map(arm => [arm.opened, arm]));
  }

  hasBetween(from: number, to: number): boolean {
    return firstIndexAtOrAfter(this.places, from) < firstIndexAtOrAfter(this.places, to);
  }

  hasAny({ startIndex, endIndex }: Node): boolean {
    return this.hasBetween(startIndex, endIndex);
  }

  private armAt(at: number): Arm | null {
    return this.starts[firstIndexAtOrAfter(this.places, at) - 1]?.arm ?? null;
  }

  /** Is the code at `other` compiled wherever that at the place is? The arms around its own then hold the place too. */
  isSure(other: number): boolean {
    const arm = this.armAt(other);
    return arm === null || this.own.get(arm.opened) === arm;
  }

  /** Are the two in different arms of one `#if`, so that no program has both? */
  areApart(other: number): boolean {
    let arm = this.armAt(other);
    // Bounded: each step goes one `#if` out.
    while (arm && !this.own.has(arm.opened)) arm = arm.around;
    return arm !== null && this.own.get(arm.opened) !== arm;
  }
}

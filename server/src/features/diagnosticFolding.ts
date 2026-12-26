/**
 * One mistake is one diagnostic, and no mistake is lost (ADR 0053).
 *
 * Pike goes on after an error, and what it lacks then causes more messages:
 * `foo();` with an unknown `foo` is "Undefined identifier foo." and "Calling a
 * void expression." A message is folded into another only when it is proven to
 * be about the same mistake: by the order in which one action of Pike's
 * compiler prints them, or by the place of the missing name in the program.
 * Everything else stays a diagnostic of its own. Lines that only continue a
 * message ("Expected: int.") are joined to it earlier, in Common.pike.
 */

import type { Node } from "web-tree-sitter";
import type { Tree } from "../parser";
import type { PikeDiagnostic } from "./pikeWorkerTypes";
import { OPENING_BRACE } from "./diagnosticFindings";
import { spelling } from "./diagnosticRanges";
import { NO_MACROS, type MacroUses } from "./macroUses";

/** What follows from what. */
export interface Folding {
  /** For each message, the index of the one it follows from, or null. */
  heads: (number | null)[];
  /** The missing name that a message is about, by its index. */
  names: Map<number, Node>;
}

/** The input is in the order of Pike's lines. */
export function foldMessages(diagnostics: PikeDiagnostic[], tree?: Tree, macros: MacroUses = NO_MACROS): Folding {
  const folding: Folding = { heads: diagnostics.map(() => null), names: new Map() };
  foldSequences(diagnostics, folding.heads);
  if (tree) foldMissingValues(diagnostics, folding, tree, macros);
  return folding;
}

const sameLine = (a: PikeDiagnostic, b: PikeDiagnostic | undefined): boolean =>
  b !== undefined && a.line === b.line && a.file === b.file && a.severity === b.severity;

// ---------------------------------------------------------------------------
// Messages that one action prints one after the other
// ---------------------------------------------------------------------------

const LOADING_FAILED = /^(?:Error finding program$|Error finding module to import|Couldn't index a module with |Error resolving '|Error looking up ')/;
const WHY_LOADING_FAILED = /^(?:Compilation failed\.|Cpp\(\) failed|Cast ".*" to program failed in )/;
const NO_PROGRAM = /^Illegal program pointer\.$/;

/**
 * What directly follows a message when it is the same report: a step has the
 * text before and the text after, per file of Pike 8.0.1116's sources.
 */
const SEQUENCES: readonly { first: RegExp; next: RegExp; when?: (first: PikeDiagnostic, all: PikeDiagnostic[]) => boolean }[] = [
  // language.yacc, end_block: one action prints "Missing '}'.", where the block opens, and this.
  { first: /^Missing '}'\.$/, next: /^Unexpected end of file\.$/, when: ({ related }) => related?.some(({ message }) => OPENING_BRACE.test(message)) ?? false },
  // language.yacc, new_arg_name: one action prints both.
  { first: /^Variable .+ appears twice in argument list\.$/, next: /^Duplicate local variable / },
  // lexer.h gives the parser no token for the character. Nothing else makes an `$undefined`.
  { first: /^Illegal character /, next: /^syntax error, unexpected \$undefined/ },
  // Pike 8.0.1956 names no token. The character is an error, unless the parser still skips after an earlier one.
  // Not for a NUL: the parser gets the end of the file for it.
  { first: /^Illegal character (?!\(NUL)/, next: /^syntax error$/, when: isFirstSyntaxError },
  // preprocessor.h, one call of a macro. The errors keep this order, each at most once.
  { first: /^(?:Too few arguments to macro|End of file in macro call)/, next: /^Missing \) in the macro / },
  { first: /^(?:Too few arguments to macro|End of file in macro call|Missing \) in the macro )/, next: /^Wrong number of arguments to macro\.$/ },
  // las.c, optimize_replace: the text of the exception.
  { first: /^Optimizer failure in replace\(\)\.$/, next: /^Replace must have equal-sized from and to arrays\.$/ },
  // program.c, handle_compile_exception: the text of the exception. Then `inherit` has no program.
  { first: LOADING_FAILED, next: WHY_LOADING_FAILED },
  { first: WHY_LOADING_FAILED, next: NO_PROGRAM },
  { first: /^(?:Error finding program$|Couldn't find program |(?:Failed to|Couldn't) index (?:a )?module\b)/, next: NO_PROGRAM },
];

/** Whether no syntax error comes before the message, in any file: an included one has the same parser. */
function isFirstSyntaxError(message: PikeDiagnostic, all: PikeDiagnostic[]): boolean {
  return all.findIndex(other => other === message || /^syntax error/.test(other.message)) === all.indexOf(message);
}

function foldSequences(diagnostics: PikeDiagnostic[], heads: (number | null)[]): void {
  diagnostics.forEach((diagnostic, i) => {
    const next = diagnostics[i + 1];
    if (next === undefined || !sameLine(diagnostic, next)) return;
    const follows = SEQUENCES.some(({ first, next: after, when }) =>
      first.test(diagnostic.message.trim()) && after.test(next.message.trim()) && (when?.(diagnostic, diagnostics) ?? true));
    if (!follows) return;
    // Why a file could not be loaded says more than that it could not.
    if (WHY_LOADING_FAILED.test(next.message)) heads[i] = i + 1;
    else heads[i + 1] = i;
  });
}

// ---------------------------------------------------------------------------
// Messages about the use of a value that is missing
// ---------------------------------------------------------------------------

type Value = "void" | "zero";
interface MissingName { name: string; value: Value; /** Its last name: `File` for `Stdio.File`. */ module?: string }

/** Messages about a name without a value. Pike goes on with nothing (`void`) or with zero. */
const MISSING_NAME: readonly { message: RegExp; value: Value }[] = [
  { message: /^Undefined identifier ::(?<name>\S+)\.$/, value: "zero" },
  { message: /^Undefined identifier (?<name>\S+)\.$/, value: "void" },
  { message: /^(?<name>\S+) not defined in local scope\.$/, value: "void" },
  { message: /^Index '(?<name>[^']+)' not present in module (?:\S*\.)?(?<module>[^\s.]*)\.$/, value: "zero" },
];
/** A message Pike prints about a use. `got` is the type it names in it, where that tells it from another mistake. */
interface Said { message: RegExp; got?: string }
interface Use extends Said { node: Node }

/**
 * Give each message about a missing name what Pike says about its use. The
 * n-th message about a name is about its n-th place on the line. A line with
 * fewer messages than places proves nothing, and nothing is folded there. One
 * with more, and no macro that could hold the name, repeats a message: Pike
 * compiles some expressions twice.
 */
function foldMissingValues(diagnostics: PikeDiagnostic[], { heads, names }: Folding, tree: Tree, macros: MacroUses): void {
  diagnostics.forEach((diagnostic, i) => {
    const missing = missingName(diagnostic);
    if (!missing || diagnostic.file !== undefined) return;
    const same = diagnostics.flatMap((other, j) => other.message === diagnostic.message && sameLine(diagnostic, other) ? [j] : []);
    const places = namesOnLine(tree, diagnostic.line - 1, missing);
    const at = same.indexOf(i);
    if (places.length === 0 || places.length > same.length) return;
    if (places.length < same.length && macros.on(diagnostic.line - 1).length > 0) return;
    if (at < places.length) names.set(i, places[at]);
    else heads[i] = same[at % places.length];
  });
  const said = new Set<string>();
  for (const [i, name] of names) {
    const { value } = missingName(diagnostics[i])!;
    for (const { message, got, node } of usesOf(name, value)) {
      // `f(nope, nope)` lacks arguments once.
      const once = `${message.source}:${node.id}`;
      if (said.has(once)) continue;
      const at = diagnostics.findIndex((other, j) => j > i && heads[j] === null && sameLine(diagnostics[i], other)
        && message.test(other.message.trim()) && (got ?? other.actual_type) === other.actual_type);
      if (at < 0) continue;
      said.add(once);
      heads[at] = i;
    }
  }
}

function missingName({ message }: PikeDiagnostic): MissingName | null {
  for (const { message: pattern, value } of MISSING_NAME) {
    const { name, module } = pattern.exec(message.trim())?.groups ?? {};
    if (name) return { name, value, module };
  }
  return null;
}

/** Where the name stands on this line: behind its module, or not behind a dot when none is named. */
function namesOnLine(tree: Tree, row: number, { name, module }: MissingName): Node[] {
  const spelled = spelling(name);
  return tree.rootNode.descendantsOfType("identifier", { row, column: 0 }, { row: row + 1, column: 0 })
    .filter((node): node is Node => node !== null && node.startPosition.row === row && spelled.test(node.text))
    .filter(node => {
      const dot = node.previousSibling;
      if (dot?.text !== "." && dot?.text !== "->") return module === undefined;
      return module !== undefined && lastName(dot.previousSibling?.text ?? "") === module;
    });
}

const lastName = (text: string): string => text.split(".").at(-1)!;

const CONDITIONS: Readonly<Record<string, RegExp>> = {
  if_statement: /^Conditional expression is void\.$/,
  while_statement: /^for\(\): Conditional expression is void\.$/,
  for_statement: /^for\(\): Conditional expression is void\.$/,
  do_while_statement: /^do - while\(\): Conditional expression is void\.$/,
  switch_statement: /^switch\(\): Conditional expression is void\.$/,
};

/**
 * What Pike 8.0.1116 says about the uses of a value that is not there, going
 * from the name outwards until a use gives a value again. Each line was read
 * from its output (tests/lsp/oneMistake.test.ts has the programs).
 */
function usesOf(name: Node, missing: Value): Use[] {
  const uses: Use[] = [];
  let value: Value = missing;
  let node = name;
  // Bounded: each step moves to the parent in a finite syntax tree.
  for (let parent = node.parent; parent; parent = node.parent) {
    const step: Step = stepOut(node, parent, value);
    for (const said of step.says ?? []) uses.push({ ...said, node: parent });
    if (!step.value) break;
    value = step.value;
    node = parent;
  }
  return uses;
}

/** The messages about `node` as a part of `parent`, and what the value of `parent` is then. Without a value, Pike goes on normally. */
interface Step { says?: Said[]; value?: Value }

const says = (message: RegExp, value?: Value): Step => ({ says: [{ message }], value });

function stepOut(node: Node, parent: Node, value: Value): Step {
  const type = parent.type;
  if (type === "id_type") return says(/^Illegal program identifier: 0\.$/);
  if (type === "argument_list") return value === "void" ? says(tooFewArguments(parent)) : {};
  if (parent.childCount === 1 || type === "scope_expr" || type === "primary_expr") return { value };
  if (type === "inherit_decl") return { says: [{ message: NO_PROGRAM }] };
  if (type === "postfix_expr") {
    if (node.id === parent.child(0)?.id) return stepPostfix(parent, value);
    // The name behind the dot stands for the whole. Other parts are an index.
    return node.type === "identifier" ? { value } : {};
  }
  return value === "void" ? stepVoid(node, parent) : stepZero(parent);
}

function stepZero(parent: Node): Step {
  if (parent.type === "unary_expr" && parent.child(0)?.text === "@") return says(/^Bad argument to splice operator\.$/);
  const isOldForeach = parent.type === "foreach_statement" && !parent.descendantsOfType("foreach_lvalues")[0]?.childForFieldName("key");
  if (isOldForeach) return { says: [{ message: /^Bad argument 1 to foreach\(\)\.$/, got: "zero" }, INDEXING_ZERO] };
  return {};
}

const INDEXING_ZERO: Said = { message: /^Indexing on illegal type\.$/, got: "zero" };

function stepPostfix(use: Node, value: Value): Step {
  switch (use.child(1)?.text) {
    // `a.b`: the dot looks up a module, and says nothing more about a missing one.
    case ".": return { value: "zero" };
    case "(":
      return value === "void" ? says(/^Calling a void expression\.$/, "zero")
        : says(/^(?:Attempt to call a non function value|Too many arguments to) `\(\) \(function call\)/);
    case "[":
      if (use.children.some(child => child?.text === "..")) return value === "zero" ? says(/^Invalid range operation\.$/) : {};
      return stepIndex(value);
    case "->": return stepIndex(value);
    default: return {};
  }
}

const stepIndex = (value: Value): Step => value === "void" ? says(/^Indexing a void expression\.$/, "zero") : { says: [INDEXING_ZERO] };

/** The uses that only miss a value when there is none at all; a zero is one. */
function stepVoid(node: Node, parent: Node): Step {
  const isCondition = parent.childForFieldName("condition")?.id === node.id;
  switch (parent.type) {
    case "if_statement": case "while_statement": case "for_statement": case "do_while_statement":
      return isCondition ? says(CONDITIONS[parent.type]) : {};
    case "switch_statement": return says(CONDITIONS[parent.type]);
    case "foreach_statement": return says(/^foreach\(\): Looping over a void expression\.$/);
    case "comma_expr": return stepComma(node, parent);
    case "mapping_pair": return says(/^Odd number of arguments to aggregate_mapping\(\)\.$/);
    case "cast_expr": case "soft_cast_expr": return { value: "void" };
    case "local_declaration": case "for_init_decl": return says(/^Assigning a void expression\.$/);
    case "cond_expr": return isCondition ? says(/^Conditional expression is void\.$/) : { value: "void" };
    default: return stepOperator(node, parent);
  }
}

/** The last of a list is its value. In a call, each is an argument. */
function stepComma(node: Node, list: Node): Step {
  let whole = list;
  while (whole.parent?.type === "comma_expr") whole = whole.parent;
  if (whole.parent?.type === "argument_list") return says(tooFewArguments(whole.parent));
  return node.id === list.lastChild?.id ? { value: "void" } : {};
}

function stepOperator(node: Node, parent: Node): Step {
  const operator = parent.children.find(child => child && !child.isNamed)?.text;
  const isFirst = parent.child(0)?.id === node.id;
  switch (operator) {
    case "=": return isFirst ? {} : says(/^Assigning a void expression\.$/, "void");
    case "!": return says(/^Too few arguments to `! /);
    case "==": return says(/^Too few arguments to `== /);
    case "!=": return says(/^Too few arguments to `!= /);
    case "||": return isFirst ? says(/^Conditional uses void expression\.$/) : {};
    case "&&": return isFirst ? says(/^Conditional uses void expression\.$/, "void") : {};
    default: return {};
  }
}

/** Pike leaves an argument without a value out. */
function tooFewArguments(list: Node): RegExp {
  const name = /(?<![\p{L}\p{N}_])[\p{L}\p{N}_]+$/u.exec((list.parent?.child(0)?.text ?? "").trimEnd())?.[0] ?? "\\S+";
  return new RegExp(`^Too few arguments to ${name} `, "u");
}

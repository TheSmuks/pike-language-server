/**
 * Which names Pike's warnings about deprecated values mean (ADR 0053).
 *
 * Pike warns about a line and names nothing. "Calling a deprecated value." is
 * printed once for each call. "Using deprecated int value." is printed for each
 * step in which the compiler compares a type that has the mark (program.c,
 * push_type_attribute): seven times for `old() + old()`. So the first can be
 * counted and the second cannot. The server knows most names that have the
 * mark (deprecatedUses.ts). What Pike says goes to those, and a warning that
 * is not about one of them stays a diagnostic of its own.
 */

import type { Node } from "web-tree-sitter";
import { DiagnosticTag, type Diagnostic } from "vscode-languageserver/node";
import type { Tree } from "../parser";
import type { PikeDiagnostic } from "./pikeWorkerTypes";
import type { Folding } from "./diagnosticFolding";
import type { Finding } from "./diagnosticFindings";
import { compilerCode } from "./diagnosticCodes";
import type { CandidateFinder } from "./diagnosticCandidates";
import { CODE_DEPRECATED } from "./lintRules/deprecatedUses";
import type { MacroUses } from "./macroUses";

const CALL = /^Calling a deprecated value\.$/;
const VALUE = /^Using deprecated (.+) value\.$/s;

interface Place { node: Node; column: number }
/** A name with the mark, and the type of what it stands for. */
interface Known { node: Node; column: number; type?: string }

/** Give each name the messages about it. `uses` are the findings of the lint rule. */
export function foldDeprecated(diagnostics: PikeDiagnostic[], folding: Folding, tree: Tree, finder: CandidateFinder, macros: MacroUses, uses: Finding[]): void {
  const byRow = new Map<number, number[]>();
  diagnostics.forEach(({ message, severity, file, line }, i) => {
    if (file !== undefined || compilerCode(message, severity) !== CODE_DEPRECATED) return;
    const messages = byRow.get(line - 1);
    if (messages) messages.push(i);
    else byRow.set(line - 1, [i]);
  });
  const knownOn = new Map<number, Known[]>([...byRow.keys()].map(row => [row, []]));
  for (const { range: { start: { line: row, character: column } }, pikeKnows } of uses) {
    const known = pikeKnows && knownOn.get(row);
    const node = known && tree.rootNode.descendantForPosition({ row, column });
    if (node) known.push({ node, column: node.startPosition.column, type: pikeKnows.type });
  }
  for (const [row, messages] of byRow) {
    new DeprecatedLine(diagnostics, folding, finder, row, knownOn.get(row)!).fold(messages, macros.on(row).length);
  }
}

/** Say the name of what is deprecated, and keep Pike's words. */
export function nameDeprecated(warning: Diagnostic, uses: Finding[], uri: string): Diagnostic {
  const { line, character } = warning.range.start;
  const use = uses.find(({ range: { start }, pikeKnows }) => pikeKnows && start.line === line && start.character === character);
  if (!use) return { ...warning, tags: [DiagnosticTag.Deprecated] };
  const words = typeof warning.message === "string" ? warning.message : warning.message.value;
  return { ...warning, message: use.message, tags: use.tags, relatedInformation: [{ location: { uri, range: warning.range }, message: words }] };
}

class DeprecatedLine {
  /** The first message about a name, by the column of the name. */
  private readonly firstAt: Record<number, number> = {};
  private readonly named: Node[] = [];
  private readonly knownColumns: ReadonlySet<number>;
  /** By the words of a message, the names that it can be about: those that the server knows, and the others. */
  private readonly fitting = new Map<string, Known[]>();
  private readonly unknown = new Map<string, Place[]>();

  constructor(
    private readonly diagnostics: PikeDiagnostic[], private readonly folding: Folding,
    private readonly finder: CandidateFinder, private readonly row: number, private readonly known: Known[],
  ) {
    this.knownColumns = new Set(known.map(({ column }) => column));
  }

  fold(messages: number[], macroCount: number): void {
    const isCall = (i: number): boolean => CALL.test(this.diagnostics[i].message.trim());
    const calls = messages.filter(isCall);
    this.foldCalls(calls, messages.map(i => this.typeOf(i)));
    /** Messages without a name, by their words. */
    const unnamed: Record<string, number> = {};
    for (const i of messages.filter(message => !isCall(message))) {
      const name = this.nameOf(i);
      if (name) {
        this.give(name, i);
        continue;
      }
      const { message } = this.diagnostics[i];
      // One macro on the line: what it calls and what it uses are the same.
      const first = unnamed[message] ?? (macroCount === 1 ? calls[0] : undefined);
      if (first === undefined) unnamed[message] = i;
      else this.folding.heads[i] = first;
    }
  }

  private typeOf(i: number): string {
    return VALUE.exec(this.diagnostics[i].message.trim())?.[1] ?? "";
  }

  /** Pike says it once for each call. The type of the result has the name of a class: `object(is /a.pike()->Made)`. */
  private foldCalls(calls: number[], types: string[]): void {
    if (calls.length === 0) return;
    const called = this.finder.candidates(this.row, CODE_DEPRECATED, this.diagnostics[calls[0]]);
    const known = called.filter(({ start }) => this.knownColumns.has(start.column)).map(({ node }) => node);
    const rest = this.unknownNames(calls[0]).map(({ node }) => node);
    const members = rest.filter(isMember);
    const results = new Set(types.map(type => /->([^>]*)\)$/.exec(type)?.[1]));
    const others = members.length > 0 ? members : rest.filter(node => results.has(node.text));
    // With fewer messages than names left, Pike does not say which it means.
    const names = known.length + others.length <= calls.length ? [...known, ...others] : known;
    calls.forEach((i, nth) => {
      if (nth < names.length) this.give(names[nth], i);
    });
  }

  /** The name that a message about a value is about; null when several are left that the server does not know. */
  private nameOf(i: number): Node | null {
    const type = this.typeOf(i);
    let fitting = this.fitting.get(type);
    if (!fitting) this.fitting.set(type, fitting = this.known.filter(known => canBe(known.type, type)));
    const isNew = ({ column }: Place): boolean => this.firstAt[column] === undefined;
    const known = fitting.find(isNew) ?? fitting[0];
    if (known) return known.node;
    const others = this.unknownNames(i);
    const named = others.find(place => !isNew(place));
    if (named) return named.node;
    if (others.length === 0) return this.known[0]?.node ?? this.named[0] ?? null;
    return others.length === 1 ? others[0].node : null;
  }

  private give(name: Node, i: number): void {
    const first = this.firstAt[name.startPosition.column] ??= i;
    if (first !== i) {
      this.folding.heads[i] = first;
      return;
    }
    this.named.push(name);
    this.folding.names.set(i, name);
  }

  private unknownNames(i: number): Place[] {
    const { message } = this.diagnostics[i];
    let places = this.unknown.get(message);
    if (!places) {
      places = this.finder.candidates(this.row, CODE_DEPRECATED, this.diagnostics[i])
        .map(({ node, start: { column } }) => ({ node, column })).filter(({ column }) => !this.knownColumns.has(column));
      this.unknown.set(message, places);
    }
    return places;
  }
}

/** The lint rule finds a plain name, but not each member. */
const isMember = ({ previousSibling }: Node): boolean => previousSibling?.text === "->" || previousSibling?.text === ".";

const PLAIN_TYPES = new Set(["int", "string", "float", "array", "mapping", "multiset"]);

/** Whether Pike can call the value of a declaration so. Only plain types are written alike in both; a function that is not called is one itself. */
function canBe(declared: string | undefined, said: string): boolean {
  const plain = /^\w+/.exec(declared ?? "")?.[0] ?? "";
  if (!PLAIN_TYPES.has(plain) || declared?.includes("|")) return true;
  return /^\w+/.exec(said)?.[0] === plain || said.startsWith("function");
}

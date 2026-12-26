/**
 * Members from the compiler (ADR 0051), for a receiver whose type the source
 * does not give: the result of `map()`, an element of `a + b`, a variable that
 * holds one. A compile takes time, so nothing is asked that has no answer: what
 * is in a parameter or behind a key of a bare mapping is not known to Pike either.
 */

import { CompletionItemKind, type CompletionItem, type Position } from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import type { Node } from "web-tree-sitter";
import { placedExpression, readableType, type PlacedExpression } from "./compilerType";
import { padSortKey } from "./completion-items";
import { isCompletableIdentifier } from "./completion-stdlib";
import { valueSource } from "./expressionType";
import type { Given } from "./flowValues";
import { bindName, scopeAt } from "./nameBinding";
import type { TypeAtResult, TypeMember } from "./pikeWorkerTypes";
import { PRIMITIVE_TYPES } from "./scope-helpers";
import type { Location, SymbolTable } from "./symbolTable";
import { arrayElement, programName, typeAlternatives } from "./typeText";
import type { ResolutionContext } from "./workspaceResolution";

/**
 * The compiler's answer about the expression that `place` gives, or null when
 * there is none or the compiler cannot be asked; then nothing is placed.
 */
export type AskCompiler = (place: () => Promise<PlacedExpression | null>) => Promise<TypeAtResult | null>;

/** The open file as completion reads it: as written, or made to parse. */
export interface CompletedFile { uri: string; source: string; root: Node; table: SymbolTable }

/** Declared types that leave open which members there are. A bare mapping has none: `->` looks up a key. */
const OPEN: ReadonlySet<string> = new Set(["mixed", "object", "program", "array"]);
const BARE: ReadonlySet<string> = new Set([...OPEN, "mapping", "multiset", "function"]);

/** A receiver, and where it starts. The code before the caret stands at the same line and column in every reading of the file. */
export interface Receiver { text: string; start: Position }

/** What the code before says of a variable: what it was last given, and whether a check leaves only arrays. */
export interface KnownReceiver { given: Given | null; isArray: boolean }

/**
 * The members of the receiver before `at`. `isLate` when the compiler has not
 * answered in time.
 */
export async function compilerMembers(
  file: CompletedFile, receiver: Receiver, at: Location, resolution: ResolutionContext, ask: AskCompiler, known: KnownReceiver,
): Promise<{ items: CompletionItem[]; isLate: boolean }> {
  const none = { items: [], isLate: false };
  let isIterated = false;
  const answer = await ask(async () => {
    const asked = await expressionToAsk(file, receiver, at, resolution, known.given);
    isIterated = asked?.isIterated === true;
    return asked && asked.expression;
  });
  if (answer?.status === "timedOut") return { items: [], isLate: true };
  if (answer?.status !== "typed" || !answer.members) return none;
  if ((isIterated || known.isArray) && !isArray(answer.type)) return none;
  return { items: answer.members.filter(isOffered).map(member => itemFor(member, file.uri)), isLate: false };
}

/**
 * True for an array, whose members here are those of its elements. The members
 * of any other object are its own, and foreach gives values that Pike calls
 * `mixed`: the lines of a `Stdio.FILE`, what a list or an iterator holds.
 */
function isArray(type: string): boolean {
  return typeAlternatives(type).every(alternative => alternative === "zero" || arrayElement(alternative) !== null);
}

/** `isIterated` when the receiver holds the values of the expression, one after the other. */
interface AskedExpression { expression: PlacedExpression; isIterated: boolean }

/** The expression whose type has the receiver's members, or null when no compile can tell. */
async function expressionToAsk(
  file: CompletedFile, receiver: Receiver, at: Location, resolution: ResolutionContext, given: Given | null,
): Promise<AskedExpression | null> {
  const { uri, table } = file;
  const source = withPlainMember(file.source, at);
  const written = (): AskedExpression => ({ expression: placedExpression(source, receiver), isIterated: false });

  const [name] = /^\w+/.exec(receiver.text) ?? [""];
  const entity = name ? await bindName(resolution, { table, uri, scopeId: scopeAt(table, at), at }, name) : null;
  const decl = entity?.kind === "declaration" ? entity.decl : null;
  const isAlone = receiver.text === name;
  if (isAlone && (decl?.kind === "function" || decl?.kind === "method")) return null;
  if (!decl || (decl.kind !== "variable" && decl.kind !== "parameter")) return written();

  const types = typeAlternatives(decl.declaredType ?? "mixed");
  if (!types.some(type => BARE.has(type))) return isAlone && !types.some(mayHaveMembers) ? null : written();
  // For the compiler too, a `mixed` variable is `mixed`. Only its first value has a type.
  if (!isAlone || !types.some(type => OPEN.has(type))) return null;
  if (entity?.kind !== "declaration" || entity.uri !== uri) return null;
  if (given) return { expression: placedExpression(source, given), isIterated: given.isIterated };
  const value = valueSource(file.root, decl);
  return value && { expression: placedExpression(source, value.expression), isIterated: value.isIterated };
}

/** `source` with `x` for the member's name, so that typing the name asks the same question. */
function withPlainMember(source: string, at: Location): string {
  const offset = TextDocument.create("", "pike", 0, source).offsetAt(at);
  const [before] = /(?<!\w)\w*$/.exec(source.slice(Math.max(0, offset - 256), offset)) ?? [""];
  const [after] = /^\w*/.exec(source.slice(offset, offset + 256)) ?? [""];
  return `${source.slice(0, offset - before.length)}x${source.slice(offset + after.length)}`;
}

function mayHaveMembers(type: string): boolean {
  const name = programName(arrayElement(type) ?? type);
  return name !== null && !PRIMITIVE_TYPES.has(name);
}

/** Neither what `->` cannot reach nor an operator overload, which nobody writes after it. */
function isOffered({ name, isProtected }: TypeMember): boolean {
  return !isProtected && isCompletableIdentifier(name);
}

function itemFor({ name, type }: TypeMember, uri: string): CompletionItem {
  const kind = /^(?:scope\(|function\b)/.test(type) ? CompletionItemKind.Method : CompletionItemKind.Field;
  return { label: name, kind, detail: readableType(type, uri), sortText: padSortKey(5) + name, filterText: name };
}

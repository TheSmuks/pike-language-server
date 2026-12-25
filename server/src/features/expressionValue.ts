/**
 * The values `expressionType.ts` gives an expression.
 */

import { programAround, type Entity, type Place } from "./nameBinding";
import { isMemberlessType } from "./typeText";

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

export type TypeValue = Extract<Value, { kind: "type" }>;

/** What has members: a class, a file, or a program known only by its path. */
export type Program = Entity | { kind: "library"; path: string };

/** Can `value->name` name no declaration at all? */
export function isMemberless(value: Value): boolean {
  if (value.kind === "type") return isMemberlessType(value.text);
  return value.kind === "entity" && value.entity.kind === "declaration" && MEMBERLESS_KINDS.has(value.entity.decl.kind);
}

export const UNKNOWN_TYPE = "mixed";
const MEMBERLESS_KINDS: ReadonlySet<string> = new Set(["function", "method", "enum", "enum_member"]);

/** Something else than what is known: nothing is found on it, and it keeps an answer from being the only one. */
export function unknownAt(place: Place): Value {
  return { kind: "type", text: UNKNOWN_TYPE, place };
}

/** The class around a place, or the file when there is none, as `this` or `this_program`. */
export function enclosingProgram(place: Place, kind: "object" | "entity"): Value[] {
  const program = programAround(place);
  if (!program) return [];
  return [{ kind, entity: program.kind === "file" ? { ...program, isObject: kind === "object" } : program }];
}

/** A module is an object without being called; `X.pike` is a program. */
export function isModule(entity: Entity): boolean {
  return entity.kind === "file" && !entity.uri.endsWith(".pike");
}

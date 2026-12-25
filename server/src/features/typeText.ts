/**
 * Reading a declared type as text: `array(Foo|Bar)`, `function(int:Foo)`.
 *
 * Symbol tables keep a declaration's type as the source wrote it. These are
 * pure functions over that text; names in it are bound by `nameBinding.ts`.
 */

import { NAME_CHARACTER } from "./identifierText";

/** Split at a separator that is not inside parentheses. */
function splitTopLevel(text: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (ch === separator && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/** True when the parenthesis opening the text closes at its very end. */
function isWrapped(text: string): boolean {
  if (!text.startsWith("(") || !text.endsWith(")")) return false;
  let depth = 0;
  for (let i = 0; i < text.length - 1; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")") depth--;
    if (depth === 0) return false;
  }
  return true;
}

/** The alternatives of a type: `Foo|(Bar|void)` → Foo, Bar, void. */
export function typeAlternatives(text: string): string[] {
  const alternatives: string[] = [];
  const pending = [text];
  // Bounded: every step strips a wrapper or splits, so each pushed text is
  // strictly shorter than the one it came from.
  for (let next = pending.shift(); next !== undefined; next = pending.shift()) {
    const current = next.trim();
    if (current === "") continue;
    if (isWrapped(current)) { pending.unshift(current.slice(1, -1)); continue; }
    const parts = splitTopLevel(current, "|").flatMap(part => splitTopLevel(part, "&"));
    if (parts.length > 1) pending.unshift(...parts);
    else alternatives.push(current);
  }
  return alternatives;
}

/** The inside of `name( … )`, or null when the text is not that constructor. */
function argumentOf(text: string, constructor: string): string | null {
  const match = new RegExp(String.raw`^${constructor}\s*(\(.*\))$`, "s").exec(text);
  return match && isWrapped(match[1]) ? match[1].slice(1, -1).trim() : null;
}

const PROGRAM_NAME = new RegExp(String.raw`^\.?(?!\d)${NAME_CHARACTER}+(?:\s*\.\s*${NAME_CHARACTER}+)*$`, "u");

/** The dotted program name a single alternative names, or null. */
export function programName(alternative: string): string | null {
  const inner = argumentOf(alternative, "object") ?? alternative;
  return PROGRAM_NAME.test(inner) ? inner.replace(/\s+/g, "") : null;
}

/** What `array(T)` holds; `->` on an array maps over it. */
export function arrayElement(alternative: string): string | null {
  return argumentOf(alternative, "array");
}

/** The type of `value[key]` for one alternative of the value's type. */
export function indexedType(alternative: string): string | null {
  return arrayElement(alternative) ?? mappedType(alternative);
}

/** What `mapping(K:V)` holds, also under `value->key`. */
export function mappedType(alternative: string): string | null {
  return mappingParts(alternative)?.[1] ?? null;
}

/** The type of the keys of `mapping(K:V)`. */
export function keyedType(alternative: string): string | null {
  return mappingParts(alternative)?.[0] ?? null;
}

function mappingParts(alternative: string): string[] | null {
  const mapping = argumentOf(alternative, "mapping");
  const parts = mapping === null ? [] : splitTopLevel(mapping, ":").map(part => part.trim());
  return parts.length === 2 ? parts : null;
}

/** The type a call of one alternative returns: `function(int:Foo)` → Foo. */
export function returnedType(alternative: string): string | null {
  const signature = argumentOf(alternative, "function");
  if (signature === null) return null;
  const parts = splitTopLevel(signature, ":");
  return parts.length === 2 ? parts[1].trim() : null;
}

/** The argument types of `function(int, string : Foo)`: int, string. */
export function functionArguments(alternative: string): string[] | null {
  const signature = argumentOf(alternative, "function");
  if (signature === null) return null;
  const args = splitTopLevel(splitTopLevel(signature, ":")[0], ",").map(type => type.trim());
  return args.filter(type => type !== "");
}

const MEMBERLESS_TYPE = /^(mapping|multiset|string|int|float|function|void|zero)\b/;

/**
 * Has a value of this type no declared members? For a mapping `->name` is a
 * lookup, for the others it does not compile or fails (see receiverMembers.ts).
 */
export function isMemberlessType(alternative: string): boolean {
  const element = arrayElement(alternative);
  return element === null ? MEMBERLESS_TYPE.test(alternative) : typeAlternatives(element).every(isMemberlessType);
}

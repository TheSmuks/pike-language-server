/**
 * Names as Pike's lexer reads them.
 *
 * Every letter and digit beyond ASCII is part of a name: under 8.0.1116
 * `int länge = 3;` compiles, and so do `x²`, `αβ` and `日本`. (So does `€x`;
 * no editor takes a sign for a part of a word, so it is left out here.)
 */

/** What a name is made of, in a regular expression with the flag `u`. */
export const NAME_CHARACTER = String.raw`[\p{L}\p{M}\p{N}_]`;
const NAME = new RegExp(`(?!\\d)${NAME_CHARACTER}+`, "gu");
const WHOLE_NAME = new RegExp(`^${NAME.source}$`, "u");
const CHARACTER = new RegExp(NAME_CHARACTER, "u");

export function isIdentifier(text: string): boolean {
  return WHOLE_NAME.test(text);
}

/** Is one character part of a name? Asked for every character of a chain, mostly ASCII. */
export function isNameCharacter(character: string): boolean {
  return /\w/.test(character) || (character > "\x7f" && CHARACTER.test(character));
}

/** Does the text have the name, not as a part of a longer one? */
export function hasWord(text: string, name: string): boolean {
  return wordFrom(text, name, 0) >= 0;
}

/** Where the text has the name. */
export function wordsAt(text: string, name: string): number[] {
  const places: number[] = [];
  for (let at = wordFrom(text, name, 0); at >= 0; at = wordFrom(text, name, at + name.length)) places.push(at);
  return places;
}

function wordFrom(text: string, name: string, from: number): number {
  for (let start = text.indexOf(name, from); start >= 0; start = text.indexOf(name, start + 1)) {
    if (!isNameCharacter(text[start - 1] ?? " ") && !isNameCharacter(text[start + name.length] ?? " ")) return start;
  }
  return -1;
}

/** The names in a text, and where each starts. */
export function namesOf(text: string): Array<{ name: string; start: number }> {
  return [...text.matchAll(NAME)].map(({ 0: name, index: start }) => ({ name, start }));
}

/**
 * The name a caret is on, or stands right behind, as after a double click or
 * typing it. The `` ` `` of a getter belongs to its name.
 */
export function nameAtCaret(line: string, caret: number): { name: string; start: number } | null {
  return namesOf(line).find(({ name, start }) =>
    caret >= start - (line[start - 1] === "`" ? 1 : 0) && caret <= start + name.length) ?? null;
}

/**
 * The property name a `\`name` / `\`name=` declaration contributes.
 *
 * Only a backtick followed by an identifier is a property. An operator
 * overload — `\`+`, `\`[]`, `\`()`, `\`->` — keeps its declared spelling,
 * because it is not a member anyone reads by name.
 */
export function propertyNameOf(declared: string): string | null {
  const name = declared.replace(/^`|=$/g, '');
  return declared.startsWith('`') && isIdentifier(name) ? name : null;
}

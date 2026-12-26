/**
 * Names that a macro puts together: after `#define MK(X) X##g`, `MK(Do)` is
 * `Dog`, which no text spells. The places that have the missing part.
 */

const DEFINE = /^[ \t]*#[ \t]*define[ \t]+\w+(?:\(([^)\n]*)\))?((?:[^\\\n]|\\\r?\n|\\)*)/gm;
const PASTED = /(?<!\w)\w+(?:\s*##\s*\w+)+/g;
/** Places kept of each kind: a message names no more. */
const PLACES_MAX = 10;
/** Arguments in one pasted name for which it is worked out what they have to be. */
const ARGUMENTS_MAX = 3;
/** Between an argument and its comma. */
const SPACE_CHARS_MAX = 20;

export interface PastedPart { uri: string; offset: number }

export class MacroPastes {
  /** The macro makes the name by itself, `Do##g`, or with what goes between its parts. */
  private readonly whole: PastedPart[] = [];
  /** Each part of the name: is it the argument that makes the name in some macro, and where it is one. */
  private readonly parts: ReadonlyMap<string, { isMissing: boolean; places: PastedPart[] }>;
  private isAnySplit = false;
  private readonly pairs: PastedPart[] = [];
  private readonly argument: RegExp;
  private readonly pair: RegExp;

  constructor(private readonly name: string) {
    const cuts = Array.from({ length: name.length - 1 }, (_, index) => [name.slice(0, index + 1), name.slice(index + 1)]);
    this.parts = new Map(cuts.flat().map(part => [part, { isMissing: false, places: [] }]));
    this.argument = new RegExp(`(?<=[(,]\\s{0,${SPACE_CHARS_MAX}})(?:${cuts.flat().join("|") || "(?!)"})(?=\\s{0,${SPACE_CHARS_MAX}}[,)])`, "g");
    this.pair = new RegExp(`(?<!\\w)(?:${cuts.map(([left, right]) => `${left}\\s*,\\s*${right}`).join("|") || "(?!)"})(?!\\w)`, "g");
  }

  /** Read one text. A name that is not one of ASCII is pasted by nobody. */
  add(uri: string, text: string): void {
    if (text.includes("##")) this.addMacros(uri, text);
    for (const { 0: word, index: offset } of text.matchAll(this.argument)) {
      const places = this.parts.get(word)?.places;
      if (places && places.length < PLACES_MAX) places.push({ uri, offset });
    }
    for (const { index: offset } of text.matchAll(this.pair)) if (this.pairs.length < PLACES_MAX) this.pairs.push({ uri, offset });
  }

  private addMacros(uri: string, text: string): void {
    for (const { 0: all, 1: parameters = "", 2: body, index } of text.matchAll(DEFINE)) {
      const isParameter = new Set(parameters.split(",").map(each => each.trim()));
      for (const { 0: chain, index: at } of body.matchAll(PASTED)) {
        const parts = chain.split("##").map(each => each.trim());
        if (parts.length > this.name.length) continue;
        if (parts.filter(part => isParameter.has(part)).length > ARGUMENTS_MAX) {
          this.isAnySplit = true;
          continue;
        }
        const made = new RegExp(`^${parts.map(part => isParameter.has(part) ? "(\\w+)" : part).join("")}$`).exec(this.name);
        if (!made) continue;
        const part = this.parts.get(made[1] ?? "");
        // Of `D##X##g` nobody looks for the `o` in the middle: the macro itself is the place.
        if (made.length === 1 || (made.length === 2 && !part)) this.addWhole({ uri, offset: index + all.length - body.length + at });
        else if (made.length === 2 && part) part.isMissing = true;
        else if (made.length > 2) this.isAnySplit = true;
      }
    }
  }

  private addWhole(place: PastedPart): void {
    if (this.whole.length < PLACES_MAX) this.whole.push(place);
  }

  /** Where a part of the name stands that a macro completes, once every text is read. */
  places(): PastedPart[] {
    const missing = [...this.parts.values()].flatMap(({ isMissing, places }) => isMissing ? places : []);
    return [...this.whole, ...missing, ...(this.isAnySplit ? this.pairs : [])];
  }
}

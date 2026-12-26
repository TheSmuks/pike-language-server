/** What the canaries became: nothing is tried twice. */
const OPEN_INDEX = /\[[^\S\n]*"([^"\\\n]*)$/;

export const openIndexIn = (before: string): boolean => OPEN_INDEX.test(before);
/** A name that is known only when the program runs has a fixed length. */
export const callOf = (name: string): RegExp => new RegExp(`\\b${name}\\(`);

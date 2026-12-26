/** From server/src/features/completion-keys.ts at 882847f: each start of a long word was tried against the rest of the line. */
import { CHAIN } from "./mappingKeys";

const OPEN_INDEX = new RegExp(String.raw`(${CHAIN})\s*\[\s*"([^"\\]*)$`, "u");

export const openIndexIn = (before: string): boolean => OPEN_INDEX.test(before);

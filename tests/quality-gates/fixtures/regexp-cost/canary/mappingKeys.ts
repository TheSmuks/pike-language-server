/** From server/src/features/mappingKeys.ts at 882847f. The pattern that is slow is put together in completion-keys.ts. */
export const NAME_CHARACTER = String.raw`[\p{L}\p{M}\p{N}_]`;
const NAME = `(?!\\d)${NAME_CHARACTER}+`;
const ARROW = String.raw`\s*(?:->\??|\?->)\s*`;
export const CHAIN = `${NAME}(?:${ARROW}${NAME})*`;

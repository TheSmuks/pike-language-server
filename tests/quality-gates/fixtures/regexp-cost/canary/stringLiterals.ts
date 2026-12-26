/** From server/src/features/stringLiterals.ts at 11b0b4e: white space after a string held the server for minutes. */
const COMMENT = String.raw`(?:\/\*[^*]*\*\/\s*|\/\/[^\n]*\n\s*)?`;
const HIDDEN_JOINT = new RegExp(String.raw`"\s*${COMMENT}\+?\s*${COMMENT}#?"`, "g");

export const mayHide = (text: string): boolean => HIDDEN_JOINT.test(text);

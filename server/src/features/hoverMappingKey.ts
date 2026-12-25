/**
 * Hover on a key of a mapping: what is known of it in the function that uses it
 * (ADR 0066). Its first use is no declaration, which Go to Definition and Find
 * References would have to agree on, so hover links to it.
 */

import { MarkupKind, type Hover, type MarkupContent } from "vscode-languageserver/node";
import { isIdentifier } from "./identifierText";
import type { UsedKey } from "./mappingKeys";

/** `typed` is what the compiler says of the expression, which has the type of the value. */
export function mappingKeyHover(uri: string, { key, start, receiver, valueType, uses }: UsedKey, typed: Hover | null): Hover {
  const name = isIdentifier(key) ? key : `"${key}"`;
  const signature = typed ? (typed.contents as MarkupContent).value : `\`\`\`pike\n${valueType} ${name}\n\`\`\``;
  const [{ line, character }] = uses;
  const first = `[line ${line + 1}](${uri}#L${line + 1},${character + 1})`;
  return {
    contents: { kind: MarkupKind.Markdown, value: `${signature}\n\nKey of the mapping \`${receiver}\`. This function uses it ${uses.length} times, first on ${first}.` },
    range: { start, end: { line: start.line, character: start.character + key.length } },
  };
}

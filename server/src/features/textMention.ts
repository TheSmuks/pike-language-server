/**
 * What a file's text rules out, so that it need not be indexed to learn it.
 *
 * Whether `sprintf` is one of Roxen's globals depends on what prototypes.pike
 * declares. Building its symbol table takes 150 ms, and the first click in a
 * file waited for that only to hear no. Reading the text takes one.
 */

import type { ResolutionContext } from "./workspaceResolution";
import { normalizeUri, uriToPath } from "../util/uri";
import { readSource } from "../util/sourceDecoder";

/**
 * False only when the file's text shows that nothing at its top level is called
 * `name`. A file the index has seen is left to the index: it may be open with
 * unsaved text.
 */
export async function mayDeclareAtTop(ctx: ResolutionContext, uri: string, name: string): Promise<boolean> {
  if (ctx.files.has(normalizeUri(uri))) return true;
  let text: string;
  try {
    text = await readSource(uriToPath(uri));
  } catch (err) {
    console.debug(`[textMention] cannot read ${uri}:`, err);
    return true;
  }
  return text.includes(name) && mentionsAtTop(text, name);
}

/**
 * Does `name` stand outside every `{…}`, comment and string? Braces that do not
 * balance, as with one `#if` branch opening what another closes, say nothing
 * about depth, and then the answer is yes.
 */
export function mentionsAtTop(text: string, name: string): boolean {
  if (!/^\w+$/.test(name)) return true; // An operator such as `+ is no word to look for.
  const token = new RegExp(
    String.raw`//[^\n]*|/\*[^]*?\*/|"(?:[^"\\]|\\[^])*"|'(?:[^'\\\n]|\\.)+'|[{}]|\b${name}\b`, "g");
  let depth = 0;
  for (const [found] of text.matchAll(token)) {
    if (found === "{") depth++;
    else if (found === "}") depth--;
    else if (found === name && depth === 0) return true;
    if (depth < 0) return true;
  }
  return depth !== 0;
}

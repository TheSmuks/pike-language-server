/** The markdown the server writes, as text for a client that shows no markdown. */

const FENCE = /^\s*```/;
/** `code`, and ``code with a ` in it``. */
const CODE_SPAN = /(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)/g;
const CODE_HELD = /\0(\d+)\0/g;
const ENTITIES: Record<string, string> = { "&lt;": "<", "&gt;": ">", "&amp;": "&" };

/**
 * Code keeps every character, because `*` and `_` mean something in Pike. From
 * prose only the marks go that the server's own renderers write.
 */
export function markdownToPlainText(markdown: string): string {
  let isCode = false;
  const lines: string[] = [];
  for (const line of markdown.split("\n")) {
    if (FENCE.test(line)) isCode = !isCode;
    else lines.push(isCode ? line : proseToPlainText(line));
  }
  return lines.join("\n").trim();
}

function proseToPlainText(line: string): string {
  // Code is held back rather than split off, because bold text may contain it.
  const code: string[] = [];
  return line
    .replace(CODE_SPAN, (_, ticks: string, text: string) =>
      `\0${code.push(ticks.length > 1 ? text.trim() : text) - 1}\0`)
    .replace(/^#+ /, "")
    .replace(/(?<!\\)\*\*(?=\S)(.+?)(?<!\\)\*\*/g, "$1")
    .replace(/(^|[\s(])\*(?=[^\s*])([^*]+?)\*(?=[\s).,:;!?]|$)/g, "$1$2")
    .replace(/\[([^[\]]+)\]\((https?:(?:(?!\]\()[^)\s])+)\)/g, "$1 ($2)")
    .replace(/\\([*_`])/g, "$1")
    .replace(/&(?:lt|gt|amp);/g, (entity) => ENTITIES[entity])
    .replace(CODE_HELD, (_, index: string) => code[Number(index)]);
}

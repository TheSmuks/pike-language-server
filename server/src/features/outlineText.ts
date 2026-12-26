/**
 * The text of a file without its function bodies and comments.
 *
 * Another file sees a program's declarations, never what its functions do. In
 * Roxen the bodies are four fifths of the text, and reading roxen.pike in full
 * made the click that followed a name into it wait for 300 ms.
 */

/** Matches at the end of the text, where a string or comment without an end stops. */
const UNENDED = "((?![^]))";

/** What can hold a brace that is no brace, then words and the marks between statements. */
const TOKEN = new RegExp([
  // A directive, with its continuation lines and a comment that runs over its end.
  String.raw`^[ \t]*#(?!")(?:"(?:[^"\\\n]|\\[^])*"|//[^\n]*|/\*[^]*?(?:\*/|${UNENDED})|[^\\\n]|\\[^])*`,
  String.raw`//[^\n]*`, String.raw`/\*[^]*?(?:\*/|${UNENDED})`,
  String.raw`"(?:[^"\\]|\\[^])*(?:"|${UNENDED})`, String.raw`'(?:[^'\\\n]|\\.)+'`,
  String.raw`\bclass\b`, String.raw`[{}();]`,
].join("|"), "gm");

/**
 * `text` without comments, and with every `{…}` that follows a `)` outside a
 * class head emptied. What stays keeps its line and column. Returns `text`
 * itself when its braces do not balance, as with one `#if` branch opening what
 * another closes: then they say nothing about where a body ends. Nor does what
 * follows a string or comment without an end.
 *
 * Directives stay, also in an emptied body: the preprocessor does not know
 * bodies, and what one defines holds for all that follows.
 *
 * The body that `keptAt` lies in is kept.
 */
export function outlineText(text: string, keptAt = -1): string {
  const kept: string[] = [];
  let keptUntil = 0;
  let depth = 0;
  let bodyDepth: number | null = null;
  let directives: { start: number; end: number }[] = []; // Of the body being read.
  let isClassHead = false;
  let previous = "";
  const keepUntil = (end: number) => { kept.push(text.slice(keptUntil, end)); keptUntil = end; };
  const blankUntil = (end: number) => { kept.push(blank(text.slice(keptUntil, end))); keptUntil = end; };
  const emptyBodyUntil = (bodyEnd: number) => {
    for (const { start, end } of directives) { blankUntil(start); keepUntil(end); }
    blankUntil(bodyEnd);
  };
  for (const match of text.matchAll(TOKEN)) {
    const [token, ...unended] = match;
    if (unended.some(end => end !== undefined)) return text;
    if (token.startsWith("/")) {
      if (bodyDepth !== null) continue;
      keepUntil(match.index);
      blankUntil(match.index + token.length);
      continue;
    }
    if (token.trimStart().startsWith("#")) {
      directives.push({ start: match.index, end: match.index + token.length });
      continue;
    }
    if (token === "{") {
      if (bodyDepth === null && previous === ")" && !isClassHead) {
        bodyDepth = depth;
        directives = [];
        keepUntil(match.index + 1);
      }
      depth++;
    } else if (token === "}") {
      depth--;
      if (depth < 0) return text;
      if (depth === bodyDepth) {
        if (keptUntil <= keptAt && keptAt <= match.index) keepUntil(match.index);
        else emptyBodyUntil(match.index);
        bodyDepth = null;
      }
    }
    if (token === "class") isClassHead = true;
    else if (token === "{" || token === "}" || token === ";") isClassHead = false;
    previous = token;
  }
  return depth === 0 ? kept.join("") + text.slice(keptUntil) : text;
}

/** Only the line breaks, and on the last line the columns before what follows. */
function blank(text: string): string {
  if (/^\/\/[^\n]*$/.test(text)) return ""; // Nothing follows it on its line.
  const lines = text.split("\n");
  return "\n".repeat(lines.length - 1) + " ".repeat(lines[lines.length - 1].length);
}

/** The text up to a line, with every line before another one emptied, so that positions stay the same. */
export function onlyLines(text: string, first: number, last: number): string {
  const start = lineStart(text, 0, first);
  return "\n".repeat(first) + text.slice(start, lineStart(text, start, last - first + 1));
}

/** Where the line starts that comes `count` lines after the one at `from`; the end of the text when there is none. */
function lineStart(text: string, from: number, count: number): number {
  let at = from;
  for (let line = 0; line < count; line++) {
    const end = text.indexOf("\n", at);
    if (end < 0) return text.length;
    at = end + 1;
  }
  return at;
}

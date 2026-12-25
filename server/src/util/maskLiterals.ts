/** Telling code from the text in comments and literals, without a parse tree. */

/**
 * A copy of `text` with string/char literal bodies and comment bodies replaced
 * by spaces, preserving length and line breaks so offsets stay comparable to
 * the original.
 */
export function maskLiteralsAndComments(text: string): string {
  const out = text.split("");
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") out[i++] = " ";
    } else if (ch === "/" && text[i + 1] === "*") {
      out[i++] = " "; out[i++] = " ";
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) {
        if (text[i] !== "\n") out[i] = " ";
        i++;
      }
      if (i < text.length) { out[i++] = " "; out[i++] = " "; }
    } else if (ch === '"' || ch === "'") {
      const quote = ch;
      // Only `#"…"` may span lines. Anything else that reaches the end of its
      // line is not a literal: `#error Don't`, or a string being typed.
      const spansLines = ch === '"' && text[i - 1] === "#";
      i++; // keep the opening quote so the span is still visible
      while (i < text.length && text[i] !== quote && (spansLines || text[i] !== "\n")) {
        if (text[i] === "\\") { out[i] = " "; i++; }
        if (i < text.length && text[i] !== "\n") out[i] = " ";
        i++;
      }
      i++;
    } else {
      i++;
    }
  }
  return out.join("");
}

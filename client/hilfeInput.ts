/** A selection as Hilfe can read it from a terminal. Without `vscode`, so that it can be tested alone. */

/**
 * Hilfe reads through a line editor, to which control characters are commands: a
 * tab lists completions, ^C ends it. So a tab between tokens becomes spaces,
 * one inside a string or character literal its escape, and the rest is left out.
 *
 * ponytail: literals are found by a pattern, line by line. A tab in a `#"..."`
 * over several lines becomes spaces; that takes a tokenizer.
 */
export function hilfeText(selection: string): string {
  return selection
    .replace(/\r\n?/g, "\n")
    .replace(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])+'|\t/g, (part) => part === "\t" ? "    " : part.replaceAll("\t", "\\t"))
    // eslint-disable-next-line no-control-regex
    .replace(/[\0-\x09\x0b-\x1f\x7f]/g, "");
}

/**
 * What to send so that Hilfe reads the whole selection.
 *
 * Its line editor reads up to 1024 bytes at a time, and Pike then waits for
 * more input while it still holds fewer (`Stdio.FILE.read(1024, 1)`, seen in
 * 8.0.1116 and 8.0.1956). So the end of a long selection would stay there until
 * the next key. NUL is no command to the editor: with 1024 of them behind the
 * text, only they can be left.
 */
export function hilfeInput(selection: string): string {
  return `${hilfeText(selection).replace(/\n+$/, "")}\n${"\0".repeat(1024)}`;
}

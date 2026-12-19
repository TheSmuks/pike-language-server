/**
 * Is a Go to Definition answer right? Shared by the sweeps.
 *
 * Judges from the source text only: checking an answer with the symbol table
 * that produced it would be circular.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { decodeSource } from "../../server/src/util/sourceDecoder";

export interface LspLocation {
  uri: string;
  range: { start: { line: number; character: number }; end: { line: number; character: number } };
}

export type Verdict =
  | { kind: "ok" }
  | { kind: "empty" }
  | { kind: "whole-file" }
  | { kind: "quoted-target"; got: string }
  | { kind: "self-reference" }
  /** The target is registered under the clicked name with add_constant(). */
  | { kind: "alias"; got: string }
  | { kind: "wrong-column"; reason: string; got: string }
  | { kind: "wrong"; reason: string; got: string };

/**
 * `this`, `this_object()` and `this_program` denote the enclosing class, so the
 * right answer is that class's declaration and the target text is the class
 * name — never the clicked text. The identity invariant below cannot hold for
 * them, and reporting them as wrong buried the real defect: 461 of these were
 * flagged, 371 of them genuinely pointing at the wrong class, and nobody could
 * tell the two groups apart by reading the output.
 */
const SELF_REFERENCE = /^(this|this_program|this_object\s*\(\s*\))$/;

export function pikeFiles(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      if (entry.startsWith(".")) continue;
      const path = join(dir, entry);
      let isDir = false;
      try { isDir = statSync(path).isDirectory(); } catch { continue; }
      if (isDir) walk(path);
      else if (/\.(pike|pmod|h)$/.test(entry)) found.push(path);
    }
  };
  walk(root);
  return found.sort();
}

/** Cache of target-file lines, keyed by URI. */
const lineCache = new Map<string, string[] | null>();
function linesOf(uri: string): string[] | null {
  if (lineCache.has(uri)) return lineCache.get(uri)!;
  let value: string[] | null = null;
  try {
    value = decodeSource(readFileSync(fileURLToPath(uri))).text.split("\n");
  } catch {
    value = null;
  }
  lineCache.set(uri, value);
  return value;
}

/**
 * The line (0-based) of the innermost class declaration still open at `line`.
 *
 * Deliberately textual rather than reusing buildSymbolTable: using the symbol
 * table to check an answer the symbol table produced is circular, and the
 * defect this catches lived in exactly that code. Comments and string literals
 * are stripped first so braces inside them do not move the depth.
 */
function innermostEnclosingClass(lines: string[], line: number, name = "[A-Za-z_]"): number | null {
  const stack: Array<{ line: number; depth: number }> = [];
  let depth = 0;
  let inBlockComment = false;
  for (let i = 0; i < line && i < lines.length; i++) {
    let text = lines[i];
    if (inBlockComment) {
      const end = text.indexOf("*/");
      if (end < 0) continue;
      text = text.slice(end + 2);
      inBlockComment = false;
    }
    // One pass, left to right: "http://" is no comment, and the apostrophe in
    // "don't" opens no character.
    text = text.replace(/"(\\.|[^"\\])*"|'(\\.|[^'\\])*'|\/\*.*?\*\/|\/\/.*$/g, " ");
    const open = text.indexOf("/*");
    if (open >= 0 && text.indexOf("*/", open) < 0) {
      inBlockComment = true;
      text = text.slice(0, open);
    }
    // In source order: a class can open in the middle of a line.
    for (const [token] of text.matchAll(/\bclass\s+[A-Za-z_]|[{}]/g)) {
      if (token === "{") depth++;
      else if (token !== "}") stack.push({ line: i, depth });
      else {
        depth--;
        // A class pushed at depth d is open while depth > d, so its own closing
        // brace — the one that brings depth back to d — retires it. Comparing
        // against depth + 1 never retired anything, leaving closed classes on
        // the stack and reporting the wrong innermost one.
        while (stack.length > 0 && stack[stack.length - 1].depth >= depth) stack.pop();
      }
    }
  }
  const declares = new RegExp(`\\bclass\\s+${name}`);
  return stack.filter(open => declares.test(lines[open.line])).at(-1)?.line ?? null;
}

/**
 * Judge a `this` / `this_object()` / `this_program` answer.
 *
 * The invariant that does bite: the class answered must be the innermost class
 * enclosing the cursor, in the same file. `cache.pike:433` sits inside
 * `class CacheManager` and answered `class CacheEntry`, which is wrong however
 * plausible the target line looks on its own.
 */
function judgeSelfReference(
  loc: LspLocation, uri: string, lines: string[], clickLine: number,
): Verdict {
  const r = loc.range;
  // `global::this` is the file, `Outer::this` the surrounding class Outer.
  const qualifier = /(\w+)::this\b/.exec(lines[clickLine])?.[1];
  const enclosing = qualifier === "global" ? null
    : innermostEnclosingClass(lines, clickLine, qualifier && `${qualifier}\\b`);
  if (enclosing === null) {
    // No enclosing `class` block: the file itself is the program, and the
    // whole-file answer is the honest one.
    if (r.start.line === 0 && r.start.character === 0 && r.end.line === 0 && r.end.character === 0) {
      return { kind: "whole-file" };
    }
    return { kind: "wrong", reason: "no enclosing class, but answered a position", got: `${loc.uri}:${r.start.line + 1}` };
  }
  if (loc.uri !== uri) {
    return { kind: "wrong", reason: "enclosing class is in this file, answer is in another", got: loc.uri };
  }
  if (r.start.line !== enclosing) {
    const got = lines[r.start.line]?.trim().slice(0, 60) ?? "<out of bounds>";
    return {
      kind: "wrong",
      reason: `innermost enclosing class is declared on line ${enclosing + 1}, answer said ${r.start.line + 1}`,
      got: `${JSON.stringify(got)}`,
    };
  }
  return { kind: "self-reference" };
}

/**
 * Judge one answer against the invariant.
 *
 * A location of 0:0-0:0 is the server's "the target is this whole file"
 * answer (a module, or a file that is implicitly a class) and carries no
 * position to check.
 */
function judge(name: string, loc: LspLocation): Verdict {
  const r = loc.range;
  if (r.start.line === 0 && r.start.character === 0 &&
      r.end.line === 0 && r.end.character === 0) {
    return { kind: "whole-file" };
  }

  const lines = linesOf(loc.uri);
  if (!lines) return { kind: "wrong", reason: "target file unreadable", got: loc.uri };

  if (r.start.line >= lines.length) {
    return {
      kind: "wrong",
      reason: `line ${r.start.line} past end of file (${lines.length} lines)`,
      got: "<out of bounds>",
    };
  }

  const line = lines[r.start.line];
  const got = line.slice(r.start.character, r.start.character + name.length);
  if (got === name) return { kind: "ok" };

  // `inherit "other.pike";` names its target with a string literal, so an
  // inherit declaration's own range is quoted text, not a bare identifier.
  const wider = line.slice(r.start.character, r.end.character);
  if (/^["'`]/.test(wider) || /^["'`]/.test(got)) {
    return { kind: "quoted-target", got: wider };
  }

  if (isRegisteredAs(lines, identifierAt(line, r.start.character), name)) return { kind: "alias", got: wider };

  // The identifier IS on the answered line, just not at the answered column.
  // The editor still opens the right place; the cursor lands beside it.
  if (new RegExp(`(^|[^A-Za-z0-9_])${name.replace(/[^A-Za-z0-9_]/g, "\\$&")}([^A-Za-z0-9_]|$)`).test(line)) {
    return {
      kind: "wrong-column",
      reason: `identifier is on the line at column ${line.indexOf(name)}, answer said ${r.start.character}`,
      got: JSON.stringify(line.trim().slice(0, 60)),
    };
  }

  return {
    kind: "wrong",
    reason: "clicked identifier is nowhere on the answered line",
    got: `${JSON.stringify(wider)} (line ${r.start.line}: ${JSON.stringify(line.trim().slice(0, 60))})`,
  };
}

function identifierAt(line: string, character: number): string {
  return /^\w*/.exec(line.slice(character))?.[0] ?? "";
}

/**
 * True when the answered file itself says the target is the clicked name:
 * `add_constant("werror", roxen_perror)` makes roxen_perror what `werror`
 * calls in every Roxen file.
 */
function isRegisteredAs(lines: string[], target: string, name: string): boolean {
  if (target === "" || !/^\w+$/.test(name)) return false;
  const call = new RegExp(`\\badd_constant\\s*\\(\\s*"${name}"\\s*,[^;]*\\b${target}\\b`);
  return lines.some(line => call.test(line));
}

/** Judge one answer to a click on `name` at `clickLine` of `uri`. */
export function judgeAnswer(
  name: string, loc: LspLocation, uri: string, lines: string[], clickLine: number,
): Verdict {
  const verdict = judge(name, loc);
  // A macro parameter can be called `this`, and is then an ordinary name.
  if (verdict.kind === "ok" || !SELF_REFERENCE.test(name)) return verdict;
  return judgeSelfReference(loc, uri, lines, clickLine);
}

#!/usr/bin/env bun
/**
 * Fail on a regular expression in server/src whose cost grows faster than the
 * text it reads, and on a loop that asks a syntax node for `child(index)`:
 * tree-sitter counts from the first child each time, so completion below 120,000
 * open brackets never ended.
 *
 * The server is one thread: a pattern that tries every start of a long word
 * against the rest of the line stops the answers to everything else. Two such
 * patterns were found by hand (HIDDEN_JOINT, OPEN_INDEX), one after a hang of
 * minutes. recheck decides for each pattern, and prints a text that shows it:
 * exactly, or by trying where the pattern looks around itself.
 *
 * The second was put together from parts in two files, so esbuild first joins the
 * files, and each `RegExp(…)` is written out from its parts. A part that is known
 * only when the server runs stands as one letter, like the name it mostly is.
 *
 * eslint-plugin-regexp was tried first. It reads only what is one constant, and
 * looks only at the start of a pattern: a comment that never ends is new to it.
 *
 * Every run first reads the two patterns and such a loop, as they were, and
 * fails when they are not all named: finding nothing must mean that there is nothing.
 *
 * Usage: bun scripts/check-regexp-cost.ts [folder]   (default: server/src)
 */

import { readdirSync } from "node:fs";
import { availableParallelism } from "node:os";
import { resolve } from "node:path";
import { findVariable, getStaticValue } from "@eslint-community/eslint-utils";
import { build } from "esbuild";
import { Linter, type Rule, type SourceCode } from "eslint";
import { check as judge } from "recheck";

/** The syntax nodes, by way of eslint: the package that names them is not one of ours. */
type Node = Parameters<SourceCode["getAncestors"]>[0];
type Call = NodeOf<"CallExpression" | "NewExpression">;
type NodeOf<Type extends Node["type"]> = Extract<Node, { type: Type }>;

const ROOT = resolve(import.meta.dir, "..");
const CANARIES = resolve(ROOT, "tests/quality-gates/fixtures/regexp-cost/canary");
/** Each in its own way: white space between optional parts, a chain of names imported from another file, and the loop. */
const CANARIES_FOUND = ["stringLiterals.ts", "completion-keys.ts", "completion.ts"];
/** Constants made of constants. */
const DEPTH_MAX = 20;
const PATTERN_CHARS_SHOWN = 220;
/** The exact way needs milliseconds or does not end. */
const EXACT_MS_MAX = 2_000;
/** Trying takes up to 8 s for one pattern. It stops by itself, so this is for a slow machine. */
const TRYING_MS_MAX = 120_000;
const AT_ONCE_MAX = 8;
/** For what is known only at run time. */
const UNKNOWN = "x";

const ADVICE = `
Each start of a match must be ruled out at once, and no two neighbours may match the same text:
  /(\\w+)$/          →  /(?<!\\w)(\\w+)$/          a word starts in one place
  /\\s+$/            →  text.trimEnd()
  /\\s*(#?)\\s*x/     →  /(?<!\\s)\\s*(?:#\\s*)?x/   white space belongs to one part
  /^a\\s*(.+?)\\s*$/  →  /^a(.+)$/ and trim()
Or read the text once with a loop, as server/src/util/plainText.ts does.`;

/** In a loop, with an index: `for (…) node.child(i)`. */
const CHILD_BY_INDEX = ":matches(ForStatement, WhileStatement) CallExpression[callee.property.name=/^(child|namedChild)$/][arguments.0.type='Identifier']";
const CHILD_ADVICE = "tree-sitter counts from the first child for each index: write `for (const child of node.children)`";

interface Written { line: number; pattern: string; flags: string }
interface Finding { line: number; file: string; shown: string; why: string }

class CheckError extends Error {}

/** All files of the folder as one script, so that a constant is where it is used. */
async function join(folder: string): Promise<{ code: string; fileCount: number }> {
  const files = readdirSync(folder, { recursive: true, encoding: "utf8" }).filter(name => name.endsWith(".ts") && !name.endsWith(".d.ts"));
  if (files.length === 0) throw new CheckError(`${folder} has no TypeScript files: nothing was checked.`);
  // Exported, or esbuild leaves out what no other file uses.
  const contents = files.map((name, index) => `export * as file${index} from ${JSON.stringify(`./${name}`)};`).join("\n");
  const { outputFiles } = await build({
    stdin: { contents, resolveDir: folder },
    absWorkingDir: folder, bundle: true, write: false, format: "esm", platform: "node", packages: "external", treeShaking: false, logLevel: "error",
    plugins: [{ name: "only-typescript", setup: ({ onResolve }) => {
      onResolve({ filter: /\.(?:wasm|json|pike|pmod|mjs)$/ }, ({ path }) => ({ path, external: true }));
    } }],
  });
  return { code: outputFiles[0].text, fileCount: files.length };
}

/** The text of an expression that a pattern is made of. */
function textOf(node: Node, source: SourceCode, depth = 0): string {
  const scope = source.getScope(node);
  const known = getStaticValue(node, scope);
  if (known) return known.value instanceof RegExp ? known.value.source : String(known.value);
  if (depth > DEPTH_MAX) return UNKNOWN;
  const read = (part: Node): string => textOf(part, source, depth + 1);
  switch (node.type) {
    case "Identifier": {
      // The only thing it is ever set to. A parameter is set by nobody here.
      const [write, ...others] = findVariable(scope, node)?.references.filter(reference => reference.isWrite()) ?? [];
      return write?.writeExpr && others.length === 0 ? read(write.writeExpr as Node) : UNKNOWN;
    }
    case "TemplateLiteral":
      return node.quasis.map(({ value }, index) => value.cooked + (node.expressions[index] ? read(node.expressions[index]) : "")).join("");
    case "TaggedTemplateExpression":
      if (source.getText(node.tag) !== "String.raw") return UNKNOWN;
      return node.quasi.quasis.map(({ value }, index) => value.raw + (node.quasi.expressions[index] ? read(node.quasi.expressions[index]) : "")).join("");
    case "BinaryExpression":
      return node.operator === "+" ? read(node.left as Node) + read(node.right) : UNKNOWN;
    case "MemberExpression":
      return node.property.type === "Identifier" && node.property.name === "source" ? read(node.object as Node) : UNKNOWN;
    case "NewExpression":
    case "CallExpression":
      if (isRegExp(node)) return node.arguments[0] ? read(node.arguments[0]) : UNKNOWN;
      return joinedText(node, source, read);
    default:
      return UNKNOWN;
  }
}

/** `["a", "b"].join("|")`. */
function joinedText({ callee, arguments: [separator] }: Call, source: SourceCode, read: (part: Node) => string): string {
  if (callee.type !== "MemberExpression" || callee.object.type !== "ArrayExpression" || !separator) return UNKNOWN;
  if (source.getText(callee.property) !== "join") return UNKNOWN;
  return callee.object.elements.map(element => element ? read(element) : "").join(read(separator));
}

const isRegExp = ({ callee }: Call): boolean => callee.type === "Identifier" && callee.name === "RegExp";

/** Collects the patterns of a script, `/…/` as it is and `RegExp(…)` written out, and the lines of the loops. */
const collector = (written: Written[], childLoops: number[]): Rule.RuleModule => ({
  create: ({ sourceCode }) => {
    const add = (node: Node, pattern: string, flags: string): void => { written.push({ line: node.loc?.start.line ?? 0, pattern, flags }); };
    const collect = (node: Call): void => {
      const [pattern, flags] = node.arguments;
      if (isRegExp(node) && pattern) add(node, textOf(pattern, sourceCode), flags ? textOf(flags, sourceCode) : "");
    };
    const literal = (node: NodeOf<"Literal">): void => { if ("regex" in node && node.regex) add(node, node.regex.pattern, node.regex.flags); };
    const loop = (node: Node): void => { childLoops.push(node.loc?.start.line ?? 0); };
    return { NewExpression: collect, CallExpression: collect, Literal: literal, [CHILD_BY_INDEX]: loop };
  },
});

function readScript(code: string): { written: Written[]; childLoops: number[] } {
  const written: Written[] = [];
  const childLoops: number[] = [];
  const [message] = new Linter().verify(code, [{
    languageOptions: { ecmaVersion: "latest", sourceType: "module" },
    // No comment switches the check off.
    linterOptions: { noInlineConfig: true },
    plugins: { own: { rules: { collect: collector(written, childLoops) } } }, rules: { "own/collect": "error" },
  }]);
  if (message) throw new CheckError(`The joined files cannot be read, line ${message.line}: ${message.message}`);
  return { written, childLoops };
}

/** Why the pattern is slow, or null when it is not. What cannot be judged is a finding too. */
async function reasonAgainst({ pattern, flags }: Written): Promise<string | null> {
  let verdict = await judge(pattern, flags, { checker: "automaton", timeout: EXACT_MS_MAX });
  if (verdict.status === "unknown") verdict = await judge(pattern, flags, { checker: "fuzz", timeout: TRYING_MS_MAX });
  if (verdict.status === "safe") return null;
  if (verdict.status === "unknown") return `cannot be judged (${verdict.error.kind}): write it in a simpler way`;
  return `${verdict.complexity.summary} on ${verdict.attack.pattern}`;
}

/** The file that a line of the joined script comes from: esbuild names each above its code. */
function fileAt(lines: readonly string[], line: number): string {
  for (let index = Math.min(line, lines.length) - 1; index >= 0; index--) {
    const name = /^ *\/\/ (\S+\.ts)$/.exec(lines[index])?.[1];
    if (name) return name;
  }
  return "?";
}

function shortened({ pattern, flags }: Written): string {
  const shown = pattern.length > PATTERN_CHARS_SHOWN ? `${pattern.slice(0, PATTERN_CHARS_SHOWN)} …` : pattern;
  return `/${shown}/${flags}`;
}

async function check(folder: string): Promise<{ findings: Finding[]; fileCount: number; patternCount: number }> {
  const { code, fileCount } = await join(folder);
  const lines = code.split("\n");
  const { written, childLoops } = readScript(code);
  const patterns = [...new Map(written.map(each => [`/${each.pattern}/${each.flags}`, each])).values()];
  const findings: Finding[] = childLoops.map(line => ({ line, file: fileAt(lines, line), shown: lines[line - 1].trim(), why: CHILD_ADVICE }));
  const queue = patterns.values();
  // They share one queue, so each pattern is taken once.
  const work = async (): Promise<void> => {
    for (const pattern of queue) {
      const why = await reasonAgainst(pattern);
      if (why) findings.push({ line: pattern.line, file: fileAt(lines, pattern.line), shown: shortened(pattern), why });
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE_MAX, availableParallelism()) }, work));
  return { findings: findings.sort((one, other) => one.line - other.line), fileCount, patternCount: patterns.length };
}

async function main(folder: string): Promise<number> {
  const canaries = await check(CANARIES);
  const missed = CANARIES_FOUND.filter(name => !canaries.findings.some(({ file }) => file === name));
  if (missed.length > 0) throw new CheckError(`The slow code of ${missed.join(" and ")} is no longer found (${CANARIES}). No other would be either.`);

  const { findings, fileCount, patternCount } = await check(folder);
  if (patternCount === 0) throw new CheckError(`${folder} has no regular expressions: nothing was checked.`);
  for (const { file, shown, why } of findings) console.error(`[FAIL] regexp-cost: ${file}\n    ${shown}\n    ${why}`);
  if (findings.length > 0) {
    console.error(`\n${findings.length} findings in ${patternCount} regular expressions and the loops of ${fileCount} files take longer than their text is long.${ADVICE}`);
    return 1;
  }
  console.log(`[PASS] No regular expression and no loop over children takes longer than its text is long: ${patternCount} patterns in ${fileCount} files.`);
  return 0;
}

try {
  process.exitCode = await main(resolve(process.argv[2] ?? resolve(ROOT, "server/src")));
} catch (error) {
  if (!(error instanceof CheckError)) throw error;
  console.error(`[FAIL] regexp-cost: ${error.message}`);
  process.exitCode = 2;
}

/**
 * Extract to variable never breaks a program (#277).
 *
 * Goal: every edit the action offers compiles and leaves the program's output
 * as it was. Method: for each corpus file, ask the server for the action on its
 * expressions, apply each edit, and give the results to `pike`. An error counts
 * when the original did not have it as often; the type in a "Got" line belongs
 * to the error above it, and may be named less exactly. A program with a `main()` is run
 * before and after; one whose output differs between two plain runs is only
 * compiled.
 *
 * All expressions of all files are tried; the sweep takes a few seconds.
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { CodeAction, Range } from "vscode-languageserver/node";
import type { Node } from "web-tree-sitter";
import { parse } from "../../server/src/parser";
import { createTestServer, type TestServer } from "./helpers";
import { applyAction, runPike, type PikeMessage, type Program, type ProgramResult } from "../helpers/liveQuickFixes";
import { pikeAvailable } from "../helpers/pikeAvailable";

const CORPUS = resolve(import.meta.dir, "..", "..", "corpus", "files");
const PIKE_PROCESSES = 6;

const EXPRESSION_RE = /(?:_expr|_literal|^identifier)$/;

interface Edit { file: string; range: Range; selected: string; result: string }

/** The distinct ranges of the expressions in a file. */
function expressionRanges(root: Node): { range: Range; selected: string }[] {
  // Bounded by the nodes of one corpus file.
  const seen = new Map<string, { range: Range; selected: string }>();
  for (const node of root.descendantsOfType(root.tree.language.types.filter((t): t is string => t !== null && EXPRESSION_RE.test(t)))) {
    const { startPosition: start, endPosition: end } = node;
    seen.set(`${node.startIndex}-${node.endIndex}`, {
      range: { start: { line: start.row, character: start.column }, end: { line: end.row, character: end.column } },
      selected: node.text,
    });
  }
  return [...seen.values()];
}

/** Run programs in several pike processes at once, results in order. */
async function runAll(programs: Program[]): Promise<ProgramResult[]> {
  const size = Math.ceil(programs.length / PIKE_PROCESSES);
  const parts = Array.from({ length: PIKE_PROCESSES }, (_, i) => programs.slice(i * size, (i + 1) * size));
  return (await Promise.all(parts.map(part => runPike(part)))).flat();
}

function errorsAdded(before: PikeMessage[], after: PikeMessage[]): string[] {
  const errors = (messages: PikeMessage[]) => messages.filter(m => m.severity === "error")
    .map(m => m.message.replace(/^Got     : .*$/s, "Got"));
  const left = errors(before);
  return errors(after).filter(message => {
    const at = left.indexOf(message);
    if (at < 0) return true;
    left.splice(at, 1);
    return false;
  });
}

describe.skipIf(!pikeAvailable)("extract to variable on the corpus", () => {
  let server: TestServer;
  let asked = 0;
  const edits: Edit[] = [];
  const failures = { compile: [] as string[], output: [] as string[] };
  let compared = 0;

  beforeAll(async () => {
    server = await createTestServer({ rootUri: pathToFileURL(CORPUS).href });
    const files = readdirSync(CORPUS).filter(f => f.endsWith(".pike")).sort();
    const sources = new Map(files.map(f => [f, readFileSync(join(CORPUS, f), "utf8")]));
    for (const [file, source] of sources) {
      const uri = server.openDoc(pathToFileURL(join(CORPUS, file)).href, source);
      const ranges = expressionRanges(parse(source).copy().rootNode);
      for (const { range, selected } of ranges) {
        asked++;
        const actions = await server.client.sendRequest("textDocument/codeAction", {
          textDocument: { uri }, range, context: { diagnostics: [], only: ["refactor.extract"] },
        }) as CodeAction[];
        for (const action of actions) edits.push({ file, range, selected, result: applyAction(uri, source, action) });
      }
    }
    const program = (file: string, source: string): Program => ({ file: join(CORPUS, file), source, run: true });
    const originals = files.map(f => program(f, sources.get(f)!));
    // The second plain run comes last, so a program that prints the time differs there too.
    const first = await runPike(originals);
    const results = await runAll(edits.map(e => program(e.file, e.result)));
    const second = await runPike(originals);
    edits.forEach((edit, i) => {
      const at = files.indexOf(edit.file);
      const where = `${edit.file}:${edit.range.start.line + 1} ${JSON.stringify(edit.selected.slice(0, 60))}`;
      const added = errorsAdded(first[at].messages, results[i].messages);
      if (added.length > 0) { failures.compile.push(`${where}: ${added.join(" / ")}`); return; }
      const stable = first[at].output !== undefined && first[at].output === second[at].output;
      if (!stable) return;
      compared++;
      if (results[i].output !== first[at].output) failures.output.push(where);
    });
    console.log(`extract to variable: ${asked} expressions, ${edits.length} edits offered, ` +
      `${failures.compile.length} add a compiler error, ${failures.output.length} of ${compared} run change the output`);
  }, 120_000);

  afterAll(async () => { await server.teardown(); });

  test("the action is offered on enough expressions to mean something", () => {
    expect(edits.length).toBeGreaterThan(200);
    expect(compared).toBeGreaterThan(100);
  });

  test("no edit adds a compiler error", () => { expect(failures.compile).toEqual([]); });

  test("no edit changes what the program prints", () => { expect(failures.output).toEqual([]); });
});

/**
 * Everything the fuzzer compares: what a server answers about a set of open
 * documents, and whether that is what a fresh server answers.
 */

import { pathToFileURL } from "node:url";
import { TextDocument } from "vscode-languageserver-textdocument";
import type { FuzzServer } from "./server";

export interface OpenFile { uri: string; text: string }

/** Answers by question, such as `textDocument/hover 12:4 file:///…`, as JSON. */
export type Answers = Map<string, string>;

interface Question { method: string; place: string; key: string; ask(server: FuzzServer): Promise<unknown> }

const POSITIONS_PER_FILE = 5;
const AT_POSITION = [
  "textDocument/hover", "textDocument/definition", "textDocument/references", "textDocument/completion",
  "textDocument/signatureHelp", "textDocument/prepareRename", "textDocument/documentHighlight",
];
const OF_DOCUMENT = [
  "textDocument/documentSymbol", "textDocument/semanticTokens/full", "textDocument/semanticTokens/range",
  "textDocument/foldingRange", "textDocument/formatting", "textDocument/codeAction", "textDocument/inlayHint",
  "textDocument/codeLens", "textDocument/documentLink", "textDocument/diagnostic",
];
const POLL_MS = 150;

/** The parameters an editor would send for this method at this offset. */
export function paramsFor(method: string, uri: string, document: TextDocument, offset: number): Record<string, unknown> {
  const position = document.positionAt(offset);
  const base = { textDocument: { uri }, position };
  switch (method) {
    case "textDocument/references": return { ...base, context: { includeDeclaration: true } };
    case "textDocument/completion": return { ...base, context: { triggerKind: 1 } };
    case "textDocument/rename": return { ...base, newName: "fuzzed" };
    case "textDocument/formatting": return { ...base, options: { tabSize: 2, insertSpaces: true } };
    case "textDocument/semanticTokens/range": case "textDocument/inlayHint": case "textDocument/codeAction": {
      const start = document.positionAt(Math.max(0, offset - 200));
      const range = { start, end: document.positionAt(offset + 200) };
      return { ...base, range, context: { diagnostics: [] } };
    }
    default: return base;
  }
}

/** Up to POSITIONS_PER_FILE names, spread over the text. */
function sampleOffsets(text: string): number[] {
  const names = [...text.matchAll(/[A-Za-z_]\w*/g)].map(match => match.index + 1);
  const step = Math.max(1, names.length / POSITIONS_PER_FILE);
  return Array.from({ length: Math.min(names.length, POSITIONS_PER_FILE) }, (_, sample) => names[Math.floor(sample * step)]);
}

function withoutResultId(answer: any): unknown {
  if (answer === null || typeof answer !== "object" || !("resultId" in answer)) return answer;
  const { resultId: _, ...rest } = answer;
  return rest;
}

/** Tokens as a client holds them after a delta request on top of a full one. */
async function tokensThroughDelta(server: FuzzServer, uri: string): Promise<unknown> {
  const textDocument = { uri };
  const full = await server.ask("textDocument/semanticTokens/full", { textDocument });
  if (!full?.resultId) return full;
  const delta = await server.ask("textDocument/semanticTokens/full/delta", { textDocument, previousResultId: full.resultId });
  if (delta?.data) return { data: delta.data };
  const data = [...full.data];
  for (const { start, deleteCount, data: added = [] } of [...delta?.edits ?? []].sort((a, b) => b.start - a.start)) {
    data.splice(start, deleteCount, ...added);
  }
  return { data };
}

function questionsAbout({ uri, text }: OpenFile): Question[] {
  const document = TextDocument.create(uri, "pike", 1, text);
  const question = (method: string, at: string, ask: Question["ask"]): Question =>
    ({ method, place: `${at} of ${uri}`, key: `${method} ${at} ${uri}`, ask });
  const askAt = (method: string, offset: number): Question["ask"] =>
    async server => withoutResultId(await server.ask(method, paramsFor(method, uri, document, offset)));
  return [
    ...OF_DOCUMENT.map(method => question(method, "the whole", askAt(method, text.length >> 1))),
    question("textDocument/semanticTokens/full/delta", "the whole", server => tokensThroughDelta(server, uri)),
    ...sampleOffsets(text).flatMap(offset => {
      const { line, character } = document.positionAt(offset);
      return AT_POSITION.map(method => question(method, `${line + 1}:${character + 1}`, askAt(method, offset)));
    }),
    question("textDocument/publishDiagnostics", "the whole", async server => server.diagnostics.get(uri) ?? null),
  ];
}

/** An answer as JSON. The page of a C symbol is in the server's own cache directory (ADR 0064). */
async function answerOf(server: FuzzServer, { ask }: Question): Promise<string> {
  const answer = JSON.stringify(await ask(server)) ?? "undefined";
  return answer.replaceAll(pathToFileURL(server.directory).href, "file:///cache");
}

/** Wait until the server has published nothing for a while. */
export async function waitForQuiet(server: FuzzServer, quietMs: number, msMax: number): Promise<void> {
  const deadline = performance.now() + msMax;
  while (performance.now() < deadline) {
    const quietFor = performance.now() - server.publishedAt;
    if (quietFor >= quietMs) return;
    await Bun.sleep(Math.min(quietMs - quietFor, deadline - performance.now()) + 1);
  }
}

/**
 * What a server answers when it is given time: each question until the answer
 * is the same twice. The first hover on a library symbol may come before the
 * Pike worker has compiled what it needs.
 */
export async function settledAnswers(server: FuzzServer, files: OpenFile[], quietMs: number): Promise<Answers> {
  await waitForQuiet(server, quietMs, quietMs * 10);
  const questions = files.flatMap(questionsAbout);
  const answers: Answers = new Map();
  for (const question of questions) answers.set(question.key, await answerOf(server, question));
  for (const question of questions) {
    const { key } = question;
    for (let attempt = 0; attempt < 20; attempt++) {
      const again = await answerOf(server, question);
      if (again === answers.get(key)) break;
      answers.set(key, again);
      await Bun.sleep(POLL_MS);
    }
  }
  return answers;
}

export interface Difference { method: string; place: string; expected: string; actual: string }

/**
 * The first question whose answer stays different from the expected one for
 * `msMax`, counted over all of them. Half of that is the least a question gets,
 * because in a large file the ones before it can use the time up.
 */
export async function findDifference(
  server: FuzzServer, files: OpenFile[], expected: Answers, msMax: number,
): Promise<Difference | null> {
  const deadline = performance.now() + msMax;
  for (const question of files.flatMap(questionsAbout)) {
    const { method, place, key } = question;
    const wanted = expected.get(key);
    if (wanted === undefined) throw new Error(`no expected answer for ${key}`);
    let actual = await answerOf(server, question);
    const giveUpAt = Math.max(deadline, performance.now() + msMax / 2);
    while (actual !== wanted && performance.now() < giveUpAt) {
      await Bun.sleep(POLL_MS);
      actual = await answerOf(server, question);
    }
    if (actual !== wanted) return { method, place, expected: wanted, actual };
  }
  server.check();
  return null;
}

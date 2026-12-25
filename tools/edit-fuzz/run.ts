/**
 * One fuzz run: a fresh server, a script of edits and questions, the original
 * text again, and then the answers of a fresh server as the judge.
 */

import { TextDocument } from "vscode-languageserver-textdocument";
import { findDifference, paramsFor, settledAnswers, type Answers, type OpenFile } from "./answers";
import { applyStep, foldOffset, type Edit, type Script } from "./edits";
import { FuzzServer, InvariantBroken, type Failure, type ServerOptions } from "./server";

/** The file to edit, and the files open beside it. Their answers may not change either. */
export interface Scene { edited: OpenFile; beside: OpenFile[] }

export interface Limits {
  /** A server that has published nothing for this long is taken to be done. */
  quietMs: number;
  /** How long a wrong answer may take to become right after the last edit. */
  staleMsMax: number;
}

function openAll(server: FuzzServer, scene: Scene): void {
  for (const { uri, text } of [...scene.beside, scene.edited]) {
    server.notify("textDocument/didOpen", { textDocument: { uri, languageId: "pike", version: 1, text } });
  }
}

/** What a fresh server answers about the scene. */
export async function freshAnswers(options: ServerOptions, scene: Scene, limits: Limits): Promise<Answers> {
  const server = await FuzzServer.start(options);
  try {
    openAll(server, scene);
    return await settledAnswers(server, [scene.edited, ...scene.beside], limits.quietMs);
  } finally {
    await server.stop();
  }
}

/** The edited document as the client sees it, and how to send its next version. */
class Editor {
  private version = 1;
  private readonly document: TextDocument;
  private readonly undoEdits: Edit[] = [];
  private pending: Promise<unknown>[] = [];
  /** Of the last semantic tokens, which a delta request builds on. */
  private resultId = "none";

  constructor(private readonly server: FuzzServer, private readonly file: OpenFile) {
    this.document = TextDocument.create(file.uri, "pike", 1, file.text);
  }

  private send(contentChanges: unknown[]): void {
    const textDocument = { uri: this.file.uri, version: this.version };
    this.server.notify("textDocument/didChange", { textDocument, contentChanges });
  }

  private edit(edits: Edit[]): Edit[] {
    const { changes, inverse } = applyStep(this.document, { edits, asks: [] }, ++this.version);
    this.send(changes);
    return inverse;
  }

  async play({ steps, undo }: Script): Promise<void> {
    for (const { edits, asks, hurry } of steps) {
      this.undoEdits.unshift(...this.edit(edits));
      const length = this.document.getText().length;
      for (const { method, at } of asks) {
        const offset = Math.min(foldOffset(this.document.getText(), at), length);
        const params = { ...paramsFor(method, this.file.uri, this.document, offset), previousResultId: this.resultId };
        this.pending.push(this.server.ask(method, params).then(answer => { this.resultId = answer?.resultId ?? this.resultId; }));
      }
      if (!hurry) await this.answersArrived();
    }
    await this.answersArrived();
    await this.restore(undo);
  }

  private async answersArrived(): Promise<void> {
    const pending = this.pending;
    this.pending = [];
    // All of them, so that no rejection is left behind; then the first failure.
    const failed = (await Promise.allSettled(pending)).find(result => result.status === "rejected");
    if (failed) throw failed.reason;
    this.server.check();
  }

  /** Back to the original text, the way the script says. */
  private async restore(undo: Script["undo"]): Promise<void> {
    if (undo === "steps") for (const edit of this.undoEdits) this.edit([edit]);
    if (undo === "replace") this.edit([{ at: 0, remove: this.document.getText().length, insert: this.file.text }]);
    // Undoing can miss when an edit cut a CRLF in two: a position cannot name the middle of one.
    if (this.document.getText() === this.file.text) return;
    TextDocument.update(this.document, [{ text: this.file.text }], ++this.version);
    this.send([{ text: this.file.text }]);
  }
}

/** The broken invariant, or null. `expected` are the fresh server's answers. */
export async function runScript(
  options: ServerOptions, scene: Scene, script: Script, expected: Answers, limits: Limits,
  slowest?: Map<string, number>,
): Promise<Failure | null> {
  let server: FuzzServer | null = null;
  try {
    server = await FuzzServer.start(options);
    openAll(server, scene);
    await new Editor(server, scene.edited).play(script);
    const difference = await findDifference(server, [scene.edited, ...scene.beside], expected, limits.staleMsMax);
    if (difference) {
      const { method, place, expected: wanted, actual } = difference;
      const detail = `${place}\nfresh server:  ${wanted}\nedited server: ${actual}`;
      throw new InvariantBroken({ kind: "stale-answer", where: method, detail });
    }
    await server.stop();
    return null;
  } catch (error) {
    await server?.stop().catch(() => {});
    if (error instanceof InvariantBroken) return error.failure;
    throw error;
  } finally {
    for (const [method, ms] of server?.slowest ?? []) slowest?.set(method, Math.max(slowest.get(method) ?? 0, ms));
  }
}

/** Two failures are the same when the same invariant broke in the same place. */
export function isSameFailure(a: Failure, b: Failure | null): boolean {
  return b !== null && a.kind === b.kind && a.where === b.where;
}

/**
 * Leave out parts of the script while it still fails in the same way: halves
 * first, then smaller parts, then the questions. Gives up after `runsMax`.
 */
export async function minimise(
  script: Script, failsStill: (script: Script) => Promise<boolean>, runsMax: number,
): Promise<Script> {
  let runs = 0;
  let best = script;
  const attempt = async (candidate: Script): Promise<boolean> => {
    if (runs >= runsMax) return false;
    runs++;
    if (!await failsStill(candidate)) return false;
    best = candidate;
    return true;
  };
  for (let size = Math.ceil(best.steps.length / 2); size >= 1; size = size === 1 ? 0 : Math.ceil(size / 2)) {
    for (let from = 0; from < best.steps.length && runs < runsMax;) {
      const without = best.steps.filter((_, index) => index < from || index >= from + size);
      if (!await attempt({ ...best, steps: without })) from += size;
    }
  }
  await attempt({ ...best, steps: best.steps.map(step => ({ ...step, asks: [] })) });
  for (let index = 0; index < best.steps.length; index++) {
    const only = (step: Script["steps"][number]) => ({ edits: step.edits, asks: step.asks });
    await attempt({ ...best, steps: best.steps.map((step, at) => at === index ? { ...only(step), asks: [] } : step) });
    await attempt({ ...best, steps: best.steps.map((step, at) => at === index ? only(step) : step) });
  }
  return best;
}

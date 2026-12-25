/**
 * Quick fixes on real compiler messages: open a file, wait for what `pike`
 * says about it, ask for code actions on that, and apply them.
 */

import { join } from "node:path";
import type { CodeAction, Diagnostic, SnippetTextEdit, TextEdit } from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import type { TestServer } from "../lsp/helpers";
import { PIKE_BINARY } from "./pikeAvailable";

export interface PikeMessage { severity: "error" | "warning"; file: string; line: number; message: string }

export interface Program {
  source: string;
  /** Where the source would stand, for its relative names. */
  file?: string;
  /** A folder of modules, as with `pike -M`. It stays for the programs after it. */
  modules?: string;
  /** Call `main()` and keep what it writes. */
  run?: boolean;
  /** When to stop a run that does not end by itself. */
  secondsMax?: number;
}
export interface ProgramResult { messages: PikeMessage[]; output?: string }

/** What a separate pike process says about each program. */
export async function runPike(programs: Program[]): Promise<ProgramResult[]> {
  const pike = Bun.spawn([PIKE_BINARY, join(import.meta.dir, "compile.pike")], {
    stdin: Buffer.from(JSON.stringify(programs)), stdout: "pipe", stderr: "pipe",
  });
  const [stdout, stderr] = await Promise.all(
    [new Response(pike.stdout).text(), new Response(pike.stderr).text()]);
  if (await pike.exited !== 0) throw new Error(`compile.pike failed: ${stderr}`);
  const results = JSON.parse(stdout) as ProgramResult[];
  if (results.length !== programs.length) throw new Error("compile.pike skipped a program");
  return results;
}

/** What pike says about each source. */
export async function compileAll(sources: string[]): Promise<PikeMessage[][]> {
  return (await runPike(sources.map(source => ({ source })))).map(result => result.messages);
}

const DIAGNOSE_TIMEOUT_MS = 20_000;

/** Open files and read what the server publishes once the compiler has answered. */
export class LiveDiagnostics {
  private readonly published = new Map<string, Diagnostic[]>();
  private readonly waiting = new Map<string, () => void>();

  constructor(
    private readonly server: TestServer,
    private readonly wanted: (diagnostic: Diagnostic) => boolean = ({ source }) => source === "pike",
  ) {
    server.client.onNotification("textDocument/publishDiagnostics",
      (params: { uri: string; diagnostics: Diagnostic[] }) => {
        this.published.set(params.uri, params.diagnostics);
        if (server.server.context.pikeCache.get(params.uri)) this.waiting.get(params.uri)?.();
      });
  }

  /** What is published for an open file once it is as wanted. */
  async until(uri: string, isWanted: (diagnostics: Diagnostic[]) => boolean): Promise<Diagnostic[]> {
    const deadline = Date.now() + DIAGNOSE_TIMEOUT_MS;
    for (;;) {
      const found = (this.published.get(uri) ?? []).filter(this.wanted);
      if (isWanted(found)) return found;
      if (Date.now() > deadline) throw new Error(`still published for ${uri}: ${JSON.stringify(found)}`);
      await Bun.sleep(10);
    }
  }

  open(uri: string, text: string): Promise<Diagnostic[]> {
    return this.after(uri, () => this.server.openDoc(uri, text));
  }

  /** What is published next, with the compiler's answer, once `act` was called. */
  async after(uri: string, act: () => void): Promise<Diagnostic[]> {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no compiler diagnostics for ${uri}`)), DIAGNOSE_TIMEOUT_MS);
      this.waiting.set(uri, () => { clearTimeout(timer); resolve(); });
      act();
    });
    // The parse errors are published before Pike has answered, and may be read
    // after it. The answer to a request comes behind both.
    await this.server.client.sendRequest("textDocument/foldingRange", { textDocument: { uri } });
    return this.published.get(uri)!.filter(this.wanted);
  }
}

export async function codeActionsFor(
  server: TestServer, uri: string, diagnostics: Diagnostic[], only?: string[],
): Promise<CodeAction[]> {
  const range = diagnostics[0]?.range ?? { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } };
  return await server.client.sendRequest("textDocument/codeAction", {
    textDocument: { uri }, range, context: { diagnostics, only },
  }) as CodeAction[];
}

/** The actions that change the code. Every message can also be suppressed (diagnosticRules.test.ts). */
export const fixes = (actions: CodeAction[]): CodeAction[] => actions.filter(({ title }) => !title.startsWith("Suppress "));

/** The text after the action, with every tab stop left at its default. */
export function applyAction(uri: string, text: string, action: CodeAction): string {
  const edits: (TextEdit | SnippetTextEdit)[] = action.edit?.changes?.[uri] ??
    action.edit?.documentChanges?.flatMap(change => "edits" in change ? change.edits : []) ?? [];
  if (edits.length === 0) throw new Error(`"${action.title}" has no edits`);
  return TextDocument.applyEdits(TextDocument.create(uri, "pike", 1, text), edits.map(edit =>
    "snippet" in edit ? { range: edit.range, newText: expandSnippet(edit.snippet.value) } : edit));
}

function expandSnippet(snippet: string): string {
  return snippet
    .replace(/\$\{\d+:((?:\\.|[^\\}])*)\}/g, "$1")
    .replace(/\\([\\$}])/g, "$1");
}

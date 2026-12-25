/**
 * Which open documents the server does not compile, from `pike/compilerChecks`.
 *
 * Without a word about it, a Roxen file with type errors looks like a file
 * without any (ADR 0050).
 */

import type { CompilerChecksNotification } from "../server/src/features/compilerChecks";

/** Emptied by the server's own notices (sent on close, too) and on restart. */
const uncompiledUris = new Set<string>();
let onChange: () => void = () => {};

export function setCompilerChecks({ uri, off }: CompilerChecksNotification): void {
  if (off) uncompiledUris.add(uri);
  else uncompiledUris.delete(uri);
  onChange();
}

export function resetCompilerChecks(): void {
  uncompiledUris.clear();
  onChange();
}

/**
 * Forget everything unless the server is running. A starting one knows no open
 * documents and reports them again; a stopped one never takes back what it said.
 */
export function onServerState(running: boolean): void {
  if (!running) resetCompilerChecks();
}

/** Set the listener that redraws the status bar. Returns a dispose function. */
export function onCompilerChecksChange(listener: () => void): () => void {
  onChange = listener;
  return () => { onChange = () => {}; };
}

/** The end of the status bar text: why the active document has no compiler errors, if it is not compiled. */
export function compilerChecksNote(isTrusted: boolean, activeUri: string | undefined): string {
  if (!isTrusted) return " (compiler checks off: workspace not trusted)";
  if (activeUri !== undefined && uncompiledUris.has(activeUri)) return " (Roxen file: compiler checks off)";
  return "";
}

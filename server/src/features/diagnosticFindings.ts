/**
 * A mistake and everything Pike says about it, up to the moment it is sent.
 *
 * Each message that follows from another (diagnosticFolding.ts) is a diagnostic
 * with a place and a code of its own until then, so that settings and comments
 * can treat it by its code. The client gets it as related information, or as
 * lines of the message when it does not show that.
 */

import { basename } from "node:path";
import { DiagnosticSeverity, type Diagnostic, type DiagnosticRelatedInformation, type Range } from "vscode-languageserver-types";
import type { PikeDiagnostic, RelatedMessage } from "./pikeWorkerTypes";
import { compilerCode } from "./diagnosticCodes";
import { CODE_DEPRECATED } from "./lintRules/deprecatedUses";
import { maskLiteralsAndComments } from "../util/maskLiterals";
import { pathToUri, uriToPath } from "../util/uri";

/** The source of what `#pragma strict_types` would add (strictTypesPreview.ts). Quick fixes are for `pike`. */
export const PREVIEW_SOURCE = "pike strict_types preview";

/** A diagnostic with the messages that follow from it. */
export interface Finding extends Diagnostic {
  followUps?: Finding[];
  /** On an error of another file: its line there, for as long as it follows from a message of this one. */
  elsewhere?: DiagnosticRelatedInformation;
  /** On a use of a deprecated name that Pike knows is deprecated: the declared type. */
  pikeKnows?: { type?: string };
}

/** The message at the start of the chain that message `i` is in. */
export function firstHead(heads: (number | null)[], i: number): number {
  let head = i;
  // Bounded: a message never follows from one of its own follow-ups.
  for (let above = heads[head]; above !== null; above = heads[head]) head = above;
  return head;
}

/** Join each message to the one it follows from. `heads` has the index of that one, or null. */
export function joinFollowUps(diagnostics: Finding[], heads: (number | null)[]): Finding[] {
  const findings = diagnostics.map((diagnostic): Finding => ({ ...diagnostic }));
  findings.forEach((finding, i) => {
    if (heads[i] === null) return;
    const { followUps = [], ...own } = finding;
    (findings[firstHead(heads, i)].followUps ??= []).push(own, ...followUps);
  });
  return findings.filter((_, i) => heads[i] === null);
}

/**
 * Change each message by itself, as a setting or a comment does by its code;
 * null takes it away. What followed from a message that goes becomes a finding
 * of its own, and so does what is now more severe than its head.
 */
export function changeMessages(findings: Finding[], change: (message: Diagnostic) => Diagnostic | null): Finding[] {
  return findings.flatMap(({ followUps = [], ...own }) => {
    const head = change(own);
    const rest = followUps.flatMap(followUp => change(followUp) ?? []);
    if (!head) return rest;
    const isMoreSevere = ({ severity }: Diagnostic): boolean => (severity ?? 1) < (head.severity ?? 1);
    const folded = rest.filter(followUp => !isMoreSevere(followUp));
    return [folded.length > 0 ? { ...head, followUps: folded } : head, ...rest.filter(isMoreSevere)];
  });
}

/** The finding as one diagnostic, with its follow-ups as related information. */
export function withFollowUps({ followUps = [], pikeKnows: _, elsewhere: __, relatedInformation = [], ...diagnostic }: Finding, uri: string): Diagnostic {
  const related = [...relatedInformation, ...followUps.flatMap(({ message, range, elsewhere, relatedInformation: more = [] }) =>
    [elsewhere ?? { location: { uri, range }, message: textOf(message) }, ...more])];
  // Pike repeats "Using deprecated int value." while it compares types, see deprecatedMessages.ts.
  const isRepeated = (text: string, i: number): boolean =>
    text === textOf(diagnostic.message) || related.findIndex(({ message }) => message === text) < i;
  const shown = diagnostic.code === CODE_DEPRECATED ? related.filter(({ message }, i) => !isRepeated(message, i)) : related;
  return shown.length > 0 ? { ...diagnostic, relatedInformation: shown } : diagnostic;
}

const textOf = (message: Diagnostic["message"]): string => typeof message === "string" ? message : message.value;

/** For a client that does not show related information: the same as lines of the message, with their place if it is another. */
export function relatedAsText(diagnostic: Diagnostic, uri: string): Diagnostic {
  const { relatedInformation, ...rest } = diagnostic;
  if (!relatedInformation) return diagnostic;
  const lines = relatedInformation.map(({ message, location }) => {
    const line = location.range.start.line;
    if (location.uri !== uri) return `${message} (${basename(uriToPath(location.uri))}:${line + 1})`;
    return line === diagnostic.range.start.line ? message : `${message} (line ${line + 1})`;
  });
  return { ...rest, message: [textOf(rest.message), ...lines].join("\n") };
}

/** A message about another file, where only this one is shown. */
export function messageElsewhere(pd: Pick<PikeDiagnostic, "file" | "line" | "message" | "expected_type" | "actual_type">): string {
  return `${pd.file}:${pd.line}: ${pikeMessageText(pd)}`;
}

/** A compiler message as published: Pike's text, then the types it names. */
export function pikeMessageText(pd: Pick<PikeDiagnostic, "message" | "expected_type" | "actual_type">): string {
  const expected = pd.expected_type ? `\nExpected: ${pd.expected_type}` : "";
  const actual = pd.actual_type ? `\nGot: ${pd.actual_type}` : "";
  return pd.message.trimEnd() + expected + actual;
}

/**
 * The lines Pike prints to continue its messages, as related information. A
 * line from another file is linked to its place there. The others are about the
 * place of their message, except for the brace a block opens with: the n-th
 * unclosed block of a file is the n-th from the inside.
 */
export class RelatedLines {
  private braces = 0;
  constructor(private readonly uri: string, private readonly lines: string[] | undefined) {}

  /**
   * The message with what Pike printed below it. The errors of a file that did
   * not compile are mistakes of their own, so each follows with its own code
   * and stays when a setting or a comment takes the message away.
   */
  addTo(diagnostic: Diagnostic, { line, related = [] }: PikeDiagnostic): Finding {
    const finding: Finding = { ...diagnostic };
    let above = finding;
    for (const entry of related) {
      const there = { location: this.placeOf(entry, line, diagnostic.range), message: pikeMessageText(entry) };
      if (entry.severity === undefined) {
        // Without a path it is about this file again.
        const owner = entry.path === undefined ? finding : above;
        owner.relatedInformation = [...owner.relatedInformation ?? [], there];
        continue;
      }
      above = {
        range: diagnostic.range, severity: DiagnosticSeverity.Error, source: "pike", code: compilerCode(entry.message, entry.severity),
        message: messageElsewhere(entry), elsewhere: there,
      };
      (finding.followUps ??= []).push(above);
    }
    return finding;
  }

  private placeOf({ message, path, line }: RelatedMessage, headLine: number, range: Range): { uri: string; range: Range } {
    if (path !== undefined) {
      const start = { line: Math.max(0, line - 1), character: 0 };
      return { uri: pathToUri(path), range: { start, end: start } };
    }
    const isBrace = OPENING_BRACE.test(message) && this.lines !== undefined;
    return { uri: this.uri, range: (isBrace ? openingBrace(this.lines!, headLine, this.braces++) : null) ?? range };
  }
}

export const OPENING_BRACE = /^Opening '\{' was here\.$/;

/**
 * The brace that "Opening '{' was here." means: the innermost one still open
 * at the end of `line`, or the `outer`-th around it. Pike's own line is that of
 * the text it had read by then, often the last of the file.
 */
export function openingBrace(lines: string[], line: number, outer: number): Range | null {
  const open: Range["start"][] = [];
  maskLiteralsAndComments(lines.slice(0, line).join("\n")).split("\n").forEach((text, row) => {
    for (const { 0: brace, index } of text.matchAll(/[{}]/g)) {
      if (brace === "{") open.push({ line: row, character: index });
      else open.pop();
    }
  });
  const start = open.at(-1 - outer);
  return start ? { start, end: { line: start.line, character: start.character + 1 } } : null;
}

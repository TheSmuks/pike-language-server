/** What a check of the workspace says when it is over. A partial one never reads like a clean one. */

import { failsCheck, type NotChecked, type NotCheckedKind } from "../check/notChecked";
import { SEVERITY_NAMES, type Counts, type SeverityName } from "../check/report";
import type { DiagnosticSeverity } from "vscode-languageserver-types";
import type { FileAnswer } from "../check/jobProtocol";
import type { JobEnd } from "./jobProcess";
import { PROBLEMS_MAX } from "./problemList";

/** Named in the log and in the answer to the command, at most. All of them are counted. */
const NAMED_MAX = 1_000;

const KINDS: Record<NotCheckedKind, string> = {
  failed: "no answer from Pike",
  "too-large": "too large",
  roxen: "Roxen code, which Pike cannot compile outside a running Roxen",
  "roxen-lines": "lines that only Roxen can compile",
  require: "switched off by a #require",
  link: "symbolic links, which are not followed",
  "not-a-file": "not regular files",
};

export interface CheckAnswer {
  /** The message the user has read. */
  text: string;
  /** Every file was looked at in full, and every problem is listed. */
  isComplete: boolean;
  /** Files there are, and files that were looked at. */
  files: number;
  checked: number;
  problems: Counts;
  notChecked: { path: string; kind: NotCheckedKind; reason: string }[];
}

export interface CheckLimits { timeMs: number; isTrusted: boolean }

export class Tally {
  files = 0;
  checked = 0;
  /** Files whose problems the list had no room for. */
  unlisted = 0;
  readonly problems: Counts = { error: 0, warning: 0, information: 0, hint: 0 };
  readonly notChecked: NotChecked[] = [];
  private readonly kinds: Partial<Record<NotCheckedKind, number>> = {};
  private hasFailure = false;

  add({ path, found, notChecked }: FileAnswer): void {
    this.checked++;
    for (const severity of found) this.problems[SEVERITY_NAMES[severity as DiagnosticSeverity]]++;
    if (notChecked) this.addNotChecked({ path, ...notChecked });
  }

  addNotChecked(entry: NotChecked): void {
    this.kinds[entry.kind] = (this.kinds[entry.kind] ?? 0) + 1;
    this.hasFailure ||= failsCheck(entry, { allowsRoxen: false, requiresAll: false });
    if (this.notChecked.length < NAMED_MAX) this.notChecked.push(entry);
  }

  answer(end: End, { timeMs, isTrusted }: CheckLimits): CheckAnswer {
    const missing = [
      ...this.files === 0 ? [] : endedEarly(end, this.files - this.checked, timeMs),
      ...isTrusted ? [] : ["Only the syntax was looked at: Pike is not started, because the workspace is not trusted."],
      ...this.kindsInWords(),
      ...this.unlisted > 0 ? [`The problems of ${files(this.unlisted)} are not listed: ${PROBLEMS_MAX} is the limit.`] : [],
    ];
    const isComplete = end.kind === "done" && isTrusted && !this.hasFailure && this.unlisted === 0;
    const { files: total, checked, problems, notChecked } = this;
    return { text: [this.files === 0 ? nothing(end) : this.result(isComplete), ...missing].join(" "), isComplete, files: total, checked, problems, notChecked };
  }

  private result(isComplete: boolean): string {
    const counts = Object.values(SEVERITY_NAMES).flatMap((name) => this.problems[name] > 0 ? [inWords(this.problems[name], name)] : []);
    const looked = this.checked === this.files ? files(this.files) : `${this.checked} of ${files(this.files)}`;
    return `Checked ${looked}: ${counts.join(", ") || (isComplete ? "no problems" : "no problems in what was looked at")}.`;
  }

  private kindsInWords(): string[] {
    const parts = Object.entries(this.kinds).map(([kind, count]) => `${KINDS[kind as NotCheckedKind]}: ${count}`);
    if (parts.length === 0) return [];
    return [`Not looked at in full: ${parts.join("; ")}. The log names them.`];
  }
}

type End = JobEnd | { kind: "late" };

function nothing(end: End): string {
  if (end.kind === "done") return "There are no Pike files in the workspace.";
  return `The workspace was not checked${end.kind === "cannot" ? `: ${end.reason}` : ""}.`;
}

function endedEarly(end: End, left: number, timeMs: number): string[] {
  const notReached = left > 0 ? ` ${files(left)} not looked at.` : "";
  switch (end.kind) {
    case "done": return [];
    case "stopped": return [`Cancelled.${notReached}`];
    case "late": return [`Stopped after ${timeMs / 60_000} minutes, the limit.${notReached}`];
    case "cannot": return [`It ended early: ${end.reason}.${notReached}`];
  }
}

const files = (count: number): string => `${count} Pike ${count === 1 ? "file" : "files"}`;

function inWords(count: number, name: SeverityName): string {
  const noun = name === "information" ? "note" : name;
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

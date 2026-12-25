/**
 * What a check has not looked at, or not at all of it: one list, in every
 * output (ADR 0060). A check that says nothing about such a file would be
 * believed.
 */

import type { CheckOptions } from "./options";

export type NotCheckedKind =
  /** No answer of Pike: it crashed, took too long, or the file cannot be read. */
  | "failed"
  | "too-large"
  /** Code for Roxen, which stock Pike cannot compile. */
  | "roxen"
  /** Compiled, but for the lines with names that only Roxen provides. */
  | "roxen-lines"
  /** A `#require` in the file is not met, so Pike does not compile it. */
  | "require"
  | "link"
  | "not-a-file";

export interface NotChecked {
  /** Absolute. */
  path: string;
  kind: NotCheckedKind;
  reason: string;
  /** Of `roxen-lines`: the lines of this file, from 1. */
  lines?: number[];
}

/**
 * Whether it makes the check fail. A link, a pipe and an unmet `#require` are
 * most often there on purpose, so they do so only for a user who asks.
 */
export function failsCheck({ kind }: NotChecked, { allowsRoxen, requiresAll }: Pick<CheckOptions, "allowsRoxen" | "requiresAll">): boolean {
  switch (kind) {
    case "failed":
    case "too-large": return true;
    case "roxen":
    case "roxen-lines": return !allowsRoxen;
    case "require":
    case "link":
    case "not-a-file": return requiresAll;
  }
}

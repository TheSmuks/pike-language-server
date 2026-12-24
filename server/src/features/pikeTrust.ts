/**
 * The trust gate: whether this server may start Pike at all (ADR 0046).
 *
 * Compiling Pike runs code from the workspace, so a client that does not trust
 * the workspace starts the server with `trust: "syntaxOnly"`. Every function
 * that starts a process calls `assertPikeAllowed()` first;
 * tests/lsp/trustGate.test.ts fails when another file starts one.
 *
 * Module state, not a parameter: a parameter can be forgotten or defaulted at
 * a new call site. A process serves one connection (main.ts), `initialize` sets
 * the value before anything else runs, and a second `initialize` is refused, so
 * changing it takes a restart.
 */

import { PikeUnavailableError } from "./pikeWorkerTypes";

export type PikeTrust = "full" | "syntaxOnly";

let trust: PikeTrust = "full";

/** Read the `trust` option. Anything but "full" or nothing at all restricts. */
export function parsePikeTrust(value: unknown): PikeTrust {
  if (value === undefined || value === null || value === "full") return "full";
  return "syntaxOnly";
}

export function setPikeTrust(next: PikeTrust): void {
  trust = next;
}

export function isPikeAllowed(): boolean {
  return trust === "full";
}

/** Throw the error that callers already handle as "Pike is not installed". */
export function assertPikeAllowed(): void {
  if (!isPikeAllowed()) throw new PikeUnavailableError("Pike is not started: trust is \"syntaxOnly\"");
}

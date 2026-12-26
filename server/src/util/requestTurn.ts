/**
 * A long search on the thread that also reads messages: it stops when the
 * client no longer wants the answer, and lets the other requests in between.
 */

import type { CancellationToken } from "vscode-jsonrpc";
import { LSPErrorCodes, ResponseError } from "vscode-languageserver/node";

/** A search holds the thread no longer than this at a time. */
const TURN_MS_MAX = 20;

export class RequestTurn {
  /** A search starts with the other requests' turn. One that is mostly short begins with its own: `performance.now()`. */
  constructor(private readonly token: CancellationToken | undefined, private startedAt = -TURN_MS_MAX) {}

  /** To be asked between two pieces of work. Throws the error that answers a cancelled request. */
  async next(): Promise<void> {
    if (performance.now() - this.startedAt < TURN_MS_MAX) return;
    // The message that cancels is only read when the event loop turns.
    await new Promise(resolve => setImmediate(resolve));
    if (this.token?.isCancellationRequested) throw new ResponseError(LSPErrorCodes.RequestCancelled, "Request cancelled");
    this.startedAt = performance.now();
  }
}

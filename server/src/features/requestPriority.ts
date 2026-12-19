/**
 * Requests before background work.
 *
 * Indexing runs on the same thread as the request handlers, and one large file
 * takes ~150 ms to build. A dependency walk or a repair indexes many, so
 * between two of them it lets the running requests finish.
 */

import type { Connection } from "vscode-languageserver/node";
import type { ServerContext } from "../serverContext";

/**
 * Event-loop turns from a message waiting in the pipe to its answer written:
 * reading, decoding, queueing, the handler, encoding and the write queue each
 * take one or more. A turn with nothing to do costs microseconds.
 */
const TURNS_TO_ANSWER_INPUT = 24;

/** Longest wait for running requests, so a hung one cannot stop indexing for good. */
const MAX_WAIT_BEHIND_REQUESTS_MS = 1_000;

/** Longest wait for the client to take an answer out of the pipe. */
const MAX_FLUSH_MS = 50;

/**
 * Let requests that have already been sent start, and answer if the syntax is
 * all they need.
 *
 * Answered means sent. The pipe holds ~200 KB, and the outline of a 14,000-line
 * file or one completion list is more: its tail is written only when the event
 * loop turns again, so an index build started too early held the whole answer.
 */
export async function yieldToRequests(): Promise<void> {
  for (let turn = 0; turn < TURNS_TO_ANSWER_INPUT; turn++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  for (let wait = 0; wait < MAX_FLUSH_MS && process.stdout.writableLength > 0; wait++) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

/**
 * Wait for the requests that are running now and the documents being indexed.
 *
 * Not for requests that arrive meanwhile: what the background indexes is what
 * some of them need to find an answer at all, and a stream of clicks must not
 * hold it up.
 */
export async function letRequestsGoFirst(
  ctx: Pick<ServerContext, "requestsRunning" | "upsertInFlight">,
): Promise<void> {
  await yieldToRequests();
  const ahead = [...ctx.requestsRunning, ...ctx.upsertInFlight.values()];
  if (ahead.length === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise((resolve) => { timer = setTimeout(resolve, MAX_WAIT_BEHIND_REQUESTS_MS); });
  await Promise.race([Promise.allSettled(ahead), limit]);
  clearTimeout(timer);
}

type Handler = (...args: unknown[]) => unknown;

/**
 * The same connection, except that every handler registered through it is in
 * `running` from its call until its answer is ready.
 */
export function trackRequests(connection: Connection, running: Set<Promise<unknown>>): Connection {
  const tracked = (handler: Handler): Handler => (...args) => {
    const answer = Promise.resolve(handler(...args));
    running.add(answer);
    const forget = (): void => { running.delete(answer); };
    answer.then(forget, forget);
    return answer;
  };
  return new Proxy(connection, {
    get(target, property) {
      const member: unknown = Reflect.get(target, property);
      if (typeof member !== "function") return member;
      if (!/^on[A-Z]/.test(String(property))) return member;
      // Every registration takes the handler last: `onHover(handler)`,
      // `onRequest(type, handler)`.
      return (...args: unknown[]) => {
        const handler = args.pop();
        return member.call(target, ...args, typeof handler === "function" ? tracked(handler as Handler) : handler);
      };
    },
  });
}

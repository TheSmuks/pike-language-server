/**
 * Requests before background work.
 *
 * Indexing runs on the same thread as the request handlers, and one large file
 * takes ~150 ms to build. A dependency walk or a repair indexes many, so
 * between two of them it lets the running requests finish.
 *
 * The other direction: an edit gives way to the requests that need only the
 * syntax, so it is indexed a little after it arrived. A request that reads the
 * index waits for the edits sent before it, whichever document they were in.
 */

import { LSPErrorCodes, ResponseError, type Connection } from "vscode-languageserver/node";
import type { ServerContext } from "../serverContext";
import { initParser, isParserReady, UnreadableText } from "../parser";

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

/**
 * Wait until the index holds every edit that has arrived by now. Not for later
 * ones, so typing cannot hold a request up for good. Never called by an edit
 * or by anything an edit waits for.
 */
export async function waitForEdits(ctx: Pick<ServerContext, "editsInFlight">): Promise<void> {
  await Promise.allSettled(ctx.editsInFlight.values());
}

type Handler = (...args: unknown[]) => unknown;

/**
 * Registrations whose answer is a function of the document's text alone. These
 * are what an edit gives way to, so they must not wait for it.
 */
const SYNTAX_ONLY: ReadonlySet<unknown> = new Set([
  "onDocumentSymbol", "textDocument/foldingRange", "textDocument/selectionRange",
  "onDocumentFormatting", "onDocumentRangeFormatting", "onDocumentOnTypeFormatting",
]);

/** What a user asks for by name, and then waits for. An editor asks for the rest by itself, and would show each error. */
const SAYS_WHY: ReadonlySet<unknown> = new Set(["onPrepareRename", "onRenameRequest", "onExecuteCommand"]);

/** The answer about a file that the parser refuses: none. A diagnostic in the file says so too. */
function refusalOr(error: unknown, saysWhy: boolean): null {
  if (!(error instanceof UnreadableText)) throw error;
  if (saysWhy) throw new ResponseError(LSPErrorCodes.RequestFailed, error.message);
  return null;
}

/**
 * The same connection, except that every handler registered through it is in
 * `requestsRunning` from its call until its answer is ready, and starts only
 * when the parser is loaded and the index holds the edits sent before the
 * request. An editor that opens with a file asks before either is so.
 */
export function trackRequests(
  connection: Connection,
  ctx: Pick<ServerContext, "requestsRunning" | "editsInFlight" | "foldersChanging">,
): Connection {
  const running = ctx.requestsRunning;
  const run = (handler: Handler, args: Parameters<Handler>, name: unknown): unknown => {
    const isSyntaxOnly = SYNTAX_ONLY.has(name);
    const start = (): unknown => {
      const waits = !isSyntaxOnly && ctx.editsInFlight.size > 0;
      return waits ? waitForEdits(ctx).then(() => handler(...args)) : handler(...args);
    };
    // Without a parser the handler still runs: it says better than we can what it lacks.
    const answer = (isParserReady() ? new Promise(resolve => { resolve(start()); }) : initParser().then(start, start))
      .catch((error: unknown) => refusalOr(error, SAYS_WHY.has(name)));
    running.add(answer);
    const forget = (): void => { running.delete(answer); };
    answer.then(forget, forget);
    return answer;
  };
  const tracked = (handler: Handler, name: unknown): Handler => (...args) => {
    // The user sees the new folders already. Not counted as running meanwhile:
    // the indexing that it waits for gives way to what is.
    if (ctx.foldersChanging && !SYNTAX_ONLY.has(name)) return ctx.foldersChanging.then(() => run(handler, args, name));
    return run(handler, args, name);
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
        if (typeof handler !== "function") return member.call(target, ...args, handler);
        return member.call(target, ...args, tracked(handler as Handler, args[0] ?? property));
      };
    },
  });
}

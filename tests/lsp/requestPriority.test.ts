/**
 * Background indexing lets the running requests finish before its next file,
 * but neither a request that never ends nor a stream of them can stop it.
 */

import { beforeAll, expect, test } from "bun:test";
import type { Connection } from "vscode-languageserver/node";
import { letRequestsGoFirst, trackRequests } from "../../server/src/features/requestPriority";
import { initParser } from "../../server/src/parser";

// Requests wait for the parser too: see requestsRightAfterStart.test.ts.
beforeAll(() => initParser());

/** A connection that only remembers what was registered on it. */
function fakeConnection(): { connection: Connection; handlers: Map<string, (...args: unknown[]) => unknown> } {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const connection = {
    onHover: (handler: (...args: unknown[]) => unknown) => { handlers.set("hover", handler); },
    onRequest: (method: string, handler: (...args: unknown[]) => unknown) => { handlers.set(method, handler); },
    sendDiagnostics: () => "sent",
  } as unknown as Connection;
  return { connection, handlers };
}

test("a handler counts as running until its answer is ready", async () => {
  const running = new Set<Promise<unknown>>();
  const { connection, handlers } = fakeConnection();
  let answer: (value: string) => void = () => {};
  trackRequests(connection, { requestsRunning: running, editsInFlight: new Map() }).onRequest("custom/slow", () => new Promise<string>((done) => { answer = done; }));

  const result = handlers.get("custom/slow")!();
  expect(running.size).toBe(1);
  answer("done");
  expect(await result).toBe("done");
  expect(running.size).toBe(0);
});

test("a handler that fails is forgotten and still reports its error", async () => {
  const running = new Set<Promise<unknown>>();
  const { connection, handlers } = fakeConnection();
  trackRequests(connection, { requestsRunning: running, editsInFlight: new Map() }).onHover(async () => { throw new Error("broken"); });

  await expect(handlers.get("hover")!() as Promise<unknown>).rejects.toThrow("broken");
  expect(running.size).toBe(0);
});

test("a request starts behind the edits sent before it, unless the syntax answers it", async () => {
  const { connection, handlers } = fakeConnection();
  let finishEdit = (): void => {};
  const editsInFlight = new Map([["file:///a", new Promise<void>((done) => { finishEdit = done; })]]);
  const tracked = trackRequests(connection, { requestsRunning: new Set(), editsInFlight });
  const order: string[] = [];
  tracked.onHover(() => { order.push("hover"); return null; });
  tracked.onRequest("textDocument/foldingRange", () => { order.push("folding"); return null; });

  const hover = handlers.get("hover")!();
  await handlers.get("textDocument/foldingRange")!();
  editsInFlight.set("file:///b", new Promise(() => {})); // Came later: not waited for.
  order.push("edit");
  finishEdit();
  await hover;

  expect(order).toEqual(["folding", "edit", "hover"]);
});

test("everything else on the connection passes through", () => {
  const { connection } = fakeConnection();
  const tracked = trackRequests(connection, { requestsRunning: new Set(), editsInFlight: new Map() });
  expect(tracked.sendDiagnostics({ uri: "file:///a", diagnostics: [] }) as unknown).toBe("sent");
});

test("the background waits for a running request, not for one that came later", async () => {
  const order: string[] = [];
  const pending = () => {
    let finish = (): void => {};
    const promise = new Promise<void>((done) => { finish = done; });
    return { promise, finish };
  };
  const first = pending();
  const later = pending();
  const requestsRunning = new Set<Promise<unknown>>([first.promise]);

  const background = letRequestsGoFirst({ requestsRunning, upsertInFlight: new Map() })
    .then(() => order.push("background"));
  await new Promise((resolve) => setTimeout(resolve, 20));
  requestsRunning.add(later.promise);
  order.push("first request");
  first.finish();
  await background;

  expect(order).toEqual(["first request", "background"]);
  later.finish();
});

test("a request that never ends does not stop it for good", async () => {
  const requestsRunning = new Set<Promise<unknown>>([new Promise(() => {})]);
  await letRequestsGoFirst({ requestsRunning, upsertInFlight: new Map() });
});

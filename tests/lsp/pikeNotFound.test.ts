/**
 * A server that finds no Pike says so, with the way out the client can offer (ADR 0063).
 *
 * Method: a real server with a `pikeBinaryPath` that does not exist, and clients
 * that announce different things. What the server sends each of them is compared.
 */

import { expect, test } from "bun:test";
import { startStdioServer, type Message, type StdioServerOptions } from "../helpers/stdioClient";

const GUIDE = "https://github.com/TheSmuks/pike-language-server/blob/main/client/walkthrough/install-pike.md";
const BUTTONS = { window: { showMessage: { messageActionItem: {} }, showDocument: { support: true } } };
const MESSAGES = ["pike/pikeNotFound", "window/showMessage", "window/showMessageRequest"];
const isAbout = ({ method, params }: Message): boolean => MESSAGES.includes(method) && /Pike binary not found/.test(params.message);

async function toldTo(options: StdioServerOptions & { startOptions?: object }, until = isAbout): Promise<Message[]> {
  const server = await startStdioServer({
    ...options,
    initialize: { ...options.initialize, initializationOptions: { pikeBinaryPath: "/nonexistent/pike", ...options.startOptions } },
  });
  try {
    await server.message(until);
    return [...server.notifications, ...server.requests].filter((message) => isAbout(message) || message.method === "window/showDocument");
  } finally {
    await server.stop();
  }
}

test("a client that shows it itself gets a notification, and no message besides", async () => {
  const told = await toldTo({ initialize: { capabilities: BUTTONS }, startOptions: { pikeNotFoundNotification: true } });
  expect(told.map(({ method }) => method)).toEqual(["pike/pikeNotFound"]);
});

test("any other client gets a button that opens the page", async () => {
  const told = await toldTo(
    { initialize: { capabilities: BUTTONS }, answers: { "window/showMessageRequest": ({ actions }) => actions[0] } },
    ({ method }) => method === "window/showDocument",
  );
  expect(told.map(({ method }) => method)).toEqual(["window/showMessageRequest", "window/showDocument"]);
  expect(told[0].params.actions).toEqual([{ title: "How to install" }]);
  expect(told[1].params).toEqual({ uri: GUIDE, external: true });
});

test("a client without buttons, or that cannot open a page, gets the address in the message", async () => {
  for (const capabilities of [{}, { window: { showMessage: BUTTONS.window.showMessage } }]) {
    const told = await toldTo({ initialize: { capabilities } });
    expect(told.map(({ method }) => method)).toEqual(["window/showMessage"]);
    expect(told[0].params.message).toContain(GUIDE);
  }
});

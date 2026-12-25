/**
 * Tells the user that there is no Pike, with a way out of it (ADR 0063).
 *
 * LSP can open a page, and has no message for "open this setting". So a client
 * that can do that says so, and gets a notification to show itself; any other
 * gets the button that works everywhere.
 */

import { MessageType, ShowMessageNotification, type Connection } from "vscode-languageserver/node";
import type { ClientFeatures } from "./clientFeatures";

/** The page the first step of the VS Code walkthrough shows. */
export const INSTALL_GUIDE_PATH = "client/walkthrough/install-pike.md";
const INSTALL_GUIDE = `https://github.com/TheSmuks/pike-language-server/blob/main/${INSTALL_GUIDE_PATH}`;
const HOW_TO_INSTALL = { title: "How to install" };
const MESSAGE = "Pike binary not found. Syntax highlighting and navigation still work. " +
  "Install Pike for diagnostics, hover info, and completion.";

export async function tellPikeNotFound(
  connection: Connection, client: Pick<ClientFeatures, "messageActions" | "showDocument">, clientTellsItself: boolean,
): Promise<void> {
  if (clientTellsItself) {
    await connection.sendNotification("pike/pikeNotFound", { message: MESSAGE });
    return;
  }
  if (!client.messageActions || !client.showDocument) {
    // connection.window sends a request even without buttons, which this client may not answer.
    await connection.sendNotification(ShowMessageNotification.type, { type: MessageType.Warning, message: `${MESSAGE} ${INSTALL_GUIDE}` });
    return;
  }
  const picked = await connection.window.showWarningMessage(MESSAGE, HOW_TO_INSTALL);
  if (picked) await connection.window.showDocument({ uri: INSTALL_GUIDE, external: true });
}

/**
 * The commands a client can ask for with `workspace/executeCommand` (ADR 0063).
 *
 * vscode-languageclient registers each of them in VS Code under its own name,
 * so the extension's commands need other names.
 */

import { ErrorCodes, ResponseError, type CancellationToken, type Connection, type ExecuteCommandParams } from "vscode-languageserver/node";
import type { ServerContext } from "./serverContext";
import { clearIndexCache } from "./features/clearIndexCache";
import { serverStatus } from "./features/serverStatus";
import { logInfo } from "./util/errorLog";

export const SERVER_COMMANDS = ["pike.serverStatus", "pike.clearCache", "pike.checkWorkspace"] as const;
export type ServerCommand = typeof SERVER_COMMANDS[number];

type Run = (ctx: ServerContext, options: Record<string, unknown>, token: CancellationToken) => Promise<unknown>;

const RUN: Record<ServerCommand, Run> = {
  "pike.serverStatus": (ctx, { redactPaths }) => serverStatus(ctx, redactPaths === true),
  "pike.clearCache": async (ctx) => {
    const directory = await clearIndexCache(ctx.index.workspaceRoot);
    logInfo(ctx.connection, `[cache] cleared, and not written again before a restart: ${directory ?? "(no workspace)"}`);
    return { directory };
  },
  "pike.checkWorkspace": (ctx, _, token) => ctx.workspaceCheck.check(token),
};

/** `beforeRequest` as for every request: it refuses one outside the server's life. */
export function registerCommandHandler(connection: Connection, ctx: ServerContext, beforeRequest: () => Promise<void>): void {
  connection.onExecuteCommand(async ({ command, arguments: [options] = [] }: ExecuteCommandParams, token) => {
    await beforeRequest();
    const run = Object.hasOwn(RUN, command) ? RUN[command as ServerCommand] : undefined;
    if (!run) throw new ResponseError(ErrorCodes.InvalidParams, `Unknown command: ${command}`);
    return run(ctx, typeof options === "object" && options !== null ? options : {}, token);
  });
}

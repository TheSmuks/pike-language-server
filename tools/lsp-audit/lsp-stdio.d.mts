import type { ChildProcess } from "node:child_process";

/** What a rejected request carries when the server answered with an error. */
export interface ResponseFailure extends Error { code?: number }

export interface StdioClient {
  // The result's shape is the LSP method's; the caller names it.
  request(method: string, params: unknown): Promise<any>;
  notify(method: string, params: unknown): void;
}

export function createClient(proc: ChildProcess, options?: { timeoutMs?: number; onNotification?: (message: { method: string; params: any }) => void }): StdioClient;

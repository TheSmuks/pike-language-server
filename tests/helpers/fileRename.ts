/** A client that renames a file as an editor does: ask, apply the edits, rename, tell. */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { TextEdit, WorkspaceEdit } from "vscode-languageserver-protocol";
import { TextDocument } from "vscode-languageserver-textdocument";
import { createTestServer, type TestServer, type TestServerOptions } from "../lsp/helpers";

export const ASKS_FIRST = { workspace: { fileOperations: { willRename: true, didRename: true } } };

export interface RenamingEditor {
  server: TestServer;
  root: string;
  uri(file: string): string;
  text(file: string): string;
  open(file: string): void;
  /** What the server told the user, all of it. */
  messages: string[];
  /** The last list published for each file, as `severity line message`. */
  published: Map<string, string[]>;
  /** The answer, with the lines as they are after it: `{ "main.pike": ['inherit "new.pike";'] }`. */
  ask(...renames: [from: string, to: string][]): Promise<Record<string, string[]> | null>;
  /** All that an editor does; the edited files stay open, as in VS Code. */
  rename(from: string, to: string): Promise<void>;
  stop(): Promise<void>;
}

/** With `workspaceFolders`, those are open beside the one with the files. */
export async function renamingEditor(files: Record<string, string>, options: TestServerOptions = {}): Promise<RenamingEditor> {
  const root = mkdtempSync(join(tmpdir(), "file-rename-"));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  const uri = (file: string): string => pathToFileURL(join(root, file)).href;
  const fileOf = (of: string): string => decodeURIComponent(of.slice(pathToFileURL(root).href.length + 1));
  const text = (file: string): string => readFileSync(join(root, file), "utf8");
  const server = await createTestServer({
    rootUri: pathToFileURL(root).href, capabilities: ASKS_FIRST, ...options,
    ...(options.workspaceFolders && { workspaceFolders: [root, ...options.workspaceFolders] }),
  });
  const messages: string[] = [];
  const published = new Map<string, string[]>();
  server.client.onNotification("window/showMessage", ({ message }: { message: string }) => { messages.push(message); });
  server.client.onNotification("textDocument/publishDiagnostics", ({ uri: of, diagnostics }: any) => {
    published.set(fileOf(of), diagnostics.map(({ range, message }: any) => `${range.start.line + 1} ${message}`));
  });
  const versions = new Map<string, number>();
  const send = (method: string, params: object): void => void server.client.sendNotification(method, params);
  const show = (file: string, content: string): void => {
    const version = (versions.get(file) ?? 0) + 1;
    versions.set(file, version);
    if (version > 1) send("textDocument/didChange", { textDocument: { uri: uri(file), version }, contentChanges: [{ text: content }] });
    else send("textDocument/didOpen", { textDocument: { uri: uri(file), languageId: "pike", version, text: content } });
  };
  const willRename = async (renames: [string, string][]): Promise<[file: string, after: string, edits: TextEdit[]][]> => {
    const edit = await server.client.sendRequest<WorkspaceEdit | null>("workspace/willRenameFiles", {
      files: renames.map(([from, to]) => ({ oldUri: uri(from), newUri: uri(to) })),
    });
    return Object.entries(edit?.changes ?? {}).map(([of, edits]) => {
      const file = fileOf(of);
      return [file, TextDocument.applyEdits(TextDocument.create(of, "pike", 0, text(file)), edits), edits];
    });
  };
  return {
    server, root, uri, text, messages, published,
    open: file => show(file, text(file)),
    async ask(...renames) {
      const changed = await willRename(renames);
      if (changed.length === 0) return null;
      return Object.fromEntries(changed.map(([file, after, edits]) =>
        [file, [...new Set(edits.map(({ range }) => range.start.line))].sort((a, b) => a - b).map(line => after.split("\n")[line])]));
    },
    async rename(from, to) {
      for (const [file, after] of await willRename([[from, to]])) {
        show(file, after);
        writeFileSync(join(root, file), after);
        send("textDocument/didSave", { textDocument: { uri: uri(file) } });
      }
      renameSync(join(root, from), join(root, to));
      if (versions.delete(from)) {
        send("textDocument/didClose", { textDocument: { uri: uri(from) } });
        show(to, text(to));
      }
      send("workspace/didRenameFiles", { files: [{ oldUri: uri(from), newUri: uri(to) }] });
      send("workspace/didChangeWatchedFiles", { changes: [{ uri: uri(from), type: 3 }, { uri: uri(to), type: 1 }] });
    },
    async stop() {
      await server.teardown();
      if (existsSync(root)) rmSync(root, { recursive: true, force: true });
    },
  };
}

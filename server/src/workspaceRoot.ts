/** The folder the client works in, from its initialize parameters. */

import type { InitializeParams } from "vscode-languageserver/node";
import { uriToPath } from "./util/uri";

/**
 * `workspaceFolders` first: LSP 3.17 deprecates `rootUri` in favour of it, and
 * `rootPath` in favour of `rootUri`. Every one of them may be missing or null.
 * A folder that is not on disk (`vscode-vfs:`) has no path to search.
 */
export function workspaceRootPath(params: InitializeParams): string {
  const folder = params.workspaceFolders?.find(({ uri }) => uri.startsWith("file:"));
  return uriToPath(folder?.uri ?? params.rootUri ?? params.rootPath ?? "");
}

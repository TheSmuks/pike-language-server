/** Files that come with Pike or Roxen, not with the workspace. */

import type { ResolutionContext } from "./workspaceResolution";
import { uriToPath } from "../util/uri";
import { foldersOf } from "../util/workspaceFolders";

/** Pike's own files and Roxen's, unless they are what the workspace holds. */
export function isLibraryFile({ resolver, roxenHome }: ResolutionContext, uri: string): boolean {
  const path = uriToPath(uri);
  const isUnder = (root: string | null): boolean => !!root && path.startsWith(`${root}/`);
  return !foldersOf(resolver.workspaceRoot).some(isUnder) && (isUnder(resolver.pikeHome) || isUnder(roxenHome));
}

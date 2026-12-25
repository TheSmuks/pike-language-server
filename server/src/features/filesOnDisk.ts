/**
 * The files below the workspace, walked once while nothing changes.
 *
 * Every query by name looks for files nobody indexed yet, and the walk over
 * Roxen's directories cost it 5 ms of CPU each time. A client that watches the
 * files reports a new one; for any other the walk is the only way to see it.
 */

import { pathToFileURL } from "node:url";
import { memoize } from "../util/memoize";
import { normalizeUri } from "../util/uri";

export class FilesOnDisk {
  /** The client watches the files and says when one appears or changes. */
  isWatched = false;
  private readonly lists = new Map<string, readonly string[]>();
  private changes = 0;

  /** What `find` answers, or its last answer to the same question. Null when it failed. */
  async list(question: string, find: () => Promise<readonly string[] | null>): Promise<readonly string[] | null> {
    const known = this.lists.get(question);
    if (known) return known;
    const { changes } = this;
    const files = await find();
    if (files && this.isWatched && changes === this.changes) this.lists.set(question, files);
    return files;
  }

  /** Its URI as the index has it. A few hundred files are asked about for every name. */
  readonly uriOf = memoize((path: string) => normalizeUri(pathToFileURL(path).href));

  /** A file appeared, changed or went away. */
  forget(): void {
    this.changes++;
    this.lists.clear();
  }
}

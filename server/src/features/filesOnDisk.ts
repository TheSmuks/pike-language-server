/**
 * The files below the workspace, walked once while nothing changes.
 *
 * Every query by name looks for files nobody indexed yet, and the walk over
 * Roxen's directories cost it 5 ms of CPU each time. A client that watches the
 * files reports a new one; for any other the walk is the only way to see it.
 * Then the walk also has to say what is new: a file that named it in vain
 * remembers that the name leads nowhere (#372).
 */

import { stat } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { memoize } from "../util/memoize";
import { normalizeUri } from "../util/uri";

/** The clock of a file system can be behind; a file that is asked about in vain costs little. */
const CLOCK_SLACK_MS = 1000;

export class FilesOnDisk {
  /** The client watches the files and says when one appears or changes. */
  isWatched = false;
  private readonly lists = new Map<string, readonly string[]>();
  private changes = 0;
  private readonly sessionStartMs = Date.now() - CLOCK_SLACK_MS;
  /** What each question found last, while nobody says that a file appeared. */
  private readonly found = new Map<string, ReadonlySet<string>>();
  private readonly told = new Set<string>();
  private readonly appeared = new Set<string>();
  /** How often the index took in files that appeared. */
  takenIn = 0;
  private settling: Promise<void> = Promise.resolve();

  /** What `find` answers, or its last answer to the same question. Null when it failed. */
  async list(question: string, find: () => Promise<readonly string[] | null>): Promise<readonly string[] | null> {
    const known = this.lists.get(question);
    if (known) return known;
    const { changes } = this;
    const files = await find();
    if (files && this.isWatched && changes === this.changes) this.lists.set(question, files);
    if (files && !this.isWatched) await this.inTurn(() => this.noteNew(question, files));
    return files;
  }

  /**
   * One after the other: taking in a file empties the tables of those that
   * named it, and a query that read them meanwhile would miss their uses.
   */
  async inTurn(work: () => Promise<void>): Promise<void> {
    const done = this.settling.then(work);
    // Whoever asked for the work gets its error; the next in turn only waits.
    this.settling = done.catch(() => {});
    await done;
  }

  /** When all that was begun is taken in. */
  settled(): Promise<void> {
    return this.settling;
  }

  private async noteNew(question: string, files: readonly string[]): Promise<void> {
    const before = this.found.get(question);
    this.found.set(question, new Set(files));
    await Promise.all(files.map(async (path) => {
      if (before?.has(path) || this.told.has(path)) return;
      if (before || await this.isNew(path)) this.appeared.add(path);
    }));
  }

  /** Was the file made, or moved to its place, since the session began? Also when it is not there yet. */
  async isNew(path: string): Promise<boolean> {
    try {
      return (await stat(path)).ctimeMs >= this.sessionStartMs;
    } catch {
      return true;
    }
  }

  /** The URIs of the files that appeared, each told once. */
  takeAppeared(): string[] {
    const paths = [...this.appeared];
    this.appeared.clear();
    for (const path of paths) this.told.add(path);
    return paths.map(this.uriOf);
  }

  /** Its URI as the index has it. A few hundred files are asked about for every name. */
  readonly uriOf = memoize((path: string) => normalizeUri(pathToFileURL(path).href));

  /** A file appeared, changed or went away. */
  forget(): void {
    this.changes++;
    this.lists.clear();
  }
}

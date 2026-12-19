/**
 * Makes the headers a file `#include`s readable before its symbol table is
 * built.
 *
 * `wireIncludes()` is synchronous and copies the headers' names into the
 * includer's table. A header without a table is skipped, and the result looks
 * complete. Headers do lose their table: opening a file indexes its headers and
 * then theirs, and indexing `b.h` empties `a.h`, which includes it. The opened
 * file was then rebuilt while `a.h` was empty, and every macro of `a.h` was
 * gone until the next edit. Whether that happened depended on how the rebuild
 * and the indexing interleaved, so on how busy the machine was.
 *
 * Inherited names need no such step: they are looked up when asked for.
 */

/** A file waiting for a header, so that include cycles can be recognized. */
interface Wait { file: string; header: string }

export class IncludePreparation {
  /** Waits in progress, over every file being indexed right now. */
  private readonly waits = new Set<Wait>();

  /** `getOrIndex` indexes a header that has no table. */
  constructor(private readonly getOrIndex: (uri: string) => Promise<unknown>) {}

  /** Give every header of `file` a symbol table, except where headers form a cycle. */
  async prepare(file: string, headers: Iterable<string>): Promise<void> {
    for (const header of headers) {
      // Waiting for a header that waits for this file would never end. Only a
      // guard makes such a cycle valid Pike, so one side goes without.
      if (header === file || isWaitingFor(this.waits, header, file)) continue;
      const wait: Wait = { file, header };
      this.waits.add(wait);
      try {
        await this.getOrIndex(header);
      } finally {
        this.waits.delete(wait);
      }
    }
  }
}

/** Does `from` wait for `to`, directly or through other files? */
function isWaitingFor(waits: Set<Wait>, from: string, to: string): boolean {
  const reached = new Set([from]);
  // A Set visits what is added during the loop, each file once.
  for (const file of reached) {
    if (file === to) return true;
    for (const wait of waits) if (wait.file === file) reached.add(wait.header);
  }
  return false;
}

/** The one way a check reads a file that the user named or a folder had. */

import { constants } from "node:fs";
import { open } from "node:fs/promises";

export class TooLarge extends Error {}

/**
 * The bytes of a regular file. Of a pipe it reads nothing: opening one waits for
 * a writer, and the process could not even end meanwhile. The flag is for a pipe
 * that has taken the place of the file since somebody looked.
 */
export async function readRegularFile(path: string, sizeMax: number): Promise<Buffer> {
  // Windows has no such flag, and no such pipes.
  const file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const stats = await file.stat();
    if (!stats.isFile()) throw new Error("not a regular file");
    if (stats.size > sizeMax) throw new TooLarge(`${stats.size} bytes, over the limit of ${sizeMax}`);
    return await file.readFile();
  } finally {
    await file.close();
  }
}

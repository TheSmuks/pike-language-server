/**
 * File filters applied before workspace indexing (backgroundIndex.ts): each
 * takes candidate paths and returns the ones worth parsing.
 */

import type { Connection } from "vscode-languageserver/node";
import { stat } from "node:fs/promises";
import { logInfo, logUnsupportedCharset } from "../util/errorLog.js";
import { readSource } from "../util/sourceDecoder.js";

/**
 * Filter out files larger than maxBytes.
 * Stats each file in parallel; unstatable files are excluded.
 */
export async function filterByFileSize(
  files: string[],
  maxBytes: number,
  connection: Connection,
): Promise<string[]> {
  const checks = await Promise.all(
    files.map(async (fp) => {
      try {
        const s = await stat(fp);
        if (s.size > maxBytes) {
          logInfo(connection, `skipping ${fp}: ${s.size} bytes exceeds limit ${maxBytes}`);
          return null;
        }
        return fp;
      } catch {
        return null;
      }
    }),
  );
  return checks.filter((fp): fp is string => fp !== null);
}

/**
 * Keep the files whose decoded source contains `needle`.
 * Decodes with readSource, as indexing does, so a file in another declared
 * charset is judged by the text the index would see. A file that cannot be
 * read is kept: parseFile reports it the way a full scan would.
 */
export async function filterByContent(
  files: string[],
  needle: string,
  isWantedToo: (text: string) => boolean,
  connection: Connection,
): Promise<string[]> {
  if (needle.length === 0) throw new Error("filterByContent: empty needle matches every file");
  const checks = await Promise.all(
    files.map(async (fp) => {
      try {
        const text = await readSource(fp, (declared) =>
          logUnsupportedCharset(connection, `readFile(${fp})`, declared),
        );
        return text.includes(needle) || isWantedToo(text) ? fp : null;
      } catch {
        return fp;
      }
    }),
  );
  return checks.filter((fp): fp is string => fp !== null);
}
